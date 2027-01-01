import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op, type Includeable, type Transaction, type WhereOptions } from 'sequelize';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError } from '../../../common/api-error.js';
import type { ClientMeta } from '../../../common/client-meta.js';
import {
  ArchivableCrudService,
  type ArchivableListQuery,
  type CrudConfig,
} from '../../../common/master-data/services/archivable-crud.service.js';
import { notesAuthor } from '../../../common/notes/notes-author.js';
import type { Paginated } from '../../../common/pagination/index.js';
import { toBase } from '../../../common/money/to-base.js';
import { omitMoney, omitMoneyFromList } from '../../../common/permissions/utils/omit-money.js';
import { roleAllows } from '../../../common/permissions/utils/role-allows.js';
import { capacityOf } from '../../../common/travel/capacity.js';
import { formatLocalTime } from '../../../common/travel/local-time.js';
import { UserNamesService } from '../../../common/users/user-names.service.js';
import {
  Airline,
  BaggageType,
  ExchangeRate,
  Flight,
  Tenant,
  Ticket,
  TicketLeg,
  TicketLegBaggage,
  Traveler,
} from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type {
  CreateTicketDto,
  ListTicketsQuery,
  UpdateTicketDto,
} from '../schemas/tickets.schemas.js';
import type { TicketView } from '../types/tickets.types.js';
import { TicketLegsService } from './ticket-legs.service.js';

const MONEY_FIELDS = ['costAmount', 'costCurrency', 'paidShareAmount', 'costRate'] as const;
const toNumber = (v: string | number | null) => (v === null ? null : Number(v));

@Injectable()
export class TicketsService extends ArchivableCrudService<
  Ticket,
  TicketView,
  CreateTicketDto,
  UpdateTicketDto
> {
  protected readonly config: CrudConfig = {
    entity: 'ticket',
    notFound: 'TICKET_NOT_FOUND',
    searchColumns: ['bookingRef', '$traveler.name$'],
    sortMap: { created: 'createdAt' },
    fallbackOrder: [['createdAt', 'DESC']],
  };

  constructor(
    db: TenantDb,
    audit: AuditService,
    private readonly legService: TicketLegsService,
    private readonly userNames: UserNamesService,
    @InjectModel(Ticket) model: typeof Ticket,
    @InjectModel(TicketLeg) private readonly legs: typeof TicketLeg,
    @InjectModel(Traveler) private readonly travelers: typeof Traveler,
    @InjectModel(Tenant) private readonly tenants: typeof Tenant,
    @InjectModel(ExchangeRate) private readonly rates: typeof ExchangeRate,
  ) {
    super(db, audit, model);
  }

  // The base class knows nothing about money, so every response is stripped here by role.
  async list(actor: Principal, query: ArchivableListQuery): Promise<Paginated<TicketView>> {
    const page = await super.list(actor, query);
    return { ...page, items: omitMoneyFromList(page.items, actor.role, MONEY_FIELDS) };
  }

  async get(actor: Principal, id: string): Promise<TicketView> {
    return this.strip(actor, await super.get(actor, id));
  }

  async create(actor: Principal, dto: CreateTicketDto, meta: ClientMeta): Promise<TicketView> {
    return this.strip(actor, await super.create(actor, dto, meta));
  }

  async update(
    actor: Principal,
    id: string,
    dto: UpdateTicketDto,
    meta: ClientMeta,
  ): Promise<TicketView> {
    return this.strip(actor, await super.update(actor, id, dto, meta));
  }

  async setArchived(
    actor: Principal,
    id: string,
    archived: boolean,
    meta: ClientMeta,
  ): Promise<TicketView> {
    return this.strip(actor, await super.setArchived(actor, id, archived, meta));
  }

  protected async beforeArchive(
    actor: Principal,
    row: Ticket,
    archived: boolean,
    tx: Transaction,
  ): Promise<void> {
    const legs = await this.legs.findAll({ where: { ticketId: row.id }, transaction: tx });
    if (archived) {
      const ids = legs.map((l) => l.id);
      if (await this.legService.carriesShipments(ids, tx))
        throw new ApiError(HttpStatus.CONFLICT, 'TICKET_HAS_SHIPMENTS');
      if (await this.legService.carriesStock(ids, tx))
        throw new ApiError(HttpStatus.CONFLICT, 'TICKET_HAS_STOCK');
      return;
    }
    // Bringing a ticket back must not put the traveler on a flight twice.
    await this.lockTraveler(actor, row.travelerId, tx);
    const flightIds = legs.map((l) => l.flightId);
    await this.legService.assertNotBooked(row.travelerId, flightIds, row.id, tx);
  }

  protected listInclude(): Includeable[] {
    return [{ model: Traveler, attributes: [], required: true }];
  }

  protected async listFilters(
    query: ArchivableListQuery,
    tx: Transaction,
  ): Promise<WhereOptions[]> {
    const { travelerId, flightId } = query as ListTicketsQuery;
    const filters: WhereOptions[] = [];
    if (travelerId) filters.push({ travelerId });
    if (flightId) {
      const legs = await this.legs.findAll({
        where: { flightId },
        attributes: ['ticketId'],
        transaction: tx,
      });
      filters.push({ id: { [Op.in]: legs.map((l) => l.ticketId) } });
    }
    return filters;
  }

  protected async beforeSave(
    actor: Principal,
    row: Ticket | null,
    dto: CreateTicketDto | UpdateTicketDto,
    tx: Transaction,
  ): Promise<void> {
    const sendsMoney = MONEY_FIELDS.some((f) => dto[f] !== undefined);
    if (sendsMoney && !roleAllows(actor.role, 'viewMoney'))
      throw new ApiError(HttpStatus.FORBIDDEN, 'MONEY_NOT_ALLOWED');
    const amount = dto.costAmount !== undefined ? dto.costAmount : (row?.costAmount ?? null);
    const currency =
      dto.costCurrency !== undefined ? dto.costCurrency : (row?.costCurrency ?? null);
    if ((amount === null) !== (currency === null))
      throw new ApiError(HttpStatus.BAD_REQUEST, 'INVALID_TICKET_COST');
    const share =
      dto.paidShareAmount !== undefined ? dto.paidShareAmount : (row?.paidShareAmount ?? null);
    // bigint columns come back as strings, so compare as numbers.
    if (share !== null && (amount === null || Number(share) > Number(amount)))
      throw new ApiError(HttpStatus.BAD_REQUEST, 'INVALID_PAID_SHARE');

    const travelerId = dto.travelerId ?? row!.travelerId;
    const traveler = await this.lockTraveler(actor, travelerId, tx);
    if (dto.travelerId && dto.travelerId !== row?.travelerId && traveler.archivedAt)
      throw new ApiError(HttpStatus.NOT_FOUND, 'TRAVELER_NOT_FOUND');

    if (dto.legs || dto.travelerId) {
      const flightIds = dto.legs
        ? dto.legs.map((l) => l.flightId)
        : (await this.legs.findAll({ where: { ticketId: row!.id }, transaction: tx })).map(
            (l) => l.flightId,
          );
      await this.legService.assertNotBooked(travelerId, flightIds, row?.id ?? null, tx);
    }
  }

  /** Keeps what the cost is worth in the company's currency beside it, at a confirmed rate. */
  protected async attributes(
    actor: Principal,
    row: Ticket | null,
    dto: CreateTicketDto | UpdateTicketDto,
    tx: Transaction,
  ): Promise<Record<string, unknown>> {
    const author = notesAuthor(actor.userId, row?.notes, dto.notes);
    if (MONEY_FIELDS.every((f) => dto[f] === undefined)) return author;
    const amount = dto.costAmount !== undefined ? dto.costAmount : (row?.costAmount ?? null);
    const currency =
      dto.costCurrency !== undefined ? dto.costCurrency : (row?.costCurrency ?? null);
    const share =
      dto.paidShareAmount !== undefined ? dto.paidShareAmount : (row?.paidShareAmount ?? null);
    if (amount === null || currency === null)
      return {
        ...author,
        costBaseAmount: null,
        paidShareBaseAmount: null,
        costBaseCurrency: null,
        costRate: null,
      };

    const { tenantId, userId } = actor;
    const base = (await this.tenants.findByPk(tenantId, { transaction: tx }))!.baseCurrency;
    // A rate already confirmed for this currency stays good when only the amounts change.
    const kept =
      row?.costCurrency === currency && row.costBaseCurrency === base ? row.costRate : null;
    const rate = currency === base ? null : (dto.costRate ?? kept);
    if (rate && dto.costRate)
      await this.rates.create(
        {
          tenantId,
          fromCurrency: rate.from,
          toCurrency: rate.to,
          rate: rate.rate,
          createdBy: userId,
        },
        { transaction: tx, returning: false },
      );
    return {
      ...author,
      costBaseAmount: toBase(Number(amount), currency, base, rate),
      paidShareBaseAmount: share === null ? null : toBase(Number(share), currency, base, rate),
      costBaseCurrency: base,
      costRate: rate,
    };
  }

  protected async saveRelations(
    row: Ticket,
    dto: CreateTicketDto | UpdateTicketDto,
    tx: Transaction,
  ): Promise<void> {
    if (dto.legs) await this.legService.replace(row, dto.legs, tx);
  }

  protected async toViews(rows: Ticket[], tx: Transaction): Promise<TicketView[]> {
    if (rows.length === 0) return [];
    const [travelers, legs, writers] = await Promise.all([
      this.travelers.findAll({
        where: { id: { [Op.in]: rows.map((r) => r.travelerId) } },
        transaction: tx,
      }),
      this.legs.findAll({
        where: { ticketId: { [Op.in]: rows.map((r) => r.id) } },
        include: [
          { model: Flight, include: [Airline] },
          { model: TicketLegBaggage, include: [BaggageType] },
        ],
        transaction: tx,
      }),
      this.userNames.of(
        rows.map((r) => r.notesBy),
        tx,
      ),
    ]);
    const nameOf = new Map(travelers.map((t) => [t.id, t.name]));
    const loadOf = await this.legService.loads(
      legs.map((l) => l.id),
      tx,
    );

    return rows.map((r) => ({
      id: r.id,
      traveler: { id: r.travelerId, name: nameOf.get(r.travelerId)! },
      bookingRef: r.bookingRef,
      notes: r.notes,
      notesBy: writers.get(r.notesBy ?? '') ?? null,
      costAmount: toNumber(r.costAmount),
      costCurrency: r.costCurrency,
      paidShareAmount: toNumber(r.paidShareAmount),
      costRate: r.costRate,
      legs: legs
        .filter((l) => l.ticketId === r.id)
        .sort((a, b) => a.flight.departsAt.getTime() - b.flight.departsAt.getTime())
        .map((l) => ({
          id: l.id,
          flight: {
            id: l.flight.id,
            airlineName: l.flight.airline.name,
            flightNumber: l.flight.flightNumber,
            originCity: l.flight.originCity,
            destinationCity: l.flight.destinationCity,
            departsAt: formatLocalTime(l.flight.departsAt),
            arrivesAt: formatLocalTime(l.flight.arrivesAt),
            archived: l.flight.archivedAt !== null,
          },
          capacityKg: capacityOf(l.baggage).capacityKg,
          loadKg: loadOf.get(l.id) ?? 0,
          baggage: l.baggage.map((b) => ({
            id: b.id,
            baggageTypeId: b.baggageTypeId,
            name: b.baggageType.name,
            piecesTotal: b.piecesTotal,
            piecesMine: b.piecesMine,
            maxWeightKg: Number(b.maxWeightKg),
            emptyWeightKg: Number(b.emptyWeightKg),
          })),
        })),
      archivedAt: r.archivedAt,
    }));
  }

  private strip(actor: Principal, view: TicketView): TicketView {
    return omitMoney(view, actor.role, MONEY_FIELDS);
  }

  /** Row lock on the traveler serialises concurrent bookings, so the one-seat rule cannot race. */
  private async lockTraveler(actor: Principal, id: string, tx: Transaction): Promise<Traveler> {
    const traveler = await this.travelers.findOne({
      where: { id, tenantId: actor.tenantId },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (!traveler) throw new ApiError(HttpStatus.NOT_FOUND, 'TRAVELER_NOT_FOUND');
    return traveler;
  }
}

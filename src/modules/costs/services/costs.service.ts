import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op, type Transaction } from 'sequelize';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError } from '../../../common/api-error.js';
import type { ClientMeta } from '../../../common/client-meta.js';
import { convert } from '../../../common/money/money.js';
import { toBase } from '../../../common/money/to-base.js';
import { paginate, type Paginated } from '../../../common/pagination/index.js';
import { QuoteService, paymentStatusOf } from '../../../common/pricing/quote.service.js';
import {
  Cost,
  ExchangeRate,
  Shipment,
  Tenant,
  Ticket,
  User,
  type ConfirmedRate,
} from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import { RealtimeBus } from '../../realtime/realtime-bus.service.js';
import type { CreateCostDto, ListCostsQuery } from '../schemas/costs.schemas.js';

/** What the money was spent on. */
export type CostTarget = { ticketId: string } | { shipmentId: string };

export interface CostView {
  id: string;
  /** One of the two is set. */
  ticketId: string | null;
  shipmentId: string | null;
  label: string;
  amount: number;
  currency: string;
  baseAmount: number;
  baseCurrency: string;
  rate: ConfirmedRate | null;
  createdBy: string;
  createdAt: Date;
  archivedAt: Date | null;
}

@Injectable()
export class CostsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly quotes: QuoteService,
    private readonly bus: RealtimeBus,
    @InjectModel(Cost) private readonly costs: typeof Cost,
    @InjectModel(Ticket) private readonly tickets: typeof Ticket,
    @InjectModel(Shipment) private readonly shipments: typeof Shipment,
    @InjectModel(Tenant) private readonly tenants: typeof Tenant,
    @InjectModel(ExchangeRate) private readonly rates: typeof ExchangeRate,
    @InjectModel(User) private readonly users: typeof User,
  ) {}

  list(actor: Principal, target: CostTarget, query: ListCostsQuery): Promise<Paginated<CostView>> {
    return this.run(actor, async (tx) => {
      await this.assertTarget(actor, target, tx);
      const page = await paginate(this.costs, query, {
        where: {
          tenantId: actor.tenantId,
          ...target,
          ...(query.archived === 'active' && { archivedAt: null }),
          ...(query.archived === 'archived' && { archivedAt: { [Op.ne]: null } }),
        },
        sortMap: { created: 'createdAt' },
        transaction: tx,
      });
      return { items: await this.toViews(page.items, tx), meta: page.meta };
    });
  }

  async create(
    actor: Principal,
    target: CostTarget,
    dto: CreateCostDto,
    meta: ClientMeta,
  ): Promise<CostView> {
    const view = await this.run(actor, async (tx) => {
      const shipment = await this.assertTarget(actor, target, tx, true);
      const { tenantId, userId } = actor;
      const tenant = (await this.tenants.findByPk(tenantId, { transaction: tx }))!;
      const base = tenant.baseCurrency;
      const rate = dto.currency === base ? null : (dto.rate ?? null);
      const row = await this.costs.create(
        {
          tenantId,
          ...target,
          label: dto.label,
          amount: dto.amount,
          currency: dto.currency,
          baseAmount: toBase(dto.amount, dto.currency, base, rate),
          baseCurrency: base,
          rate,
          ...(shipment && (await this.chargeOf(shipment, dto, rate, tx))),
          createdBy: userId,
        },
        { transaction: tx },
      );
      if (shipment) await this.settle(shipment, tx);
      for (const { from, to, rate: value } of [rate, dto.priceRate].filter((r) => !!r))
        await this.rates.create(
          {
            tenantId,
            fromCurrency: from,
            toCurrency: to,
            rate: value,
            createdBy: userId,
          },
          { transaction: tx, returning: false },
        );
      return (await this.toViews([row], tx))[0];
    });
    await this.record(actor, 'cost.added', view, meta);
    await this.announce(actor, view);
    return view;
  }

  async setArchived(
    actor: Principal,
    id: string,
    archived: boolean,
    meta: ClientMeta,
  ): Promise<CostView> {
    const view = await this.run(actor, async (tx) => {
      const row = await this.costs.findOne({
        where: { id, tenantId: actor.tenantId },
        transaction: tx,
      });
      if (!row) throw new ApiError(HttpStatus.NOT_FOUND, 'COST_NOT_FOUND');
      const shipment =
        row.shipmentId &&
        (await this.assertTarget(actor, { shipmentId: row.shipmentId }, tx, true));
      await row.update({ archivedAt: archived ? new Date() : null }, { transaction: tx });
      if (shipment) await this.settle(shipment, tx);
      return (await this.toViews([row], tx))[0];
    });
    await this.record(actor, archived ? 'cost.archived' : 'cost.unarchived', view, meta);
    await this.announce(actor, view);
    return view;
  }

  /** The cost in the currency of the shipment's price, since the customer pays it on top. */
  private async chargeOf(
    shipment: Shipment,
    dto: CreateCostDto,
    rate: ConfirmedRate | null,
    tx: Transaction,
  ) {
    const { currency } = (await this.quotes.totals([shipment], tx)).get(shipment.id)!;
    const rates = [rate, dto.priceRate].filter((r) => !!r);
    const amount = convert(dto.amount, dto.currency, currency, rates);
    if (amount === null) throw new ApiError(HttpStatus.BAD_REQUEST, 'RATE_REQUIRED');
    return { chargeAmount: amount, chargeCurrency: currency };
  }

  /** After the first payment a cost changes what is still owed. */
  private async settle(shipment: Shipment, tx: Transaction): Promise<void> {
    const invoice = await this.quotes.liveInvoice(shipment.id, tx);
    if (!invoice) return;
    const due = await this.quotes.dueOn(invoice, tx);
    const paid = await this.quotes.paidOn(invoice.id, tx);
    if (due !== null && paid > due) throw new ApiError(HttpStatus.CONFLICT, 'COST_ALREADY_PAID');
    await shipment.update({ paymentStatus: paymentStatusOf(paid, due) }, { transaction: tx });
  }

  private async announce(actor: Principal, { shipmentId }: CostView): Promise<void> {
    if (shipmentId) await this.bus.emit(actor.tenantId, 'shipment:changed', { shipmentId });
  }

  /**
   * Owners and admins, the only ones here, may open every shipment. Returns the shipment, locked
   * when asked so that no payment is recorded halfway through.
   */
  private async assertTarget(
    actor: Principal,
    target: CostTarget,
    tx: Transaction,
    lock = false,
  ): Promise<Shipment | null> {
    const { tenantId } = actor;
    if ('ticketId' in target) {
      const where = { id: target.ticketId, tenantId };
      if (!(await this.tickets.findOne({ where, attributes: ['id'], transaction: tx })))
        throw new ApiError(HttpStatus.NOT_FOUND, 'TICKET_NOT_FOUND');
      return null;
    }
    const shipment = await this.shipments.findOne({
      where: { id: target.shipmentId, tenantId },
      transaction: tx,
      ...(lock && { lock: tx.LOCK.UPDATE }),
    });
    if (!shipment) throw new ApiError(HttpStatus.NOT_FOUND, 'SHIPMENT_NOT_FOUND');
    return shipment;
  }

  private async toViews(rows: Cost[], tx: Transaction): Promise<CostView[]> {
    if (rows.length === 0) return [];
    const users = await this.users.findAll({
      where: { id: rows.map((r) => r.createdBy) },
      attributes: ['id', 'fullName'],
      transaction: tx,
    });
    const nameOf = new Map(users.map((u) => [u.id, u.fullName]));
    return rows.map((r) => ({
      id: r.id,
      ticketId: r.ticketId ?? null,
      shipmentId: r.shipmentId ?? null,
      label: r.label,
      amount: Number(r.amount),
      currency: r.currency,
      baseAmount: Number(r.baseAmount),
      baseCurrency: r.baseCurrency,
      rate: r.rate,
      createdBy: nameOf.get(r.createdBy)!,
      createdAt: r.createdAt,
      archivedAt: r.archivedAt,
    }));
  }

  private record(actor: Principal, action: string, cost: CostView, meta: ClientMeta) {
    return this.audit.record({
      action,
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      targetType: 'cost',
      targetId: cost.id,
      metadata: {
        ...(cost.ticketId ? { ticketId: cost.ticketId } : { shipmentId: cost.shipmentId }),
        amount: cost.amount,
        currency: cost.currency,
      },
      meta,
    });
  }

  private run<T>(actor: Principal, work: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.db.run({ tenantId: actor.tenantId, userId: actor.userId }, work);
  }
}

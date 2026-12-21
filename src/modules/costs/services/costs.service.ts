import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op, type Transaction } from 'sequelize';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError } from '../../../common/api-error.js';
import type { ClientMeta } from '../../../common/client-meta.js';
import { toBase } from '../../../common/money/to-base.js';
import { paginate, type Paginated } from '../../../common/pagination/index.js';
import {
  Cost,
  ExchangeRate,
  Tenant,
  Ticket,
  User,
  type ConfirmedRate,
} from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type { CreateCostDto, ListCostsQuery } from '../schemas/costs.schemas.js';

export interface CostView {
  id: string;
  ticketId: string;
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
    @InjectModel(Cost) private readonly costs: typeof Cost,
    @InjectModel(Ticket) private readonly tickets: typeof Ticket,
    @InjectModel(Tenant) private readonly tenants: typeof Tenant,
    @InjectModel(ExchangeRate) private readonly rates: typeof ExchangeRate,
    @InjectModel(User) private readonly users: typeof User,
  ) {}

  list(actor: Principal, ticketId: string, query: ListCostsQuery): Promise<Paginated<CostView>> {
    return this.run(actor, async (tx) => {
      await this.assertTicket(actor, ticketId, tx);
      const page = await paginate(this.costs, query, {
        where: {
          tenantId: actor.tenantId,
          ticketId,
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
    ticketId: string,
    dto: CreateCostDto,
    meta: ClientMeta,
  ): Promise<CostView> {
    const view = await this.run(actor, async (tx) => {
      await this.assertTicket(actor, ticketId, tx);
      const { tenantId, userId } = actor;
      const tenant = (await this.tenants.findByPk(tenantId, { transaction: tx }))!;
      const base = tenant.baseCurrency;
      const rate = dto.currency === base ? null : (dto.rate ?? null);
      const row = await this.costs.create(
        {
          tenantId,
          ticketId,
          label: dto.label,
          amount: dto.amount,
          currency: dto.currency,
          baseAmount: toBase(dto.amount, dto.currency, base, rate),
          baseCurrency: base,
          rate,
          createdBy: userId,
        },
        { transaction: tx },
      );
      if (rate)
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
      return (await this.toViews([row], tx))[0];
    });
    await this.record(actor, 'cost.added', view, meta);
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
      await row.update({ archivedAt: archived ? new Date() : null }, { transaction: tx });
      return (await this.toViews([row], tx))[0];
    });
    await this.record(actor, archived ? 'cost.archived' : 'cost.unarchived', view, meta);
    return view;
  }

  private async assertTicket(actor: Principal, id: string, tx: Transaction): Promise<void> {
    const found = await this.tickets.findOne({
      where: { id, tenantId: actor.tenantId },
      attributes: ['id'],
      transaction: tx,
    });
    if (!found) throw new ApiError(HttpStatus.NOT_FOUND, 'TICKET_NOT_FOUND');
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
      ticketId: r.ticketId,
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
      metadata: { ticketId: cost.ticketId, amount: cost.amount, currency: cost.currency },
      meta,
    });
  }

  private run<T>(actor: Principal, work: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.db.run({ tenantId: actor.tenantId, userId: actor.userId }, work);
  }
}

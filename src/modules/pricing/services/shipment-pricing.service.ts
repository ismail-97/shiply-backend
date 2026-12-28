import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op, type Transaction } from 'sequelize';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError } from '../../../common/api-error.js';
import type { ClientMeta } from '../../../common/client-meta.js';
import { visibleShipments } from '../../../common/permissions/utils/visible-shipments.js';
import { QuoteService } from '../../../common/pricing/quote.service.js';
import type { QuoteView } from '../../../common/pricing/quote.types.js';
import { Shipment } from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type { ManualPricingDto } from '../schemas/pricing.schemas.js';

/** The staff view of a shipment's price, and the changes owner and admin may make to it. */
@Injectable()
export class ShipmentPricingService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly quotes: QuoteService,
    @InjectModel(Shipment) private readonly shipments: typeof Shipment,
  ) {}

  get(actor: Principal, id: string): Promise<QuoteView> {
    return this.run(actor, async (tx) => this.quotes.quote(await this.find(actor, id, tx), tx));
  }

  /** Replaces everything entered by hand; empty lists go back to the price list alone. */
  async set(
    actor: Principal,
    id: string,
    dto: ManualPricingDto,
    meta: ClientMeta,
  ): Promise<QuoteView> {
    const view = await this.run(actor, async (tx) => {
      const row = await this.find(actor, id, tx, true);
      if (await this.quotes.liveInvoice(id, tx))
        throw new ApiError(HttpStatus.CONFLICT, 'SHIPMENT_PRICE_LOCKED');
      const empty = !dto.overrides.length && !dto.adjustments.length;
      // Amounts are meaningless without the currency they were typed in.
      const currency = dto.currency ?? (await this.quotes.quote(row, tx)).currency;
      if (!empty && row.goodsCurrency && currency !== row.goodsCurrency)
        throw new ApiError(HttpStatus.CONFLICT, 'GOODS_CURRENCY_MISMATCH');
      await row.update({ manualPricing: empty ? null : { ...dto, currency } }, { transaction: tx });
      const quote = await this.quotes.quote(row, tx);
      if (quote.total !== null && quote.total < 0)
        throw new ApiError(HttpStatus.BAD_REQUEST, 'INVALID_TOTAL');
      return quote;
    });
    await this.audit.record({
      action: 'shipment.pricing_changed',
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      targetType: 'shipment',
      targetId: id,
      metadata: { ...dto },
      meta,
    });
    return view;
  }

  private async find(
    actor: Principal,
    id: string,
    tx: Transaction,
    lock = false,
  ): Promise<Shipment> {
    const row = await this.shipments.findOne({
      where: { [Op.and]: [{ id, tenantId: actor.tenantId }, visibleShipments(actor)] },
      transaction: tx,
      ...(lock && { lock: tx.LOCK.UPDATE }),
    });
    if (!row) throw new ApiError(HttpStatus.NOT_FOUND, 'SHIPMENT_NOT_FOUND');
    return row;
  }

  private run<T>(actor: Principal, work: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.db.run({ tenantId: actor.tenantId, userId: actor.userId }, work);
  }
}

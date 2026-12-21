import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op } from 'sequelize';
import type { Principal } from '../../auth/auth.types.js';
import { ExchangeRate, type ConfirmedRate } from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type { LatestRateQuery } from '../schemas/payments.schemas.js';

export interface LatestRateView {
  /** The newest rate confirmed for the pair, in the direction it was typed. */
  rate: (ConfirmedRate & { confirmedAt: Date }) | null;
}

/** Only rates people entered: nothing is fetched from outside, and nothing is applied unasked. */
@Injectable()
export class ExchangeRatesService {
  constructor(
    private readonly db: TenantDb,
    @InjectModel(ExchangeRate) private readonly rates: typeof ExchangeRate,
  ) {}

  latest(actor: Principal, { from, to }: LatestRateQuery): Promise<LatestRateView> {
    return this.db.run({ tenantId: actor.tenantId, userId: actor.userId }, async (tx) => {
      const row = await this.rates.findOne({
        where: {
          tenantId: actor.tenantId,
          [Op.or]: [
            { fromCurrency: from, toCurrency: to },
            { fromCurrency: to, toCurrency: from },
          ],
        },
        order: [['createdAt', 'DESC']],
        transaction: tx,
      });
      return {
        rate: row && {
          from: row.fromCurrency,
          to: row.toCurrency,
          rate: Number(row.rate),
          confirmedAt: row.createdAt,
        },
      };
    });
  }
}

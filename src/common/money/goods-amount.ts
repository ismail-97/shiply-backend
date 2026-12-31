import { HttpStatus } from '@nestjs/common';
import type { ConfirmedRate, PriceUnit } from '../../database/models/index.js';
import { ApiError } from '../api-error.js';
import { toBase } from './to-base.js';

const THOUSANDTHS = 1000;

/** The price of so many pieces or kg. Integer arithmetic, because half a kg is not a whole number. */
export function goodsAmount(unitAmount: number, quantity: string | number): number {
  const thousandths = BigInt(Math.round(Number(quantity) * THOUSANDTHS));
  return Number((BigInt(unitAmount) * thousandths * 2n + 1000n) / 2000n);
}

/** Pieces are whole; kg may be split. */
export function assertQuantity(unit: PriceUnit, quantity: number): void {
  if (unit === 'unit' && !Number.isInteger(quantity))
    throw new ApiError(HttpStatus.BAD_REQUEST, 'QUANTITY_NOT_WHOLE');
}

/** Goods counted in kg weigh what they count; for pieces it is what someone entered, if anything. */
export function goodsWeight(
  unit: PriceUnit,
  quantity: number,
  entered: number | null | undefined,
): number | null {
  if (unit === 'unit') return entered ?? null;
  return Math.round(quantity * 100) / 100 || null;
}

export interface GoodsCost {
  amount: number;
  currency: string;
  rate?: ConfirmedRate | null;
}

/** The cost columns of a line or lot: one piece or kg as entered, the whole of it in `base`. */
export function goodsCostColumns(cost: GoodsCost, quantity: string | number, base: string) {
  const rate = cost.currency === base ? null : (cost.rate ?? null);
  return {
    costAmount: cost.amount,
    costCurrency: cost.currency,
    costRate: rate,
    costBaseAmount: toBase(goodsAmount(cost.amount, quantity), cost.currency, base, rate),
    costBaseCurrency: base,
  };
}

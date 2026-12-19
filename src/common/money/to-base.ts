import { HttpStatus } from '@nestjs/common';
import type { ConfirmedRate } from '../../database/models/index.js';
import { ApiError } from '../api-error.js';
import { convert } from './money.js';

/** An amount in the company's currency. Refused when that needs a rate nobody confirmed. */
export function toBase(
  amount: number,
  currency: string,
  base: string,
  rate: ConfirmedRate | null | undefined,
): number {
  const result = convert(amount, currency, base, rate ? [rate] : []);
  if (result === null) throw new ApiError(HttpStatus.BAD_REQUEST, 'RATE_REQUIRED');
  return result;
}

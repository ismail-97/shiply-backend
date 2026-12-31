import type { PriceUnit } from '../../../database/models/index.js';

export interface AmountView {
  /** Minor units. */
  amount: number;
  currency: string;
}

export interface ProductView {
  id: string;
  name: string;
  /** `cost` and `price` are of one of these. */
  unit: PriceUnit;
  /** Left out for roles that may not see costs. */
  cost?: AmountView | null;
  price: AmountView | null;
  /** One piece. Null for products counted in kg. */
  weightKg: number | null;
  archivedAt: Date | null;
}

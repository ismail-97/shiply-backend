export interface AmountView {
  /** Minor units. */
  amount: number;
  currency: string;
}

export interface ProductView {
  id: string;
  name: string;
  /** Left out for roles that may not see costs. */
  cost?: AmountView | null;
  price: AmountView | null;
  weightKg: number | null;
  archivedAt: Date | null;
}

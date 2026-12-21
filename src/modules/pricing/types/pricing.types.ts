import type { PriceUnit } from '../../../database/models/index.js';

export interface PriceItemView {
  categoryId: string | null;
  categoryName: string | null;
  originCountry: string | null;
  destinationCountry: string | null;
  unit: PriceUnit;
  amount: number;
}

export interface PriceVersionView {
  id: string;
  effectiveFrom: string;
  createdAt: Date;
  items: PriceItemView[];
}

export interface PriceListView {
  id: string;
  name: string;
  currency: string;
  isDefault: boolean;
  /** The version in force today; null until one takes effect. */
  current: PriceVersionView | null;
  archivedAt: Date | null;
}

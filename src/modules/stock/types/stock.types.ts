import type { StockSource } from '../../../common/stock/stock-ledger.service.js';
import type { ConfirmedRate, LossReason, PriceUnit } from '../../../database/models/index.js';
import type { StockState } from '../schemas/stock.schemas.js';

export interface LossView {
  id: string;
  quantity: number;
  reason: LossReason;
  note: string | null;
  createdBy: string;
  createdAt: Date;
}

export interface GoodsToStockView {
  stockId: string;
  /** Nothing was left in it. */
  shipmentArchived: boolean;
}

/** Owner and admin only: it says what the goods cost. */
export interface StockView {
  id: string;
  product: { id: string; name: string };
  unit: PriceUnit;
  /** Null for stock that came without a ticket in the system. */
  ticket: StockSource | null;
  state: StockState;
  /** As bought. */
  quantity: number;
  /** Taken by orders and not returned, paid or not. */
  sold: number;
  /** What is left of it. */
  remaining: number;
  weightKg: number | null;
  price: { amount: number; currency: string } | null;
  /** `amount` is one piece or kg, `baseAmount` all that was bought. */
  cost: {
    amount: number;
    currency: string;
    rate: ConfirmedRate | null;
    baseAmount: number;
    baseCurrency: string;
  };
  losses: LossView[];
  arrivedAt: Date | null;
  createdAt: Date;
}

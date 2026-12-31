import type { StockSource } from '../../../common/stock/stock-ledger.service.js';
import type { LossReason, OrderStatus, PriceUnit } from '../../../database/models/index.js';

export interface OrderLineView {
  id: string;
  stockLotId: string;
  product: { id: string; name: string };
  unit: PriceUnit;
  /** The ticket the goods came with; null for stock without one. */
  ticket: StockSource | null;
  /** As ordered. */
  quantity: number;
  returned: number;
  /** One piece or kg. */
  price: number;
  /** Of what was not returned. */
  amount: number;
}

export interface OrderReturnView {
  id: string;
  lineId: string;
  productName: string;
  unit: PriceUnit;
  quantity: number;
  outcome: 'stock' | LossReason;
  note: string | null;
  createdBy: string;
  createdAt: Date;
}

export interface OrderView {
  id: string;
  number: number;
  customer: { id: string; name: string };
  currency: string;
  status: OrderStatus;
  note: string | null;
  lines: OrderLineView[];
  returns: OrderReturnView[];
  total: number;
  /** Less what was given back. */
  paid: number;
  /** Below zero is owed to the customer. */
  balance: number;
  editable: boolean;
  createdBy: string;
  createdAt: Date;
}

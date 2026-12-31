import type { PriceUnit } from '../../../database/models/index.js';

/** Why a trip has no profit figure yet. */
export type Missing = 'NO_COST' | 'NO_SHARE' | 'NO_RATE' | 'NO_GOODS_COST';

/** What the stock of a trip or a month did to its profit. Minor units of the base currency. */
export interface StockTotals {
  /** From orders with a payment. Part of `revenue`. */
  stockRevenue: number;
  /** What the goods in them were bought for. */
  stockCosts: number;
  /** What the expired, damaged and missing goods were bought for. */
  stockLosses: number;
  /** What the goods nobody paid for yet were bought for. Not in the profit. */
  stockOpenCosts: number;
}

/** All amounts are minor units of the company's base currency. */
export interface TripReport extends StockTotals {
  ticketId: string;
  travelerName: string;
  bookingRef: string | null;
  /** Outbound departure, airport wall-clock time. */
  departsAt: string;
  route: string;
  shipments: number;
  /** Shipments with no payment yet: not part of the revenue. */
  awaiting: number;
  revenue: number;
  collected: number;
  ticketShare: number;
  /** Spent on the ticket itself. */
  otherCosts: number;
  /** Spent on its shipments, paid for or not. */
  shipmentCosts: number;
  /** What the resold goods were bought for, on shipments that count as revenue. */
  goodsCosts: number;
  /** What those goods were sold for. Part of `revenue`. */
  goodsRevenue: number;
  /** Some of its stock is not sold, or ordered but not paid: the profit will still change. */
  stockOpen: boolean;
  /** Null while something is missing. */
  profit: number | null;
  missing: Missing[];
}

export interface TripShipment {
  id: string;
  number: number;
  customerName: string;
  /** In the invoice's own currency, with the costs on top; null until the first payment. */
  invoiced: { currency: string; total: number | null; paid: number } | null;
  /** What it would cost today, while there is no invoice. */
  estimate: { currency: string; total: number | null } | null;
  /** Spent on it, in the base currency. Leaves out amounts that still need a rate. */
  costs: number;
}

/** One lot of the trip's stock: `quantity` is `sold`, `lost` and `open` together. */
export interface TripStock {
  id: string;
  productName: string;
  unit: PriceUnit;
  quantity: number;
  /** In orders with a payment. */
  sold: number;
  lost: number;
  /** Not sold yet, and the part of it that is in unpaid orders. */
  open: number;
  unpaid: number;
  revenue: number;
  cost: number;
  lostCost: number;
}

export type TripDetail = TripReport & {
  baseCurrency: string;
  items: TripShipment[];
  stock: TripStock[];
};

/** Totals cover complete trips only; `incomplete` counts the ones left out. */
export interface MonthReport extends StockTotals {
  month: string;
  trips: number;
  incomplete: number;
  awaiting: number;
  revenue: number;
  collected: number;
  ticketShare: number;
  otherCosts: number;
  shipmentCosts: number;
  goodsCosts: number;
  goodsRevenue: number;
  /** Complete trips whose stock is not all sold and paid for. */
  open: number;
  profit: number;
}

/** Stock that came without a ticket, by the month it was sold or lost in. */
export interface LooseStockMonth {
  month: string;
  revenue: number;
  collected: number;
  costs: number;
  losses: number;
  profit: number;
  /** Sales and losses left out because a rate is missing. */
  incomplete: number;
}

/** Here `incomplete` counts the lots that miss a rate, sold or not. */
export interface LooseStockTotals extends Omit<LooseStockMonth, 'month'> {
  /** What the goods nobody paid for yet were bought for. Not in the profit. */
  openCosts: number;
}

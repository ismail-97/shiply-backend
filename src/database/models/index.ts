import { Cost } from './cost.model.js';
import { Attachment } from './attachment.model.js';
import { ChatFile } from './chat-file.model.js';
import { ChatMessage } from './chat-message.model.js';
import { ChatRead } from './chat-read.model.js';
import { PriceList } from './price-list.model.js';
import { PriceListVersion } from './price-list-version.model.js';
import { PriceListItem } from './price-list-item.model.js';
import { Invoice } from './invoice.model.js';
import { InvoiceLine } from './invoice-line.model.js';
import { Payment } from './payment.model.js';
import { ExchangeRate } from './exchange-rate.model.js';
import { Shipment } from './shipment.model.js';
import { ShipmentAssignee } from './shipment-assignee.model.js';
import { ShipmentGoods } from './shipment-goods.model.js';
import { ShipmentItem } from './shipment-item.model.js';
import { ShipmentStatusHistory } from './shipment-status-history.model.js';
import { Flight } from './flight.model.js';
import { Ticket } from './ticket.model.js';
import { TicketLeg } from './ticket-leg.model.js';
import { TicketLegBaggage } from './ticket-leg-baggage.model.js';
import { Airline } from './airline.model.js';
import { FlightTemplate } from './flight-template.model.js';
import { BaggageType } from './baggage-type.model.js';
import { Category } from './category.model.js';
import { Product } from './product.model.js';
import { StockLot } from './stock-lot.model.js';
import { StockLoss } from './stock-loss.model.js';
import { Order } from './order.model.js';
import { OrderLine } from './order-line.model.js';
import { OrderReturn } from './order-return.model.js';
import { Country } from './country.model.js';
import { Customer } from './customer.model.js';
import { CustomerAddress } from './customer-address.model.js';
import { CustomerPhone } from './customer-phone.model.js';
import { Traveler } from './traveler.model.js';
import { TravelerPhone } from './traveler-phone.model.js';
import { AuditLog } from './audit-log.model.js';
import { AuthToken } from './auth-token.model.js';
import { Invitation } from './invitation.model.js';
import { Membership } from './membership.model.js';
import { RefreshToken } from './refresh-token.model.js';
import { Tenant } from './tenant.model.js';
import { User } from './user.model.js';

export { CHAT_TARGETS, type ChatTarget } from './chat-message.model.js';
export * from './money.js';
export { ATTACHMENT_TARGETS, type AttachmentTarget } from './attachment.model.js';
export * from './roles.js';
export * from './shipment-status.js';
export { LOSS_REASONS, type LossReason } from './stock-loss.model.js';
export type { PaymentKind } from './payment.model.js';
export { ORDER_STATUSES, type OrderStatus } from './order.model.js';
export {
  Cost,
  Attachment,
  ChatFile,
  ChatMessage,
  ChatRead,
  PriceList,
  PriceListVersion,
  PriceListItem,
  Invoice,
  InvoiceLine,
  Payment,
  ExchangeRate,
  Shipment,
  ShipmentAssignee,
  ShipmentGoods,
  ShipmentItem,
  ShipmentStatusHistory,
  Flight,
  FlightTemplate,
  Ticket,
  TicketLeg,
  TicketLegBaggage,
  Airline,
  BaggageType,
  Category,
  Product,
  StockLot,
  StockLoss,
  Order,
  OrderLine,
  OrderReturn,
  Country,
  Customer,
  CustomerAddress,
  CustomerPhone,
  Traveler,
  TravelerPhone,
  AuditLog,
  AuthToken,
  Invitation,
  Membership,
  RefreshToken,
  Tenant,
  User,
};

/** Single registry: DatabaseModule registers these, feature modules use forFeature() with a subset. */
export const MODELS = [
  Cost,
  Attachment,
  ChatFile,
  ChatMessage,
  ChatRead,
  PriceList,
  PriceListVersion,
  PriceListItem,
  Invoice,
  InvoiceLine,
  Payment,
  ExchangeRate,
  Shipment,
  ShipmentAssignee,
  ShipmentGoods,
  ShipmentItem,
  ShipmentStatusHistory,
  Flight,
  FlightTemplate,
  Ticket,
  TicketLeg,
  TicketLegBaggage,
  Airline,
  BaggageType,
  Category,
  Product,
  StockLot,
  StockLoss,
  Order,
  OrderLine,
  OrderReturn,
  Country,
  Customer,
  CustomerAddress,
  CustomerPhone,
  Traveler,
  TravelerPhone,
  User,
  Tenant,
  Membership,
  Invitation,
  RefreshToken,
  AuthToken,
  AuditLog,
];

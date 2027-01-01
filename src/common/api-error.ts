import { HttpException } from '@nestjs/common';

/** Machine-readable codes. The frontend maps each one to a translated message (en/ar/tr). */
export type ErrorCode =
  | 'INVALID_CREDENTIALS'
  | 'EMAIL_NOT_VERIFIED'
  | 'EMAIL_TAKEN'
  | 'NOT_A_MEMBER'
  | 'NO_ACTIVE_MEMBERSHIP'
  | 'INVALID_TOKEN'
  | 'INVALID_SELECTION_TOKEN'
  | 'INVALID_REFRESH_TOKEN'
  /** Another request just spent this token (two tabs refreshing at once). Retry; the session is fine. */
  | 'REFRESH_RACE'
  | 'TOO_MANY_REQUESTS'
  | 'MEMBER_NOT_FOUND'
  | 'INVITATION_NOT_FOUND'
  | 'INVALID_INVITATION'
  | 'ALREADY_MEMBER'
  | 'ACCOUNT_EXISTS'
  | 'EMAIL_MISMATCH'
  | 'CANNOT_MODIFY_SELF'
  | 'CANNOT_MODIFY_MEMBER'
  | 'CANNOT_GRANT_ROLE'
  | 'CATEGORY_NOT_FOUND'
  | 'PRODUCT_NOT_FOUND'
  | 'AIRLINE_NOT_FOUND'
  | 'BAGGAGE_TYPE_NOT_FOUND'
  | 'CUSTOMER_NOT_FOUND'
  | 'TRAVELER_NOT_FOUND'
  /** Another active record already has this name. */
  | 'NAME_TAKEN'
  | 'INVALID_DEFAULT'
  | 'UNKNOWN_COUNTRY'
  | 'PORTAL_ALREADY_INVITED'
  | 'FLIGHT_NOT_FOUND'
  /** Same airline, number and departure time as an active flight. */
  | 'FLIGHT_EXISTS'
  | 'FLIGHT_TEMPLATE_NOT_FOUND'
  | 'FLIGHT_TEMPLATE_EXISTS'
  | 'INVALID_FLIGHT_TIMES'
  | 'TICKET_NOT_FOUND'
  /** Not a readable zip, no chat inside, or more messages than one import takes. */
  | 'IMPORT_INVALID'
  | 'IMPORT_NO_CHAT'
  | 'IMPORT_TOO_LONG'
  | 'CHAT_ALREADY_IMPORTED'
  | 'REPLY_TARGET_NOT_FOUND'
  /** An import's reply points at itself, a later message or one outside the list. */
  | 'IMPORT_INVALID_REPLY'
  /** Only messages brought in from another app can be linked to their answer afterwards. */
  | 'MESSAGE_NOT_IMPORTED'
  | 'MESSAGE_NOT_FOUND'
  | 'NOTE_NOT_FOUND'
  /** Written as a note, so it has no conversation to go back to. */
  | 'NOTE_NOT_FROM_CHAT'
  | 'NOTE_NOT_YOURS'
  | 'IMPORT_UNKNOWN_SENDER'
  /** Setting who sent a file, or when, is for the owners who import. */
  | 'IMPORT_NOT_ALLOWED'
  /** The traveler already has a seat on this flight. */
  | 'FLIGHT_ALREADY_BOOKED'
  | 'LEG_NOT_FOUND'
  | 'INVALID_TICKET_COST'
  /** Our share needs a cost and cannot exceed it. */
  | 'INVALID_PAID_SHARE'
  | 'MONEY_NOT_ALLOWED'
  | 'SHIPMENT_NOT_FOUND'
  /** Not an active member of the team, or a customer login. */
  | 'ASSIGNEE_NOT_FOUND'
  | 'ADDRESS_NOT_FOUND'
  | 'PHONE_NOT_FOUND'
  /** Archiving or removing would orphan shipments that ride on it. */
  | 'FLIGHT_HAS_SHIPMENTS'
  | 'TICKET_HAS_SHIPMENTS'
  | 'LEG_HAS_SHIPMENTS'
  /** One live shipment per customer per ticket leg. */
  | 'CUSTOMER_ALREADY_ON_LEG'
  | 'PRICE_LIST_NOT_FOUND'
  /** An item line has no price in any applicable list and none was entered by hand. */
  | 'PRICE_MISSING'
  /** A discount larger than the goods, or nothing to pay. */
  | 'INVALID_TOTAL'
  /** Items, weights, customer and price are fixed once a payment exists. */
  | 'SHIPMENT_PRICE_LOCKED'
  | 'SHIPMENT_HAS_PAYMENTS'
  | 'GOODS_NOT_FOUND'
  /** Goods become stock only up to what the line has, and with a known cost. */
  | 'GOODS_NOT_ENOUGH'
  | 'GOODS_COST_MISSING'
  /** A shipment has one currency: that of its goods and of the prices entered by hand. */
  | 'GOODS_CURRENCY_MISMATCH'
  /** A conversion was needed and no rate was confirmed for it. */
  | 'RATE_REQUIRED'
  | 'OVERPAYMENT'
  | 'PAYMENT_NOT_FOUND'
  | 'PAYMENT_ALREADY_VOIDED'
  | 'ATTACHMENT_NOT_FOUND'
  | 'TOO_MANY_FILES'
  /** The file in storage is missing or not the size that was announced. */
  | 'UPLOAD_INCOMPLETE'
  | 'FILE_NOT_SHAREABLE'
  | 'CHAT_FILE_NOT_FOUND'
  | 'COST_NOT_FOUND'
  | 'COST_ALREADY_PAID'
  /** Half a piece. */
  | 'QUANTITY_NOT_WHOLE'
  | 'STOCK_NOT_FOUND'
  | 'STOCK_NOT_ARRIVED'
  | 'STOCK_ALREADY_ARRIVED'
  /** More than there is left, or less than is already gone. */
  | 'STOCK_NOT_ENOUGH'
  | 'STOCK_HAS_LOSSES'
  | 'STOCK_HAS_ORDERS'
  /** Archiving or removing would orphan stock that came on it. */
  | 'FLIGHT_HAS_STOCK'
  | 'TICKET_HAS_STOCK'
  | 'LEG_HAS_STOCK'
  | 'ORDER_NOT_FOUND'
  /** Its goods and prices are fixed once it has a payment or a return. */
  | 'ORDER_LOCKED'
  | 'RETURN_NOT_FOUND'
  | 'RETURN_TOO_MUCH'
  /** More than the customer is owed. */
  | 'REFUND_TOO_MUCH'
  | 'ORDER_HAS_REFUNDS';

export class ApiError extends HttpException {
  constructor(
    status: number,
    readonly code: ErrorCode,
  ) {
    super({ statusCode: status, code }, status);
  }
}

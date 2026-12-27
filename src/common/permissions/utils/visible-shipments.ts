import { Op, literal, type WhereOptions } from 'sequelize';
import type { Principal } from '../../../modules/auth/auth.types.js';
import { roleAllows } from './role-allows.js';

/** Reads the user from the transaction's context, so outside `TenantDb.run` it matches nothing. */
const ASSIGNED = `(SELECT shipment_id FROM shipment_assignees WHERE user_id = app_user_id())`;

/**
 * Limits a Shipment query to what the caller may open: everything for owner and admin, only the
 * shipments they are assigned to for an editor. Every staff read or write of a shipment, or of
 * something that belongs to one, goes through this or `visibleShipmentsSql`.
 */
export function visibleShipments(actor: Principal): WhereOptions {
  return roleAllows(actor.role, 'viewAllShipments') ? {} : { id: { [Op.in]: literal(ASSIGNED) } };
}

/** The same rule for raw SQL. `column` holds a shipment id and must never come from input. */
export function visibleShipmentsSql(actor: Principal, column: string): string {
  return roleAllows(actor.role, 'viewAllShipments') ? '' : `AND ${column} IN ${ASSIGNED}`;
}

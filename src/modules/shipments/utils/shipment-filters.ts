import { Op, literal, type WhereOptions } from 'sequelize';
import type { Sequelize } from 'sequelize-typescript';
import type { ListShipmentsQuery } from '../schemas/shipments.schemas.js';

const DAY_MS = 86_400_000;

/**
 * Conditions for the filters of the shipment list: values of one filter are alternatives, separate
 * filters all apply. They narrow what the caller may see and never replace `visibleShipments`.
 */
export function shipmentFilters(query: ListShipmentsQuery, sequelize: Sequelize): WhereOptions[] {
  const { status, paymentStatus, customerId, ticketLegId, assigneeId, unassigned } = query;
  const filters: WhereOptions[] = [];
  if (status) filters.push({ status });
  if (paymentStatus) filters.push({ paymentStatus });
  if (customerId) filters.push({ customerId });
  if (ticketLegId) filters.push({ ticketLegId });

  const legs = legsMatching(query, sequelize);
  if (legs) filters.push({ ticketLegId: { [Op.in]: literal(legs) } });

  const people: WhereOptions[] = [];
  if (assigneeId)
    people.push({
      id: {
        [Op.in]: literal(
          `(SELECT shipment_id FROM shipment_assignees WHERE user_id IN (${list(assigneeId, sequelize)}))`,
        ),
      },
    });
  if (unassigned)
    people.push({ id: { [Op.notIn]: literal('(SELECT shipment_id FROM shipment_assignees)') } });
  if (people.length) filters.push({ [Op.or]: people });
  return filters;
}

/** One subquery, so flight, traveler and dates are met by the same leg and not by two of a ticket. */
function legsMatching(
  { flightId, travelerId, departsFrom, departsTo }: ListShipmentsQuery,
  sequelize: Sequelize,
): string | null {
  const joins: string[] = [];
  const where: string[] = [];
  if (flightId) where.push(`l.flight_id IN (${list(flightId, sequelize)})`);
  if (travelerId) {
    joins.push('JOIN tickets t ON t.id = l.ticket_id');
    where.push(`t.traveler_id IN (${list(travelerId, sequelize)})`);
  }
  if (departsFrom || departsTo) joins.push('JOIN flights f ON f.id = l.flight_id');
  // Airport wall-clock times are stored as if they were UTC.
  if (departsFrom)
    where.push(`f.departs_at_local >= ${sequelize.escape(`${departsFrom}T00:00:00Z`)}`);
  if (departsTo) {
    const nextDay = new Date(Date.parse(departsTo) + DAY_MS).toISOString();
    where.push(`f.departs_at_local < ${sequelize.escape(nextDay)}`);
  }
  if (!where.length) return null;
  return `(SELECT l.id FROM ticket_legs l ${joins.join(' ')} WHERE ${where.join(' AND ')})`;
}

const list = (ids: readonly string[], sequelize: Sequelize) =>
  ids.map((id) => sequelize.escape(id)).join(', ');

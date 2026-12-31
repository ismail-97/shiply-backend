import { Injectable } from '@nestjs/common';
import { QueryTypes, type Transaction } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';

/** Cargo weight already assigned to ticket legs. Runs inside the caller's tenant transaction. */
@Injectable()
export class LegLoadService {
  constructor(private readonly sequelize: Sequelize) {}

  async byLeg(legIds: readonly string[], tx: Transaction): Promise<Map<string, number>> {
    if (legIds.length === 0) return new Map();
    const rows = await this.sequelize.query<{ leg: string; kg: string }>(
      `SELECT leg, sum(weight_kg) AS kg
         FROM (SELECT s.ticket_leg_id AS leg, w.weight_kg
                 FROM shipments s
                 JOIN (SELECT shipment_id, weight_kg FROM shipment_items
                       UNION ALL
                       SELECT shipment_id, weight_kg FROM shipment_goods) w ON w.shipment_id = s.id
                WHERE s.ticket_leg_id IN (:legIds) AND s.archived_at IS NULL
               UNION ALL
               SELECT ticket_leg_id, weight_kg
                 FROM stock_lots
                WHERE ticket_leg_id IN (:legIds) AND archived_at IS NULL) cargo
        GROUP BY leg`,
      { replacements: { legIds: [...legIds] }, type: QueryTypes.SELECT, transaction: tx },
    );
    return new Map(rows.map((r) => [r.leg, Number(r.kg)]));
  }
}

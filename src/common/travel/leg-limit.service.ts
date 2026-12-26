import { HttpStatus, Injectable } from '@nestjs/common';
import { QueryTypes, type Transaction } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { ApiError } from '../api-error.js';

/**
 * A customer has at most one live shipment per ticket leg. Several customers share a leg, and one
 * customer may ride several legs of a flight. Writers take a per-leg lock, held until commit, before
 * checking, so two of them cannot both pass.
 */
@Injectable()
export class LegLimitService {
  constructor(private readonly sequelize: Sequelize) {}

  /** Before putting a shipment on this leg for this customer. */
  async assertCustomerFree(
    legId: string,
    customerId: string,
    exceptShipmentId: string | null,
    tx: Transaction,
  ): Promise<void> {
    await this.sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:key))', {
      replacements: { key: `shipment-leg:${legId}` },
      type: QueryTypes.SELECT,
      transaction: tx,
    });
    const taken = await this.sequelize.query(
      `SELECT 1
         FROM shipments
        WHERE ticket_leg_id = :legId AND customer_id = :customerId
          AND archived_at IS NULL AND id IS DISTINCT FROM :except
        LIMIT 1`,
      {
        replacements: { legId, customerId, except: exceptShipmentId },
        type: QueryTypes.SELECT,
        transaction: tx,
      },
    );
    if (taken.length) throw new ApiError(HttpStatus.CONFLICT, 'CUSTOMER_ALREADY_ON_LEG');
  }
}

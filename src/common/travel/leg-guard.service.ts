import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import type { Transaction } from 'sequelize';
import { Flight, StockLot, Ticket, TicketLeg } from '../../database/models/index.js';
import { ApiError } from '../api-error.js';

/** What may be put on a ticket leg, and what keeps it from going. Runs in the caller's tenant tx. */
@Injectable()
export class LegGuardService {
  constructor(
    @InjectModel(TicketLeg) private readonly legs: typeof TicketLeg,
    @InjectModel(Ticket) private readonly tickets: typeof Ticket,
    @InjectModel(Flight) private readonly flights: typeof Flight,
    @InjectModel(StockLot) private readonly lots: typeof StockLot,
  ) {}

  /**
   * Checks a leg may take new cargo. The share locks make this wait for, and block, a concurrent
   * archive of its ticket or flight.
   */
  async assertOpen(tenantId: string, legId: string, tx: Transaction): Promise<void> {
    const notFound = new ApiError(HttpStatus.NOT_FOUND, 'LEG_NOT_FOUND');
    const leg = await this.legs.findOne({ where: { id: legId, tenantId }, transaction: tx });
    if (!leg) throw notFound;
    const lock = { transaction: tx, lock: tx.LOCK.SHARE };
    const ticket = await this.tickets.findOne({ where: { id: leg.ticketId }, ...lock });
    const flight = await this.flights.findOne({ where: { id: leg.flightId }, ...lock });
    if (!ticket || ticket.archivedAt || !flight || flight.archivedAt) throw notFound;
  }

  async carriesStock(legIds: string[], tx: Transaction): Promise<boolean> {
    const count = await this.lots.count({
      where: { ticketLegId: legIds, archivedAt: null },
      transaction: tx,
    });
    return count > 0;
  }

  /** Removed lots have no list to be moved from, so they let go of a leg that is going away. */
  async releaseArchivedStock(legIds: string[], tx: Transaction): Promise<void> {
    await this.lots.update(
      { ticketLegId: null },
      { where: { ticketLegId: legIds }, transaction: tx },
    );
  }
}

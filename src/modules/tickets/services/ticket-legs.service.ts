import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op, type Transaction } from 'sequelize';
import { ApiError } from '../../../common/api-error.js';
import {
  BaggageType,
  Flight,
  Ticket,
  TicketLeg,
  TicketLegBaggage,
  Shipment,
} from '../../../database/models/index.js';
import { LegLoadService } from '../../../common/travel/leg-load.service.js';
import { FlightLimitService } from '../../../common/travel/flight-limit.service.js';
import type { LegInput } from '../schemas/tickets.schemas.js';

/** Rules and writes for a ticket's legs and their baggage. Always called inside the ticket's tx. */
@Injectable()
export class TicketLegsService {
  constructor(
    @InjectModel(TicketLeg) private readonly legs: typeof TicketLeg,
    @InjectModel(TicketLegBaggage) private readonly baggage: typeof TicketLegBaggage,
    @InjectModel(Flight) private readonly flights: typeof Flight,
    @InjectModel(BaggageType) private readonly baggageTypes: typeof BaggageType,
    @InjectModel(Shipment) private readonly shipments: typeof Shipment,
    private readonly legLoad: LegLoadService,
    private readonly flightLimit: FlightLimitService,
  ) {}

  /** Whether any live shipment rides one of these legs. */
  async carriesShipments(legIds: string[], tx: Transaction): Promise<boolean> {
    const count = await this.shipments.count({
      where: { ticketLegId: legIds, archivedAt: null },
      transaction: tx,
    });
    return count > 0;
  }

  loads(legIds: string[], tx: Transaction): Promise<Map<string, number>> {
    return this.legLoad.byLeg(legIds, tx);
  }

  /** A traveler holds at most one seat per flight, across all their live tickets. */
  async assertNotBooked(
    travelerId: string,
    flightIds: string[],
    ticketId: string | null,
    tx: Transaction,
  ): Promise<void> {
    const clash = await this.legs.findOne({
      where: { flightId: { [Op.in]: flightIds } },
      include: [
        {
          model: Ticket,
          required: true,
          where: {
            travelerId,
            archivedAt: null,
            ...(ticketId && { id: { [Op.ne]: ticketId } }),
          },
        },
      ],
      transaction: tx,
    });
    if (clash) throw new ApiError(HttpStatus.CONFLICT, 'FLIGHT_ALREADY_BOOKED');
  }

  /**
   * Makes the ticket's legs match `input`. A leg is matched by id, else by flight, so surviving legs keep
   * their ids (shipments will ride on them). Archived flights and bag types stay where they already are
   * but cannot be newly picked.
   */
  async replace(ticket: Ticket, input: readonly LegInput[], tx: Transaction): Promise<void> {
    const { id: ticketId, tenantId } = ticket;
    const current = await this.legs.findAll({
      where: { ticketId, tenantId },
      include: [TicketLegBaggage],
      transaction: tx,
    });
    const matched = input.map((leg) => {
      const found = current.find((c) => (leg.id ? c.id === leg.id : c.flightId === leg.flightId));
      if (leg.id && !found) throw new ApiError(HttpStatus.NOT_FOUND, 'LEG_NOT_FOUND');
      return { input: leg, existing: found };
    });

    await this.assertPickable(tenantId, matched, tx);

    const kept = new Set(matched.map((m) => m.existing?.id).filter(Boolean));
    const removed = current.filter((c) => !kept.has(c.id)).map((c) => c.id);
    // Archived shipments keep their leg too, so any reference blocks removal.
    if (
      removed.length &&
      (await this.shipments.count({ where: { ticketLegId: removed }, transaction: tx }))
    )
      throw new ApiError(HttpStatus.CONFLICT, 'LEG_HAS_SHIPMENTS');
    if (removed.length)
      await this.legs.destroy({ where: { id: removed, tenantId }, transaction: tx });

    const movedTo = matched
      .filter((m) => m.existing && m.existing.flightId !== m.input.flightId)
      .map((m) => m.input.flightId);
    for (const { input: leg, existing } of matched) {
      const row = existing
        ? await existing.update({ flightId: leg.flightId }, { transaction: tx })
        : await this.legs.create(
            { ticketId, tenantId, flightId: leg.flightId },
            { transaction: tx },
          );
      await this.baggage.destroy({ where: { ticketLegId: row.id, tenantId }, transaction: tx });
      if (leg.baggage.length)
        await this.baggage.bulkCreate(
          leg.baggage.map((b) => ({ ...b, ticketLegId: row.id, tenantId })) as never[],
          { transaction: tx },
        );
    }
    await this.flightLimit.assertNoDoubles(movedTo, tx);
  }

  private async assertPickable(
    tenantId: string,
    legs: { input: LegInput; existing?: TicketLeg }[],
    tx: Transaction,
  ): Promise<void> {
    const newFlights = legs
      .filter((l) => l.existing?.flightId !== l.input.flightId)
      .map((l) => l.input.flightId);
    if (newFlights.length) {
      const found = await this.flights.count({
        where: { id: newFlights, tenantId, archivedAt: null },
        transaction: tx,
      });
      if (found !== newFlights.length) throw new ApiError(HttpStatus.NOT_FOUND, 'FLIGHT_NOT_FOUND');
    }

    const newTypes = new Set(
      legs.flatMap(({ input, existing }) => {
        const had = new Set(existing?.baggage.map((b) => b.baggageTypeId));
        return input.baggage.map((b) => b.baggageTypeId).filter((id) => !had.has(id));
      }),
    );
    if (newTypes.size) {
      const found = await this.baggageTypes.count({
        where: { id: [...newTypes], tenantId, archivedAt: null },
        transaction: tx,
      });
      if (found !== newTypes.size)
        throw new ApiError(HttpStatus.NOT_FOUND, 'BAGGAGE_TYPE_NOT_FOUND');
    }
  }
}

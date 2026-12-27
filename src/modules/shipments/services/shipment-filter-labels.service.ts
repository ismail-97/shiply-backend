import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op } from 'sequelize';
import type { Principal } from '../../auth/auth.types.js';
import { toFlightSummary } from '../../../common/travel/flight-summary.js';
import { Airline, Flight, Membership, Traveler, User } from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type { FilterLabelsQuery } from '../schemas/shipments.schemas.js';
import type { FilterLabelsView } from '../types/shipments.types.js';

/** Names for the ids of a filter opened from a link. Archived ones still have a name. */
@Injectable()
export class ShipmentFilterLabelsService {
  constructor(
    private readonly db: TenantDb,
    @InjectModel(Flight) private readonly flights: typeof Flight,
    @InjectModel(Traveler) private readonly travelers: typeof Traveler,
    @InjectModel(Membership) private readonly memberships: typeof Membership,
  ) {}

  /** Ids the company does not have are left out. */
  labels(actor: Principal, query: FilterLabelsQuery): Promise<FilterLabelsView> {
    const { tenantId, userId } = actor;
    return this.db.run({ tenantId, userId }, async (transaction) => {
      const [flights, travelers, members] = await Promise.all([
        query.flightId
          ? this.flights.findAll({
              where: { tenantId, id: query.flightId },
              include: [Airline],
              transaction,
            })
          : [],
        query.travelerId
          ? this.travelers.findAll({
              where: { tenantId, id: query.travelerId },
              attributes: ['id', 'name'],
              transaction,
            })
          : [],
        query.assigneeId
          ? this.memberships.findAll({
              where: { tenantId, userId: query.assigneeId, role: { [Op.ne]: 'customer' } },
              include: [{ model: User, as: 'user', attributes: ['id', 'fullName'] }],
              transaction,
            })
          : [],
      ]);
      return {
        flights: flights.map(toFlightSummary),
        travelers: travelers.map((t) => ({ id: t.id, name: t.name })),
        assignees: members.map((m) => ({ id: m.userId, name: m.user.fullName })),
      };
    });
  }
}

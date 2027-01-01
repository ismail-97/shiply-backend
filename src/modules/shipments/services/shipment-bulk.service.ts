import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op, type Transaction } from 'sequelize';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError } from '../../../common/api-error.js';
import type { ClientMeta } from '../../../common/client-meta.js';
import { visibleShipments } from '../../../common/permissions/utils/visible-shipments.js';
import {
  Shipment,
  ShipmentStatusHistory,
  type ShipmentStatus,
} from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import { RealtimeBus } from '../../realtime/realtime-bus.service.js';
import type { BulkUpdateDto } from '../schemas/shipments.schemas.js';
import { ShipmentAssigneesService } from './shipment-assignees.service.js';

/** One change to many shipments: all of them or none, and one live event for the lot. */
@Injectable()
export class ShipmentBulkService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly bus: RealtimeBus,
    private readonly assignees: ShipmentAssigneesService,
    @InjectModel(Shipment) private readonly shipments: typeof Shipment,
    @InjectModel(ShipmentStatusHistory) private readonly history: typeof ShipmentStatusHistory,
  ) {}

  async update(
    actor: Principal,
    { ids, status, assignees }: BulkUpdateDto,
    meta: ClientMeta,
  ): Promise<{ updated: number }> {
    const { tenantId, userId } = actor;
    const { moved, reassigned } = await this.db.run({ tenantId, userId }, async (tx) => {
      const rows = await this.shipments.findAll({
        where: { [Op.and]: [{ id: ids, tenantId }, visibleShipments(actor)] },
        attributes: ['id', 'status'],
        // Always locked in the same order, so two bulk edits cannot wait for each other.
        order: [['id', 'ASC']],
        lock: tx.LOCK.UPDATE,
        transaction: tx,
      });
      if (rows.length !== ids.length)
        throw new ApiError(HttpStatus.NOT_FOUND, 'SHIPMENT_NOT_FOUND');
      return {
        moved: status ? await this.move(actor, rows, status, tx) : [],
        reassigned: assignees ? await this.assignees.change(actor, ids, assignees, tx) : [],
      };
    });

    await this.audit.recordAll(
      moved.map(({ id, from }) => ({
        action: 'shipment.status_changed',
        tenantId,
        actorUserId: userId,
        targetType: 'shipment',
        targetId: id,
        metadata: { from, to: status },
        meta,
      })),
    );
    if (assignees?.mode === 'replace' && reassigned.length)
      await this.bus.restrictChats(
        tenantId,
        reassigned.map((targetId) => ({ targetType: 'shipment', targetId })),
        assignees.userIds,
      );
    const shipmentIds = [...new Set([...moved.map((m) => m.id), ...reassigned])];
    if (shipmentIds.length) await this.bus.emit(tenantId, 'shipments:changed', { shipmentIds });
    return { updated: shipmentIds.length };
  }

  private async move(
    actor: Principal,
    rows: Shipment[],
    status: ShipmentStatus,
    tx: Transaction,
  ): Promise<{ id: string; from: ShipmentStatus }[]> {
    const moved = rows
      .filter((r) => r.status !== status)
      .map((r) => ({ id: r.id, from: r.status }));
    if (!moved.length) return [];
    await this.shipments.update(
      { status },
      { where: { id: moved.map((m) => m.id) }, transaction: tx },
    );
    await this.history.bulkCreate(
      moved.map(({ id, from }) => ({
        tenantId: actor.tenantId,
        shipmentId: id,
        fromStatus: from,
        toStatus: status,
        changedBy: actor.userId,
      })),
      { transaction: tx, returning: false },
    );
    return moved;
  }
}

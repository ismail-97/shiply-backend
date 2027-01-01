import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op, type Transaction, type WhereOptions } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { ApiError } from '../../../common/api-error.js';
import { paginate, searchWhere, type Paginated } from '../../../common/pagination/index.js';
import { Membership, Shipment, ShipmentAssignee, User } from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import { StorageService } from '../../storage/storage.service.js';
import type { AssigneeOptionsQuery } from '../schemas/shipments.schemas.js';
import type { AssigneeView, ShipmentAssigneeView } from '../types/shipments.types.js';

interface AssigneeChange {
  mode: 'add' | 'replace';
  userIds: readonly string[];
}

/** Who works on each shipment, which also decides which editors can open it. */
@Injectable()
export class ShipmentAssigneesService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    @InjectModel(ShipmentAssignee) private readonly assignees: typeof ShipmentAssignee,
    @InjectModel(Membership) private readonly memberships: typeof Membership,
  ) {}

  /** The team by name only: editors pick from it, and may not see the team page. */
  options(actor: Principal, query: AssigneeOptionsQuery): Promise<Paginated<AssigneeView>> {
    return this.db.run({ tenantId: actor.tenantId, userId: actor.userId }, async (tx) => {
      const filters: WhereOptions[] = [this.staff(actor.tenantId)];
      const search = searchWhere(['$user.full_name$'], query.q);
      if (search) filters.push(search);
      const page = await paginate(this.memberships, query, {
        where: { [Op.and]: filters },
        include: [{ model: User, as: 'user', attributes: ['id', 'fullName'], required: true }],
        sortMap: { name: Sequelize.col('user.full_name') },
        fallbackOrder: [[Sequelize.col('user.full_name'), 'ASC']],
        transaction: tx,
      });
      return {
        items: page.items.map((m) => ({ id: m.userId, name: m.user.fullName })),
        meta: page.meta,
      };
    });
  }

  async ofShipments(ids: string[], tx: Transaction): Promise<Map<string, ShipmentAssigneeView[]>> {
    const rows = await this.assignees.findAll({
      where: { shipmentId: ids },
      include: [{ model: User, attributes: ['id', 'fullName', 'avatarKey'] }],
      order: [
        [Sequelize.col('user.full_name'), 'ASC'],
        ['userId', 'ASC'],
      ],
      transaction: tx,
    });
    // The same few people are on many shipments.
    const keys = [...new Set(rows.flatMap((r) => r.user.avatarKey ?? []))];
    const urls = new Map(
      await Promise.all(keys.map(async (k) => [k, await this.storage.steadyUrl(k)] as const)),
    );
    const byShipment = new Map<string, ShipmentAssigneeView[]>();
    for (const r of rows) {
      const list = byShipment.get(r.shipmentId) ?? [];
      const { fullName: name, avatarKey } = r.user;
      list.push({ id: r.userId, name, avatarUrl: avatarKey && urls.get(avatarKey)! });
      byShipment.set(r.shipmentId, list);
    }
    return byShipment;
  }

  async replace(
    actor: Principal,
    row: Shipment,
    userIds: readonly string[],
    tx: Transaction,
  ): Promise<void> {
    await this.change(actor, [row.id], { mode: 'replace', userIds }, tx);
  }

  /** The same change on every shipment, in as many queries as for one. Returns those it changed. */
  async change(
    actor: Principal,
    shipmentIds: string[],
    { mode, userIds }: AssigneeChange,
    tx: Transaction,
  ): Promise<string[]> {
    const { tenantId } = actor;
    const rows = await this.assignees.findAll({
      where: { shipmentId: shipmentIds },
      attributes: ['shipmentId', 'userId'],
      transaction: tx,
    });
    const current = new Map<string, string[]>(shipmentIds.map((id) => [id, []]));
    for (const r of rows) current.get(r.shipmentId)!.push(r.userId);

    const changes = [...current]
      .map(([shipmentId, had]) => ({
        shipmentId,
        added: userIds.filter((id) => !had.includes(id)),
        removed: mode === 'replace' ? had.filter((id) => !userIds.includes(id)) : [],
      }))
      .filter((c) => c.added.length || c.removed.length);
    if (!changes.length) return [];

    const added = changes.flatMap((c) =>
      c.added.map((userId) => ({ tenantId, shipmentId: c.shipmentId, userId })),
    );
    if (added.length) {
      // Someone suspended stays on their shipments but cannot be newly picked.
      const people = [...new Set(added.map((x) => x.userId))];
      const found = await this.memberships.count({
        where: { [Op.and]: [this.staff(tenantId), { userId: people }] },
        transaction: tx,
      });
      if (found !== people.length) throw new ApiError(HttpStatus.NOT_FOUND, 'ASSIGNEE_NOT_FOUND');
      await this.assignees.bulkCreate(added, { transaction: tx, ignoreDuplicates: true });
    }
    const losing = changes.filter((c) => c.removed.length).map((c) => c.shipmentId);
    if (losing.length)
      await this.assignees.destroy({
        where: { shipmentId: losing, userId: { [Op.notIn]: [...userIds] } },
        transaction: tx,
      });

    await this.audit.recordAll(
      changes.map((c) => ({
        action: 'shipment.assignees_changed',
        tenantId,
        actorUserId: actor.userId,
        targetType: 'shipment',
        targetId: c.shipmentId,
        metadata: { added: c.added, removed: c.removed },
      })),
      tx,
    );
    return changes.map((c) => c.shipmentId);
  }

  private staff(tenantId: string): WhereOptions {
    return { tenantId, status: 'active', role: { [Op.ne]: 'customer' } };
  }
}

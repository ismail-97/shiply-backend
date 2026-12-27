import { HttpStatus } from '@nestjs/common';
import {
  Op,
  UniqueConstraintError,
  type Includeable,
  type Model,
  type ModelStatic,
  type Order,
  type Transaction,
  type WhereOptions,
} from 'sequelize';
import { AuditService } from '../../../modules/audit/audit.service.js';
import type { Principal } from '../../../modules/auth/auth.types.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import { ApiError, type ErrorCode } from '../../api-error.js';
import type { ClientMeta } from '../../client-meta.js';
import {
  paginate,
  searchWhere,
  type ListQuery,
  type Paginated,
  type SortMap,
} from '../../pagination/index.js';
import type { ArchivedFilter } from '../schemas/master.schemas.js';

export type ArchivableRow = Model & { id: string; archivedAt: Date | null };

export interface CrudConfig {
  /** Audit prefix and target type, e.g. `category` -> `category.created`. */
  entity: string;
  notFound: ErrorCode;
  searchColumns: readonly string[];
  sortMap: SortMap;
  fallbackOrder?: Order;
  /** Code for a unique-index clash. Defaults to NAME_TAKEN. */
  conflict?: ErrorCode;
}

export type ArchivableListQuery = ListQuery & { archived: ArchivedFilter };

/**
 * List, create, update and archive for a per-company table. Rows are never deleted. Subclasses supply the
 * view shape and may save related rows in `saveRelations` (inside the same transaction).
 */
export abstract class ArchivableCrudService<
  M extends ArchivableRow,
  V,
  C extends object,
  U extends object,
> {
  protected abstract readonly config: CrudConfig;

  constructor(
    protected readonly db: TenantDb,
    protected readonly audit: AuditService,
    protected readonly model: ModelStatic<M>,
  ) {}

  /** Turns rows into API views. Batched so subclasses can load related rows in one query. */
  protected abstract toViews(rows: M[], tx: Transaction): Promise<V[]>;

  /** Hook for related rows (phones, addresses). Runs after the row is written, same transaction. */
  protected saveRelations(
    _row: M,
    _dto: C | U,
    _tx: Transaction,
    _actor: Principal,
  ): Promise<void> {
    return Promise.resolve();
  }

  /** Rows the caller may reach, on top of their company's. Applies to every read and write. */
  protected visibleTo(_actor: Principal): WhereOptions {
    return {};
  }

  /** Extra list conditions for feature-specific query parameters. */
  protected listFilters(_query: ArchivableListQuery, _tx: Transaction): Promise<WhereOptions[]> {
    return Promise.resolve([]);
  }

  /** Runs once, after the new row and its relations are written, same transaction. */
  protected afterCreate(_actor: Principal, _row: M, _tx: Transaction): Promise<void> {
    return Promise.resolve();
  }

  protected searchFilter(q: string | undefined): WhereOptions | undefined {
    return searchWhere(this.config.searchColumns, q);
  }

  /** Joins needed by search or sort. */
  protected listInclude(): Includeable[] {
    return [];
  }

  /** Rules that need the database or the current row. Runs inside the write transaction. */
  protected beforeSave(
    _actor: Principal,
    _row: M | null,
    _dto: C | U,
    _tx: Transaction,
  ): Promise<void> {
    return Promise.resolve();
  }

  /** Columns the server decides (numbering, copies). Merged over the dto when the row is written. */
  protected attributes(
    _actor: Principal,
    _row: M | null,
    _dto: C | U,
    _tx: Transaction,
  ): Promise<Record<string, unknown>> {
    return Promise.resolve({});
  }

  /** Rules for archiving or unarchiving. The row is locked, so dependants cannot appear meanwhile. */
  protected beforeArchive(
    _actor: Principal,
    _row: M,
    _archived: boolean,
    _tx: Transaction,
  ): Promise<void> {
    return Promise.resolve();
  }

  /** Rules that depend on the written state, same transaction. */
  protected afterArchive(
    _actor: Principal,
    _row: M,
    _archived: boolean,
    _tx: Transaction,
  ): Promise<void> {
    return Promise.resolve();
  }

  /** Everything that decides which rows a list holds: company, access, archive, search and filters. */
  protected async listWhere(
    actor: Principal,
    query: ArchivableListQuery,
    tx: Transaction,
  ): Promise<WhereOptions[]> {
    const filters: WhereOptions[] = [{ tenantId: actor.tenantId }, this.visibleTo(actor)];
    if (query.archived === 'active') filters.push({ archivedAt: null });
    if (query.archived === 'archived') filters.push({ archivedAt: { [Op.ne]: null } });
    const search = this.searchFilter(query.q);
    if (search) filters.push(search);
    filters.push(...(await this.listFilters(query, tx)));
    return filters;
  }

  list(actor: Principal, query: ArchivableListQuery): Promise<Paginated<V>> {
    return this.db.run(this.scope(actor), async (tx) => {
      const page = await paginate(this.model, query, {
        where: { [Op.and]: await this.listWhere(actor, query, tx) },
        include: this.listInclude(),
        sortMap: this.config.sortMap,
        fallbackOrder: this.config.fallbackOrder ?? [['name', 'ASC']],
        transaction: tx,
      });
      return { items: await this.toViews(page.items, tx), meta: page.meta };
    });
  }

  get(actor: Principal, id: string): Promise<V> {
    return this.db.run(this.scope(actor), async (tx) => {
      const row = await this.mustFind(actor, id, tx);
      return (await this.toViews([row], tx))[0];
    });
  }

  async create(actor: Principal, dto: C, meta: ClientMeta): Promise<V> {
    const { view, id } = await this.writing(async () =>
      this.db.run(this.scope(actor), async (tx) => {
        await this.beforeSave(actor, null, dto, tx);
        const extra = await this.attributes(actor, null, dto, tx);
        const row = await this.model.create(
          { ...dto, ...extra, tenantId: actor.tenantId } as never,
          { transaction: tx },
        );
        await this.saveRelations(row, dto, tx, actor);
        await this.afterCreate(actor, row, tx);
        return { id: row.id, view: (await this.toViews([row], tx))[0] };
      }),
    );
    await this.record(actor, 'created', id, { fields: Object.keys(dto) }, meta);
    return view;
  }

  async update(actor: Principal, id: string, dto: U, meta: ClientMeta): Promise<V> {
    const view = await this.writing(async () =>
      this.db.run(this.scope(actor), async (tx) => {
        const row = await this.mustFind(actor, id, tx);
        await this.beforeSave(actor, row, dto, tx);
        const extra = await this.attributes(actor, row, dto, tx);
        await row.update({ ...dto, ...extra } as never, { transaction: tx });
        await this.saveRelations(row, dto, tx, actor);
        return (await this.toViews([row], tx))[0];
      }),
    );
    await this.record(actor, 'updated', id, { fields: Object.keys(dto) }, meta);
    return view;
  }

  async setArchived(actor: Principal, id: string, archived: boolean, meta: ClientMeta): Promise<V> {
    const view = await this.writing(async () =>
      this.db.run(this.scope(actor), async (tx) => {
        const row = await this.mustFind(actor, id, tx, true);
        await this.beforeArchive(actor, row, archived, tx);
        await row.update({ archivedAt: archived ? new Date() : null } as never, {
          transaction: tx,
        });
        await this.afterArchive(actor, row, archived, tx);
        return (await this.toViews([row], tx))[0];
      }),
    );
    await this.record(actor, archived ? 'archived' : 'unarchived', id, {}, meta);
    return view;
  }

  protected scope(actor: Principal) {
    return { tenantId: actor.tenantId, userId: actor.userId };
  }

  protected async mustFind(
    actor: Principal,
    id: string,
    tx: Transaction,
    lock = false,
  ): Promise<M> {
    const row = await this.model.findOne({
      where: {
        [Op.and]: [{ id, tenantId: actor.tenantId }, this.visibleTo(actor)],
      } as unknown as WhereOptions<M>,
      transaction: tx,
      ...(lock && { lock: tx.LOCK.UPDATE }),
    });
    if (!row) throw new ApiError(HttpStatus.NOT_FOUND, this.config.notFound);
    return row;
  }

  /** A clash with another active row becomes a clean 409 instead of a 500. */
  private async writing<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (err instanceof UniqueConstraintError)
        throw new ApiError(HttpStatus.CONFLICT, this.config.conflict ?? 'NAME_TAKEN');
      throw err;
    }
  }

  private record(
    actor: Principal,
    verb: string,
    id: string,
    metadata: Record<string, unknown>,
    meta: ClientMeta,
  ) {
    return this.audit.record({
      action: `${this.config.entity}.${verb}`,
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      targetType: this.config.entity,
      targetId: id,
      metadata,
      meta,
    });
  }
}

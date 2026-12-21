import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { AuditService } from '../../audit/audit.service.js';
import type { Principal } from '../../auth/auth.types.js';
import { SessionCache } from '../../auth/session-cache.service.js';
import { ApiError } from '../../../common/api-error.js';
import type { ClientMeta } from '../../../common/client-meta.js';
import { Tenant } from '../../../database/models/index.js';
import type { UpdateSettingsDto } from '../schemas/settings.schemas.js';

export interface SettingsView {
  id: string;
  name: string;
  baseCurrency: string;
}

const toView = (t: Tenant): SettingsView => ({
  id: t.id,
  name: t.name,
  baseCurrency: t.baseCurrency,
});

@Injectable()
export class SettingsService {
  constructor(
    private readonly audit: AuditService,
    private readonly sessions: SessionCache,
    @InjectModel(Tenant) private readonly tenants: typeof Tenant,
  ) {}

  async get(actor: Principal): Promise<SettingsView> {
    return toView(await this.load(actor.tenantId));
  }

  async update(actor: Principal, dto: UpdateSettingsDto, meta: ClientMeta): Promise<SettingsView> {
    const tenant = await this.load(actor.tenantId);
    const before = { name: tenant.name, baseCurrency: tenant.baseCurrency };
    await tenant.update({
      ...(dto.name && { name: dto.name }),
      ...(dto.baseCurrency && { baseCurrency: dto.baseCurrency }),
    });
    if (dto.name) await this.sessions.evictTenant(actor.tenantId); // the name is part of the principal
    await this.audit.record({
      action: 'tenant.settings_updated',
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      targetType: 'tenant',
      targetId: actor.tenantId,
      metadata: { before, after: { name: tenant.name, baseCurrency: tenant.baseCurrency } },
      meta,
    });
    return toView(tenant);
  }

  /** `tenants` is a global table, so the lookup is always by the caller's own company id. */
  private async load(tenantId: string): Promise<Tenant> {
    const tenant = await this.tenants.findByPk(tenantId);
    if (!tenant) throw new ApiError(HttpStatus.NOT_FOUND, 'NOT_A_MEMBER');
    return tenant;
  }
}

import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { ForeignKeyConstraintError, Op, type Transaction } from 'sequelize';
import { AuditService } from '../../audit/audit.service.js';
import { ApiError } from '../../../common/api-error.js';
import {
  ArchivableCrudService,
  type CrudConfig,
} from '../../../common/master-data/services/archivable-crud.service.js';
import {
  byDefaultThenCreated,
  replacePhones,
  toPhoneView,
} from '../../../common/master-data/utils/contacts.js';
import { normalizeDefaults } from '../../../common/master-data/utils/defaults.js';
import {
  Customer,
  CustomerAddress,
  CustomerPhone,
  Invitation,
  Membership,
} from '../../../database/models/index.js';
import { TenantDb } from '../../../database/tenant-db.service.js';
import type { CreateCustomerDto, UpdateCustomerDto } from '../schemas/customers.schemas.js';
import type { AddressView, CustomerView, PortalStatus } from '../types/customers.types.js';

const toAddressView = (a: CustomerAddress): AddressView => ({
  id: a.id,
  label: a.label,
  countryCode: a.countryCode,
  city: a.city,
  line: a.line,
  notes: a.notes,
  isDefault: a.isDefault,
});

@Injectable()
export class CustomersService extends ArchivableCrudService<
  Customer,
  CustomerView,
  CreateCustomerDto,
  UpdateCustomerDto
> {
  protected readonly config: CrudConfig = {
    entity: 'customer',
    notFound: 'CUSTOMER_NOT_FOUND',
    searchColumns: ['name', 'notes'],
    sortMap: { name: 'name', created: 'createdAt' },
  };

  constructor(
    db: TenantDb,
    audit: AuditService,
    @InjectModel(Customer) model: typeof Customer,
    @InjectModel(CustomerPhone) private readonly phones: typeof CustomerPhone,
    @InjectModel(CustomerAddress) private readonly addresses: typeof CustomerAddress,
    @InjectModel(Membership) private readonly memberships: typeof Membership,
    @InjectModel(Invitation) private readonly invitations: typeof Invitation,
  ) {
    super(db, audit, model);
  }

  protected async saveRelations(
    row: Customer,
    dto: CreateCustomerDto | UpdateCustomerDto,
    tx: Transaction,
  ): Promise<void> {
    try {
      if (dto.phones)
        await replacePhones(this.phones, 'customerId', row.id, row.tenantId, dto.phones, tx);
      if (dto.addresses) {
        const rows = normalizeDefaults(dto.addresses);
        await this.addresses.destroy({
          where: { customerId: row.id, tenantId: row.tenantId },
          transaction: tx,
        });
        if (rows.length)
          await this.addresses.bulkCreate(
            rows.map((a) => ({ ...a, customerId: row.id, tenantId: row.tenantId })) as never[],
            { transaction: tx },
          );
      }
    } catch (err) {
      if (err instanceof ForeignKeyConstraintError)
        throw new ApiError(HttpStatus.BAD_REQUEST, 'UNKNOWN_COUNTRY');
      throw err;
    }
  }

  protected async toViews(rows: Customer[], tx: Transaction): Promise<CustomerView[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const [phones, addresses, members, invites] = await Promise.all([
      this.phones.findAll({ where: { customerId: { [Op.in]: ids } }, transaction: tx }),
      this.addresses.findAll({ where: { customerId: { [Op.in]: ids } }, transaction: tx }),
      this.memberships.findAll({
        where: { customerId: { [Op.in]: ids } },
        attributes: ['customerId'],
        transaction: tx,
      }),
      this.invitations.findAll({
        where: {
          customerId: { [Op.in]: ids },
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { [Op.gt]: new Date() },
        },
        attributes: ['customerId'],
        transaction: tx,
      }),
    ]);
    const active = new Set(members.map((m) => m.customerId));
    const invited = new Set(invites.map((i) => i.customerId));
    const portalOf = (id: string): PortalStatus =>
      active.has(id) ? 'active' : invited.has(id) ? 'invited' : 'none';

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      notes: r.notes,
      phones: phones
        .filter((p) => p.customerId === r.id)
        .sort(byDefaultThenCreated)
        .map(toPhoneView),
      addresses: addresses
        .filter((a) => a.customerId === r.id)
        .sort(byDefaultThenCreated)
        .map(toAddressView),
      portal: portalOf(r.id),
      archivedAt: r.archivedAt,
    }));
  }
}

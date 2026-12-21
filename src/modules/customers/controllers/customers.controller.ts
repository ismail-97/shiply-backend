import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { Request } from 'express';
import type { Principal } from '../../auth/auth.types.js';
import { clientMeta } from '../../../common/client-meta.js';
import { idParamSchema } from '../../../common/master-data/schemas/master.schemas.js';
import { AccessPolicy } from '../../../common/permissions/policies/access.policy.js';
import { InvitationsService } from '../../team/services/invitations.service.js';
import {
  createCustomerSchema,
  listCustomersQuerySchema,
  portalInviteSchema,
  updateCustomerSchema,
  type CreateCustomerDto,
  type ListCustomersQuery,
  type PortalInviteDto,
  type UpdateCustomerDto,
} from '../schemas/customers.schemas.js';
import { CustomersService } from '../services/customers.service.js';

@Controller('customers')
export class CustomersController {
  constructor(
    private readonly service: CustomersService,
    private readonly invitations: InvitationsService,
  ) {}

  @Can(AccessPolicy, 'readMasterData')
  @Get()
  list(
    @CurrentUser() user: Principal,
    @Query({ schema: listCustomersQuerySchema }) query: ListCustomersQuery,
  ) {
    return this.service.list(user, query);
  }

  @Can(AccessPolicy, 'readMasterData')
  @Get(':id')
  get(@CurrentUser() user: Principal, @Param('id', { schema: idParamSchema }) id: string) {
    return this.service.get(user, id);
  }

  @Can(AccessPolicy, 'manageMasterData')
  @Post()
  create(
    @CurrentUser() user: Principal,
    @Body({ schema: createCustomerSchema }) dto: CreateCustomerDto,
    @Req() req: Request,
  ) {
    return this.service.create(user, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'manageMasterData')
  @Patch(':id')
  update(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: updateCustomerSchema }) dto: UpdateCustomerDto,
    @Req() req: Request,
  ) {
    return this.service.update(user, id, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'manageMasterData')
  @Post(':id/archive')
  @HttpCode(200)
  archive(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Req() req: Request,
  ) {
    return this.service.setArchived(user, id, true, clientMeta(req));
  }

  @Can(AccessPolicy, 'manageMasterData')
  @Post(':id/unarchive')
  @HttpCode(200)
  unarchive(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Req() req: Request,
  ) {
    return this.service.setArchived(user, id, false, clientMeta(req));
  }

  /** Gives this customer a portal login: the invitation is tied to the customer record. */
  @Can(AccessPolicy, 'manageTeam')
  @Post(':id/portal-invite')
  invitePortal(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: portalInviteSchema }) dto: PortalInviteDto,
    @Req() req: Request,
  ) {
    return this.invitations.createForCustomer(user, id, dto.email, clientMeta(req));
  }
}

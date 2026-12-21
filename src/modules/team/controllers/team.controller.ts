import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { Request } from 'express';
import type { Principal } from '../../auth/auth.types.js';
import { clientMeta } from '../../../common/client-meta.js';
import { AccessPolicy } from '../../../common/permissions/policies/access.policy.js';
import {
  createInvitationSchema,
  idParamSchema,
  listInvitationsQuerySchema,
  listMembersQuerySchema,
  updateMemberSchema,
  type CreateInvitationDto,
  type ListInvitationsQuery,
  type ListMembersQuery,
  type UpdateMemberDto,
} from '../schemas/team.schemas.js';
import { InvitationsService } from '../services/invitations.service.js';
import { MembersService } from '../services/members.service.js';

@Can(AccessPolicy, 'manageTeam')
@Controller('team')
export class TeamController {
  constructor(
    private readonly members: MembersService,
    private readonly invitations: InvitationsService,
  ) {}

  @Get('members')
  listMembers(
    @CurrentUser() user: Principal,
    @Query({ schema: listMembersQuerySchema }) query: ListMembersQuery,
  ) {
    return this.members.list(user, query);
  }

  @Patch('members/:id')
  updateMember(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: updateMemberSchema }) dto: UpdateMemberDto,
    @Req() req: Request,
  ) {
    return this.members.update(user, id, dto, clientMeta(req));
  }

  @Delete('members/:id')
  @HttpCode(204)
  async removeMember(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Req() req: Request,
  ) {
    await this.members.remove(user, id, clientMeta(req));
  }

  @Get('invitations')
  listInvitations(
    @CurrentUser() user: Principal,
    @Query({ schema: listInvitationsQuerySchema }) query: ListInvitationsQuery,
  ) {
    return this.invitations.list(user, query);
  }

  @Post('invitations')
  createInvitation(
    @CurrentUser() user: Principal,
    @Body({ schema: createInvitationSchema }) dto: CreateInvitationDto,
    @Req() req: Request,
  ) {
    return this.invitations.create(user, dto, clientMeta(req));
  }

  @Post('invitations/:id/resend')
  @HttpCode(200)
  resendInvitation(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Req() req: Request,
  ) {
    return this.invitations.resend(user, id, clientMeta(req));
  }

  @Delete('invitations/:id')
  @HttpCode(204)
  async revokeInvitation(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Req() req: Request,
  ) {
    await this.invitations.revoke(user, id, clientMeta(req));
  }
}

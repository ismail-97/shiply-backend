import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { AuthModule } from '../auth/auth.module.js';
import { Customer, Invitation, Membership, User } from '../../database/models/index.js';
import { InvitationsController } from './controllers/invitations.controller.js';
import { TeamController } from './controllers/team.controller.js';
import { InvitationsService } from './services/invitations.service.js';
import { MembersService } from './services/members.service.js';

@Module({
  imports: [SequelizeModule.forFeature([Membership, Invitation, User, Customer]), AuthModule],
  controllers: [TeamController, InvitationsController],
  providers: [MembersService, InvitationsService],
  exports: [InvitationsService],
})
export class TeamModule {}

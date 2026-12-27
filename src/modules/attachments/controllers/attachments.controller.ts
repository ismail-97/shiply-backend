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
import { fileUrlQuerySchema, type FileUrlQuery } from '../../storage/schemas/file-url.schemas.js';
import { idParamSchema } from '../../../common/master-data/schemas/master.schemas.js';
import { AccessPolicy } from '../../../common/permissions/policies/access.policy.js';
import {
  createAttachmentSchema,
  finishRotationSchema,
  legPicturesQuerySchema,
  listAttachmentsQuerySchema,
  startRotationSchema,
  updateAttachmentSchema,
  type CreateAttachmentDto,
  type FinishRotationDto,
  type LegPicturesQuery,
  type ListAttachmentsQuery,
  type StartRotationDto,
  type UpdateAttachmentDto,
} from '../schemas/attachments.schemas.js';
import { AttachmentsService } from '../services/attachments.service.js';

/** `operate` lets staff in; the service narrows further by what the file is attached to. */
@Controller('attachments')
export class AttachmentsController {
  constructor(private readonly service: AttachmentsService) {}

  @Can(AccessPolicy, 'operate')
  @Get()
  list(
    @CurrentUser() user: Principal,
    @Query({ schema: listAttachmentsQuerySchema }) query: ListAttachmentsQuery,
  ) {
    return this.service.list(user, query);
  }

  @Can(AccessPolicy, 'operate')
  @Get('leg-pictures')
  legPictures(
    @CurrentUser() user: Principal,
    @Query({ schema: legPicturesQuerySchema }) query: LegPicturesQuery,
  ) {
    return this.service.legPictures(user, query);
  }

  @Can(AccessPolicy, 'operate')
  @Post()
  create(
    @CurrentUser() user: Principal,
    @Body({ schema: createAttachmentSchema }) dto: CreateAttachmentDto,
  ) {
    return this.service.create(user, dto);
  }

  @Can(AccessPolicy, 'operate')
  @Post(':id/complete')
  @HttpCode(200)
  complete(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Req() req: Request,
  ) {
    return this.service.complete(user, id, clientMeta(req));
  }

  @Can(AccessPolicy, 'operate')
  @Get(':id/url')
  url(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Query({ schema: fileUrlQuerySchema }) query: FileUrlQuery,
  ) {
    return this.service.url(user, id, query.inline);
  }

  @Can(AccessPolicy, 'operate')
  @Patch(':id')
  update(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: updateAttachmentSchema }) dto: UpdateAttachmentDto,
    @Req() req: Request,
  ) {
    return this.service.update(user, id, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'operate')
  @Post(':id/rotation')
  startRotation(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: startRotationSchema }) dto: StartRotationDto,
  ) {
    return this.service.startRotation(user, id, dto);
  }

  @Can(AccessPolicy, 'operate')
  @Post(':id/rotation/complete')
  @HttpCode(200)
  finishRotation(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: finishRotationSchema }) dto: FinishRotationDto,
    @Req() req: Request,
  ) {
    return this.service.finishRotation(user, id, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'operate')
  @Delete(':id')
  @HttpCode(204)
  remove(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Req() req: Request,
  ) {
    return this.service.remove(user, id, clientMeta(req));
  }
}

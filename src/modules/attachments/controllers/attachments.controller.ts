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
  finishReplacementSchema,
  listAttachmentsQuerySchema,
  moveAttachmentsSchema,
  startReplacementSchema,
  updateAttachmentSchema,
  type CreateAttachmentDto,
  type FinishReplacementDto,
  type ListAttachmentsQuery,
  type MoveAttachmentsDto,
  type StartReplacementDto,
  type UpdateAttachmentDto,
} from '../schemas/attachments.schemas.js';
import {
  listShipmentsQuerySchema,
  type ListShipmentsQuery,
} from '../../shipments/schemas/shipments.schemas.js';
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
  @Get('shipment-pictures')
  shipmentPictures(
    @CurrentUser() user: Principal,
    @Query({ schema: listShipmentsQuerySchema }) query: ListShipmentsQuery,
  ) {
    return this.service.shipmentPictures(user, query);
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
  @Post('move')
  @HttpCode(204)
  move(
    @CurrentUser() user: Principal,
    @Body({ schema: moveAttachmentsSchema }) dto: MoveAttachmentsDto,
    @Req() req: Request,
  ) {
    return this.service.move(user, dto, clientMeta(req));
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
  @Post(':id/replacement')
  startReplacement(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: startReplacementSchema }) dto: StartReplacementDto,
  ) {
    return this.service.startReplacement(user, id, dto);
  }

  @Can(AccessPolicy, 'operate')
  @Post(':id/replacement/complete')
  @HttpCode(200)
  finishReplacement(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: finishReplacementSchema }) dto: FinishReplacementDto,
    @Req() req: Request,
  ) {
    return this.service.finishReplacement(user, id, dto, clientMeta(req));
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

import { Controller, Get, Param, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { Principal } from '../../auth/auth.types.js';
import { fileUrlQuerySchema, type FileUrlQuery } from '../../storage/schemas/file-url.schemas.js';
import { idParamSchema } from '../../../common/master-data/schemas/master.schemas.js';
import { AccessPolicy } from '../../../common/permissions/policies/access.policy.js';
import { portalFilesQuerySchema, type PortalFilesQuery } from '../schemas/attachments.schemas.js';
import { AttachmentsService } from '../services/attachments.service.js';

@Controller('portal/shipments/:shipmentId/files')
export class PortalFilesController {
  constructor(private readonly service: AttachmentsService) {}

  @Can(AccessPolicy, 'usePortal')
  @Get()
  list(
    @CurrentUser() user: Principal,
    @Param('shipmentId', { schema: idParamSchema }) shipmentId: string,
    @Query({ schema: portalFilesQuerySchema }) query: PortalFilesQuery,
  ) {
    return this.service.portalList(user, shipmentId, query);
  }

  @Can(AccessPolicy, 'usePortal')
  @Get(':id/url')
  url(
    @CurrentUser() user: Principal,
    @Param('shipmentId', { schema: idParamSchema }) shipmentId: string,
    @Param('id', { schema: idParamSchema }) id: string,
    @Query({ schema: fileUrlQuerySchema }) query: FileUrlQuery,
  ) {
    return this.service.portalUrl(user, shipmentId, id, query.inline);
  }
}

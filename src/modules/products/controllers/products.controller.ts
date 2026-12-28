import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { Request } from 'express';
import type { Principal } from '../../auth/auth.types.js';
import { clientMeta } from '../../../common/client-meta.js';
import { idParamSchema } from '../../../common/master-data/schemas/master.schemas.js';
import { AccessPolicy } from '../../../common/permissions/policies/access.policy.js';
import {
  createProductSchema,
  listProductsQuerySchema,
  updateProductSchema,
  type CreateProductDto,
  type ListProductsQuery,
  type UpdateProductDto,
} from '../schemas/products.schemas.js';
import { ProductsService } from '../services/products.service.js';

@Controller('products')
export class ProductsController {
  constructor(private readonly service: ProductsService) {}

  @Can(AccessPolicy, 'readMasterData')
  @Get()
  list(
    @CurrentUser() user: Principal,
    @Query({ schema: listProductsQuerySchema }) query: ListProductsQuery,
  ) {
    return this.service.list(user, query);
  }

  @Can(AccessPolicy, 'manageMasterData')
  @Post()
  create(
    @CurrentUser() user: Principal,
    @Body({ schema: createProductSchema }) dto: CreateProductDto,
    @Req() req: Request,
  ) {
    return this.service.create(user, dto, clientMeta(req));
  }

  @Can(AccessPolicy, 'manageMasterData')
  @Patch(':id')
  update(
    @CurrentUser() user: Principal,
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: updateProductSchema }) dto: UpdateProductDto,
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
}

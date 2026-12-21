import { Controller, Get, Query } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { AccessPolicy } from '../../../common/permissions/policies/access.policy.js';
import { listCountriesQuerySchema, type ListCountriesQuery } from '../schemas/countries.schemas.js';
import { CountriesService } from '../services/countries.service.js';

@Controller('countries')
export class CountriesController {
  constructor(private readonly service: CountriesService) {}

  @Can(AccessPolicy, 'readMasterData')
  @Get()
  list(@Query({ schema: listCountriesQuerySchema }) query: ListCountriesQuery) {
    return this.service.list(query);
  }
}

import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { paginate, searchWhere, type Paginated } from '../../../common/pagination/index.js';
import { Country } from '../../../database/models/index.js';
import type { ListCountriesQuery } from '../schemas/countries.schemas.js';
import type { CountryView } from '../types/countries.types.js';

@Injectable()
export class CountriesService {
  constructor(@InjectModel(Country) private readonly countries: typeof Country) {}

  /** Global reference data: no tenant, so no tenant transaction. Searchable in all three languages. */
  async list(query: ListCountriesQuery): Promise<Paginated<CountryView>> {
    const page = await paginate(this.countries, query, {
      where: searchWhere(['code', 'name_en', 'name_ar', 'name_tr'], query.q),
      sortMap: { name: 'nameEn', code: 'code' },
      fallbackOrder: [['nameEn', 'ASC']],
      tiebreak: 'code',
    });
    return {
      items: page.items.map((c) => ({
        code: c.code,
        nameEn: c.nameEn,
        nameAr: c.nameAr,
        nameTr: c.nameTr,
        defaultCurrency: c.defaultCurrency,
      })),
      meta: page.meta,
    };
  }
}

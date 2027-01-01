import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import type { Transaction } from 'sequelize';
import { User } from '../../database/models/index.js';

/** The names of the people a page of records mentions, by id. Runs in the caller's tx. */
@Injectable()
export class UserNamesService {
  constructor(@InjectModel(User) private readonly users: typeof User) {}

  async of(ids: (string | null)[], tx: Transaction): Promise<Map<string, string>> {
    const wanted = [...new Set(ids.filter((id) => id !== null))];
    if (!wanted.length) return new Map();
    const rows = await this.users.findAll({
      where: { id: wanted },
      attributes: ['id', 'fullName'],
      transaction: tx,
    });
    return new Map(rows.map((u) => [u.id, u.fullName]));
  }
}

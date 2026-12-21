import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import bcrypt from 'bcrypt';
import type { Env } from '../../config/env.js';
import { randomToken } from '../../common/crypto.util.js';

@Injectable()
export class PasswordService {
  private readonly cost: number;
  private readonly dummyHash: Promise<string>;

  constructor(config: ConfigService<Env, true>) {
    this.cost = config.get('BCRYPT_COST', { infer: true });
    // Compared against when the account doesn't exist, so "unknown email" takes as long as "wrong password".
    this.dummyHash = bcrypt.hash(randomToken(), this.cost);
  }

  hash(password: string): Promise<string> {
    return bcrypt.hash(password, this.cost);
  }

  /** Always performs one bcrypt comparison, whether or not `hash` exists. */
  async verify(password: string, hash: string | null | undefined): Promise<boolean> {
    const matches = await bcrypt.compare(password, hash ?? (await this.dummyHash));
    return hash ? matches : false;
  }
}

import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.js';

const base = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
  FRONTEND_URL: 'http://localhost:3001',
};

describe('validateEnv', () => {
  it('requires NODE_ENV to be set explicitly', () => {
    expect(() => validateEnv(base)).toThrow(/NODE_ENV must be set/);
  });

  it('rejects an unknown NODE_ENV', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
  });

  it('accepts a valid NODE_ENV', () => {
    expect(validateEnv({ ...base, NODE_ENV: 'development' }).NODE_ENV).toBe('development');
  });

  describe('TRUST_PROXY', () => {
    const proxies = (value?: string) =>
      validateEnv({
        ...base,
        NODE_ENV: 'test',
        ...(value === undefined ? {} : { TRUST_PROXY: value }),
      }).TRUST_PROXY;

    it('defaults to no proxy', () => {
      expect(proxies()).toBe(0);
    });

    it('takes the number of proxies in front of the app', () => {
      expect(proxies('2')).toBe(2);
    });

    it('still reads true and false, as older settings used them', () => {
      expect(proxies('true')).toBe(1);
      expect(proxies('false')).toBe(0);
    });

    it('rejects nonsense and absurd counts', () => {
      expect(() => proxies('abc')).toThrow(/TRUST_PROXY/);
      expect(() => proxies('-1')).toThrow(/TRUST_PROXY/);
      expect(() => proxies('9')).toThrow(/TRUST_PROXY/);
    });
  });
});

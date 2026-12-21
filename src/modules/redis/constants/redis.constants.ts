export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

/** Every key we write starts with this, so the instance can be shared with other apps. */
export const KEY_PREFIX = 'shiply:';

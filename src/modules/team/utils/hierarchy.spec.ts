import { describe, expect, it } from 'vitest';
import { canGrant, canManageMember } from './hierarchy.js';

describe('canManageMember', () => {
  it('never lets anyone modify an owner', () => {
    expect(canManageMember('owner', 'owner')).toBe(false);
    expect(canManageMember('admin', 'owner')).toBe(false);
  });
  it('lets an owner manage everyone else', () => {
    expect(canManageMember('owner', 'admin')).toBe(true);
    expect(canManageMember('owner', 'customer')).toBe(true);
  });
  it('lets an admin manage staff but not other admins', () => {
    expect(canManageMember('admin', 'admin')).toBe(false);
    expect(canManageMember('admin', 'editor')).toBe(true);
    expect(canManageMember('admin', 'customer')).toBe(true);
  });
  it('gives other roles no management rights', () => {
    expect(canManageMember('editor', 'customer')).toBe(false);
    expect(canManageMember('customer', 'editor')).toBe(false);
  });
});

describe('canGrant', () => {
  it('lets only an owner create admins', () => {
    expect(canGrant('owner', 'admin')).toBe(true);
    expect(canGrant('admin', 'admin')).toBe(false);
  });
  it('lets an admin grant staff roles', () => {
    expect(canGrant('admin', 'editor')).toBe(true);
  });
  it('lets no one else grant anything', () => {
    expect(canGrant('editor', 'editor')).toBe(false);
  });
});

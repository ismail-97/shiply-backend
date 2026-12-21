import type { InvitationRole, MembershipRole } from '../../../database/models/roles.js';

/** Owners are never modified through the API (no ownership transfer yet), so a company always has one. */
export function canManageMember(actor: MembershipRole, target: MembershipRole): boolean {
  if (target === 'owner') return false;
  if (actor === 'owner') return true;
  return actor === 'admin' && target !== 'admin';
}

/** Only an owner may create admins; an admin may grant editor. */
export function canGrant(actor: MembershipRole, role: InvitationRole): boolean {
  if (actor === 'owner') return true;
  return actor === 'admin' && role !== 'admin';
}

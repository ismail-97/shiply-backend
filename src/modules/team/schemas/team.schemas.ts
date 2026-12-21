import { z } from 'zod';
import { email, newPassword } from '../../auth/auth.schemas.js';
import { listQuerySchema } from '../../../common/pagination/index.js';
import { INVITABLE_ROLES, MEMBERSHIP_ROLES } from '../../../database/models/roles.js';

const token = z.string().min(20).max(200);

export const idParamSchema = z.uuid();

export const listMembersQuerySchema = listQuerySchema([
  'name',
  'email',
  'role',
  'joined',
] as const).extend({
  status: z.enum(['active', 'suspended']).optional(),
  role: z.enum(MEMBERSHIP_ROLES).optional(),
});

export const updateMemberSchema = z
  .object({
    role: z.enum(INVITABLE_ROLES).optional(),
    status: z.enum(['active', 'suspended']).optional(),
  })
  .refine((v) => v.role !== undefined || v.status !== undefined, 'Nothing to change');

export const listInvitationsQuerySchema = listQuerySchema([
  'email',
  'role',
  'created',
] as const).extend({
  status: z.enum(['pending', 'expired', 'accepted', 'revoked']).optional(),
});

export const createInvitationSchema = z.object({ email, role: z.enum(INVITABLE_ROLES) });

export const invitationPreviewQuerySchema = z.object({ token });
export const acceptInvitationSchema = z.object({ token });
export const registerInvitationSchema = z.object({
  token,
  fullName: z.string().trim().min(2).max(100),
  password: newPassword,
  locale: z.enum(['en', 'ar', 'tr']).default('en'),
});

export type ListMembersQuery = z.infer<typeof listMembersQuerySchema>;
export type UpdateMemberDto = z.infer<typeof updateMemberSchema>;
export type ListInvitationsQuery = z.infer<typeof listInvitationsQuerySchema>;
export type CreateInvitationDto = z.infer<typeof createInvitationSchema>;
export type AcceptInvitationDto = z.infer<typeof acceptInvitationSchema>;
export type RegisterInvitationDto = z.infer<typeof registerInvitationSchema>;

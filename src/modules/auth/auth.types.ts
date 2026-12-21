import type { MembershipRole } from '../../database/models/index.js';

/** The authenticated caller, rebuilt from the database on every request (never trusted from the token). */
export interface Principal {
  userId: string;
  email: string;
  fullName: string;
  locale: 'en' | 'ar' | 'tr';
  tenantId: string;
  tenantName: string;
  role: MembershipRole;
  /** Set for the customer role only: the customer record whose data this login may see. */
  customerId: string | null;
  /** Refresh-token family of this session; used to end it on logout. */
  sessionId: string;
}

declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: Principal;
    refreshTokens: false;
  }
}

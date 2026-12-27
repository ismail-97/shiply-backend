import type { MembershipRole } from '../../../database/models/roles.js';

/** What a role may do. Add an ability here and in `access.policy.ts` together. */
export const ABILITY_ROLES = {
  /** Costs, profit, price lists, invoices and payment management. */
  viewMoney: ['owner', 'admin'],
  /** The price and payment status shown on a shipment (a customer only ever gets their own). */
  viewShipmentPrice: ['owner', 'admin', 'editor', 'customer'],
  /** Bring in a chat or files from another app, and fix what it says happened. */
  importData: ['owner'],
  manageTeam: ['owner', 'admin'],
  manageSettings: ['owner', 'admin'],
  /** Create and edit customers, travelers, categories, airlines and baggage types. */
  manageMasterData: ['owner', 'admin'],
  /** Read master data (needed to fill in shipments and tickets). */
  readMasterData: ['owner', 'admin', 'editor'],
  /** Read and write shipments and flights. */
  operate: ['owner', 'admin', 'editor'],
  /** Open every shipment. Without it, only the ones the person is assigned to. */
  viewAllShipments: ['owner', 'admin'],
  /** The customer portal: own shipments and the flights that carry them. */
  usePortal: ['customer'],
} as const satisfies Record<string, readonly MembershipRole[]>;

export type Ability = keyof typeof ABILITY_ROLES;

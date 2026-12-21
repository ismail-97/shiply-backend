import type { PhoneView } from '../../../common/master-data/utils/contacts.js';

export interface AddressView {
  id: string;
  label: string | null;
  countryCode: string;
  city: string | null;
  line: string;
  notes: string | null;
  isDefault: boolean;
}

/** `none`: no portal login; `invited`: an open invitation; `active`: a login exists. */
export type PortalStatus = 'none' | 'invited' | 'active';

export interface CustomerView {
  id: string;
  name: string;
  notes: string | null;
  phones: PhoneView[];
  addresses: AddressView[];
  portal: PortalStatus;
  archivedAt: Date | null;
}

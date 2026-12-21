import type { PhoneView } from '../../../common/master-data/utils/contacts.js';

export interface TravelerView {
  id: string;
  name: string;
  idNote: string | null;
  notes: string | null;
  phones: PhoneView[];
  archivedAt: Date | null;
}

import { HttpStatus, Injectable } from '@nestjs/common';
import { ApiError } from '../../../common/api-error.js';
import { findAmounts } from '../parsing/amounts.js';
import { parseAttachments, parseChat } from '../parsing/chat.js';
import { parseItinerary } from '../parsing/itinerary.js';
import { pdfText } from '../parsing/pdf-text.js';
import { findShipmentInfo } from '../parsing/shipment.js';
import { parseVcard } from '../parsing/vcard.js';
import { readZip, type ZipEntry } from '../parsing/zip.js';
import type {
  ImportDraft,
  ImportFile,
  ImportedAttachment,
  Itinerary,
} from '../types/imports.types.js';

/** Same kinds and size as an attachment. */
const MAX_FILE = 10 * 1024 * 1024;
const TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
};
export const MAX_MESSAGES = 2000;

const invalid = (code: 'IMPORT_INVALID' | 'IMPORT_NO_CHAT' | 'IMPORT_TOO_LONG') =>
  new ApiError(HttpStatus.BAD_REQUEST, code);

/** Reads a WhatsApp export into a draft. Nothing is saved: the person decides what to create. */
@Injectable()
export class WhatsappImportService {
  async read(zip: Buffer, uploadName: string): Promise<ImportDraft> {
    const entries = await readZip(zip, MAX_FILE).catch(() => {
      throw invalid('IMPORT_INVALID');
    });
    const chat = entries.find((e) => e.name.toLowerCase().endsWith('.txt'));
    if (!chat?.data) throw invalid('IMPORT_NO_CHAT');
    const text = chat.data.toString('utf8');
    const messages = parseChat(text);
    const sent = new Map(parseAttachments(text).map((a) => [a.name, a]));
    if (messages.length > MAX_MESSAGES) throw invalid('IMPORT_TOO_LONG');

    const files: ImportFile[] = [];
    const skipped: string[] = [];
    const contacts: ImportDraft['contacts'] = [];
    let itinerary: Itinerary | null = null;
    for (const entry of entries.filter((e) => e !== chat)) {
      const extension = entry.name.split('.').at(-1)!.toLowerCase();
      if (extension === 'vcf' && entry.data) {
        contacts.push(...parseVcard(entry.data.toString('utf8')));
      } else if (TYPES[extension] && entry.data?.length) {
        files.push(this.file(entry, TYPES[extension], sent.get(entry.name.split('/').at(-1)!)));
        if (extension === 'pdf') itinerary ??= parseItinerary(await pdfText(entry.data));
      } else {
        skipped.push(entry.name);
      }
    }

    const title = uploadName.replace(/\.zip$/i, '').replace(/^WhatsApp Chat (with|-) /i, '');
    return {
      title,
      messages,
      files,
      skipped,
      contacts,
      itinerary,
      ...findAmounts(messages),
      shipment: findShipmentInfo(messages),
    };
  }

  private file(
    { name, size, data }: ZipEntry,
    contentType: string,
    sent?: ImportedAttachment,
  ): ImportFile {
    return {
      name: name.slice(-200),
      contentType,
      size,
      author: sent?.author ?? null,
      sentAt: sent?.sentAt ?? null,
      data: data!.toString('base64'),
    };
  }
}

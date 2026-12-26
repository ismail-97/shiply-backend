import type { ImportedAttachment, ImportedMessage } from '../types/imports.types.js';

// Android: "12/8/26, 23:52 - name: text". iOS: "[08/12/2026, 11:52:03 PM] name: text".
const HEAD =
  /^\[?(\d{1,2})[/.](\d{1,2})[/.](\d{2,4}),? (\d{1,2}):(\d{2})(?::\d{2})?(?:\s?([AaPp])\.?[Mm]\.?)?(?:\]| -) (.*)$/;
const ATTACHMENT = /^(?:<attached: .+>|.+ \((?:file attached|الملف مرفق|dosya ekli)\))$/;
const ATTACHED_NAME = /^(?:<attached: (.+)>|(.+) \((?:file attached|الملف مرفق|dosya ekli)\))$/;
const OMITTED = /^<(?:Media omitted|تم استبعاد الوسائط|Medya dahil edilmedi)>$/;
// What WhatsApp writes in place of a message that was deleted, by either side.
const DELETED =
  /^<?(?:You deleted this message|This message was deleted|لقد حذفت هذه الرسالة|تم حذف هذه الرسالة|Bu mesajı sildiniz|Bu mesaj silindi)\.?>?$/i;
const EDITED = /\s*<(?:This message was edited|تم تعديل هذه الرسالة|Bu mesaj düzenlendi)>$/;
// Direction marks and narrow spaces that WhatsApp adds around names and times.
const INVISIBLE = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

interface Raw {
  date: [number, number, number];
  time: [number, number];
  rest: string;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** The export writes dates in the phone's own order, so the whole file decides which it is. */
function dayFirst(entries: Raw[]): boolean {
  if (entries.some((e) => e.date[0] > 12)) return true;
  return !entries.some((e) => e.date[1] > 12);
}

interface Entries {
  entries: Raw[];
  dmy: boolean;
}

function readEntries(text: string): Entries {
  const entries: Raw[] = [];
  const lines = text
    .replace(INVISIBLE, '')
    .replace(/\u202f/g, ' ')
    .split(/\r?\n/);
  for (const line of lines) {
    const head = HEAD.exec(line);
    if (!head) {
      const last = entries.at(-1);
      if (last) last.rest += `\n${line}`;
      continue;
    }
    const [, a, b, y, h, min, half, rest] = head;
    let hour = Number(h);
    if (half) hour = (hour % 12) + (half.toLowerCase() === 'p' ? 12 : 0);
    const year = Number(y) < 100 ? 2000 + Number(y) : Number(y);
    entries.push({ date: [Number(a), Number(b), year], time: [hour, Number(min)], rest });
  }

  return { entries, dmy: dayFirst(entries) };
}

const stamp = (e: Raw, dmy: boolean): string => {
  const [a, b, year] = e.date;
  const [day, month] = dmy ? [a, b] : [b, a];
  return `${year}-${pad(month)}-${pad(day)}T${pad(e.time[0])}:${pad(e.time[1])}`;
};

/** Who sent each attached file, and when. Entries without a name ("media omitted") are lost. */
export function parseAttachments(text: string): ImportedAttachment[] {
  const { entries, dmy } = readEntries(text);
  return entries.flatMap((e) => {
    const colon = e.rest.indexOf(': ');
    if (colon < 1 || e.rest.slice(0, colon).includes('\n')) return [];
    return e.rest
      .slice(colon + 2)
      .split('\n')
      .flatMap((line) => {
        const found = ATTACHED_NAME.exec(line.trim());
        const name = found?.[1] ?? found?.[2];
        return name ? [{ name, author: e.rest.slice(0, colon), sentAt: stamp(e, dmy) }] : [];
      });
  });
}

export function parseChat(text: string): ImportedMessage[] {
  const { entries, dmy } = readEntries(text);
  return entries.flatMap((e) => {
    // A line without "name: " is WhatsApp's own notice (someone joined, encryption...).
    const colon = e.rest.indexOf(': ');
    if (colon < 1 || e.rest.slice(0, colon).includes('\n')) return [];
    const body = e.rest
      .slice(colon + 2)
      .split('\n')
      .filter(
        (l) => !ATTACHMENT.test(l.trim()) && !OMITTED.test(l.trim()) && !DELETED.test(l.trim()),
      )
      .join('\n')
      .replace(EDITED, '')
      .trim();
    if (!body) return [];
    return [{ author: e.rest.slice(0, colon), sentAt: stamp(e, dmy), body: body.slice(0, 4000) }];
  });
}

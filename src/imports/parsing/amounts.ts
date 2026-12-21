import type { Amount, ImportedMessage } from '../types/imports.types.js';

const CURRENCY_WORDS: [RegExp, string][] = [
  [/^(?:جنيه|جنية|ج\.م|EGP|LE)$/i, 'EGP'],
  [/^(?:دولار|USD|\$)$/i, 'USD'],
  [/^(?:ليرة|TL|TRY)$/i, 'TRY'],
  [/^(?:يورو|EUR|€)$/i, 'EUR'],
  [/^(?:ريال|SAR)$/i, 'SAR'],
];
const WORD = 'جنيه|جنية|ج\\.م|EGP|LE|دولار|USD|\\$|ليرة|TL|TRY|يورو|EUR|€|ريال|SAR';
export const AMOUNT = new RegExp(`(\\d[\\d,]*(?:\\.\\d{1,2})?)\\s*(${WORD})(?![\\p{L}])`, 'iu');
const EXPENSES = /المصاريف|مصاريف|expenses|masraf/i;
// Money coming in and profit are not costs.
const NOT_COSTS = /الوارد|المكسب|الربح|الحساب|income|profit|gelir|kazanç/i;
const TOTAL = /(?:المجموع|الإجمالي|الاجمالي|total|toplam)\D{0,10}(\d[\d,]*(?:\.\d{1,2})?)/i;
const TICKET = /تيكيت|تكت|تذكرة|التذكرة|ticket|bilet/i;

export const digits = (s: string) =>
  s.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/٬/g, ',');
export const number = (s: string) => Number(s.replace(/,/g, ''));

export const currencyOf = (word: string) =>
  CURRENCY_WORDS.find(([pattern]) => pattern.test(word))![1];

export function findAmounts(messages: ImportedMessage[]): {
  amounts: Amount[];
  statedTotal: number | null;
} {
  const amounts: Amount[] = [];
  let statedTotal: number | null = null;
  for (const message of messages) {
    const body = digits(message.body);
    const listed = EXPENSES.test(body);
    if (!listed && NOT_COSTS.test(body)) continue;
    if (listed) {
      const total = TOTAL.exec(body);
      if (total) statedTotal = number(total[1]);
    }
    for (const raw of body.split('\n')) {
      const line = raw.trim();
      const found = AMOUNT.exec(line);
      if (!found || TOTAL.test(line)) continue;
      const currency = currencyOf(found[2]);
      const label = line.replace(found[0], '').replace(/\*/g, '').replace(/\s+/g, ' ').trim();
      amounts.push({
        amount: number(found[1]),
        currency,
        label: label.slice(0, 120),
        line,
        author: message.author,
        sentAt: message.sentAt,
        listed,
        ticketPrice: TICKET.test(line),
        repeats: false,
      });
    }
  }
  const listed = amounts.filter((a) => a.listed);
  for (const a of amounts.filter((x) => !x.listed)) {
    a.repeats = listed.some((l) => l.amount === a.amount && l.currency === a.currency);
  }
  return { amounts, statedTotal };
}

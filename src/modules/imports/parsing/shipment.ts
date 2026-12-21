import type { ImportedMessage, ShipmentInfo } from '../types/imports.types.js';
import { AMOUNT, currencyOf, digits, number } from './amounts.js';

const PIECES = /(\d{1,5})\s*(?:قطعة|قطعه|قطع|pieces?|pcs|parça|adet)/i;
const WEIGHT_LINE = /الوزن|وزن|weight|ağırlık/i;
const WEIGHT = /(\d[\d,]*(?:\.\d+)?)\s*(جرام|غرام|جم|grams?|gr|g|كيلو|كجم|kgs?)(?![\p{L}])/iu;
const KILOS = /^(?:كيلو|كجم|kg)/i;
// The account the chat states. "Add to the account 450" does not start this way.
const STATED = /^\s*(?:الحساب|المجموع|الإجمالي|الاجمالي|total|toplam)\s*:?\s*(\d[\d,]*(?:\.\d+)?)/i;

const kilos = (value: number, unit: string) => (KILOS.test(unit) ? value : value / 1000);

/** What a goods chat says about pieces, weight and money. The person decides what each means. */
export function findShipmentInfo(messages: ImportedMessage[]): ShipmentInfo {
  const info: ShipmentInfo = { pieces: null, weightKg: null, statedTotal: null, charges: [] };
  for (const message of messages) {
    for (const raw of digits(message.body).split('\n')) {
      const line = raw.trim();
      const pieces = PIECES.exec(line);
      if (pieces) info.pieces = Number(pieces[1]);
      const weight = WEIGHT.exec(line);
      // Later messages correct earlier ones, so the last stated weight wins.
      if (weight && WEIGHT_LINE.test(line)) info.weightKg = kilos(number(weight[1]), weight[2]);
      const money = AMOUNT.exec(line);
      if (!money) continue;
      const stated = STATED.exec(line);
      if (stated) {
        info.statedTotal = { amount: number(stated[1]), currency: currencyOf(money[2]) };
        continue;
      }
      const times = line.includes('*') ? line.replace(money[0], '') : '';
      const perPiece = PIECES.exec(times);
      const perWeight = perPiece ? null : WEIGHT.exec(times);
      info.charges.push({
        amount: number(money[1]),
        currency: currencyOf(money[2]),
        line,
        author: message.author,
        sentAt: message.sentAt,
        pieces: perPiece ? Number(perPiece[1]) : null,
        weightKg: perWeight ? kilos(number(perWeight[1]), perWeight[2]) : null,
      });
    }
  }
  return info;
}

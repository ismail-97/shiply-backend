import { z } from 'zod';

/** What one piece costs, in minor units. Small enough that a full line stays an exact number. */
export const pieceAmount = z.number().int().min(0).max(10_000_000_000);

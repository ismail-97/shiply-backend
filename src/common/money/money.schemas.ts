import { z } from 'zod';

/** Pieces or kg of goods. That pieces are whole is checked against the product. */
export const goodsQuantity = z.number().min(0.001).max(100_000).multipleOf(0.001);

/** What one piece or kg costs, in minor units. Small enough that a full line stays an exact number. */
export const pieceAmount = z.number().int().min(0).max(10_000_000_000);

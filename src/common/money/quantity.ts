/** Quantities have three decimals; adding them as they are would leave crumbs. */
export const exact = (quantity: number) => Math.round(quantity * 1000) / 1000;

import { assertQuantity, goodsAmount, goodsCostColumns, goodsWeight } from './goods-amount.js';

describe('goods amounts', () => {
  it('prices whole pieces and parts of a kg', () => {
    expect(goodsAmount(2_000, 10)).toBe(20_000);
    expect(goodsAmount(22_000, '0.500')).toBe(11_000);
    expect(goodsAmount(333, 0.5)).toBe(167);
  });

  it('stays exact for the largest line', () => {
    expect(goodsAmount(10_000_000_000, 100_000)).toBe(1_000_000_000_000_000);
  });

  it('refuses half a piece', () => {
    expect(() => assertQuantity('unit', 0.5)).toThrow();
    expect(() => assertQuantity('kg', 0.5)).not.toThrow();
  });

  it('weighs kg by their quantity', () => {
    expect(goodsWeight('kg', 2.5, 9)).toBe(2.5);
    expect(goodsWeight('kg', 0.001, null)).toBeNull();
    expect(goodsWeight('unit', 3, 1.2)).toBe(1.2);
    expect(goodsWeight('unit', 3, undefined)).toBeNull();
  });

  it('keeps the cost of the whole quantity in the company currency', () => {
    const rate = { from: 'TRY', to: 'EGP', rate: 1.2 };
    expect(goodsCostColumns({ amount: 1_000, currency: 'TRY', rate }, 0.5, 'EGP')).toEqual({
      costAmount: 1_000,
      costCurrency: 'TRY',
      costRate: rate,
      costBaseAmount: 600,
      costBaseCurrency: 'EGP',
    });
    expect(() => goodsCostColumns({ amount: 1, currency: 'TRY' }, 1, 'EGP')).toThrow();
  });
});

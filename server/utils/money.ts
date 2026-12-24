/**
 * Prices are stored and shown in rupees, but all arithmetic is done in whole paise. Decimals such
 * as 19.99 have no exact binary form (19.99 * 100 is 1998.9999999999998), whole numbers do.
 */

/**
 * Reads the decimal digits instead of multiplying, so the result is exact. An amount that is not
 * a whole number of paise is refused, because rounding it would charge a price nobody set.
 */
export const toPaise = (rupees: unknown): number => {
  const text = typeof rupees === 'number' ? String(rupees) : rupees;
  const match = typeof text === 'string' ? /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(text) : null;
  if (!match) throw new RangeError('Not an amount in rupees with at most two decimals');
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
};

export const toRupees = (paise: number): number => paise / 100;

export const sumPaise = (amounts: number[]): number => amounts.reduce((total, amount) => total + amount, 0);

/** A percentage of an amount, rounded to the nearest whole paise. */
export const shareOfPaise = (paise: number, percent: number): number => Math.round((paise * percent) / 100);

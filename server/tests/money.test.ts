import { describe, expect, it } from 'vitest';
import { shareOfPaise, toPaise, toRupees } from '../utils/money';
import { createCourseSchema } from '../validations/courseSchema';

describe('toPaise', () => {
  it.each([
    [19.99, 1999], // 19.99 * 100 is 1998.9999999999998
    [1.15, 115], // 1.15 * 100 is 114.99999999999999
    [0.1, 10], [0, 0], [499, 49900], [4999.5, 499950], ['19.99', 1999], ['5', 500], ['0.05', 5],
  ])('%s rupees is exactly %i paise', (rupees, paise) => expect(toPaise(rupees)).toBe(paise));

  it('is exact for every amount up to 3,000 rupees, both ways', () => {
    for (let paise = 0; paise <= 300_000; paise++) {
      if (toPaise(toRupees(paise)) !== paise) throw new Error(`wrong for ${paise} paise`);
    }
  });

  // Rounding would charge a price nobody set, so an amount that is not whole paise is refused.
  it.each([1.005, 499.999, '1.005', -1, '-5', NaN, Infinity, 1e21, 1e-7, '', ' ', '1e3', '0x10', '1,000', null, undefined, true, [5], {}])(
    'refuses %s', (value) => expect(() => toPaise(value)).toThrow(),
  );
});

it.each([[50000, 10000], [1999, 400], [1998, 400], [1997, 399], [1, 0], [0, 0]])(
  '20%% of %i paise is %i whole paise', (paise, share) => expect(shareOfPaise(paise, 20)).toBe(share),
);

describe('course fee', () => {
  const parse = (courseFee: unknown) => createCourseSchema.safeParse({
    body: {
      title: 'Learning Node', subtitle: 'A practical course', category: 'c', language: 'English', level: 'Beginner',
      duration: 10, description: 'A long enough description', requirements: 'None', learningPoints: 'Node',
      targetAudience: 'Everyone', courseFee,
    },
  });

  it.each([[19.99, 19.99], ['19.99', 19.99], ['500', 500], [0, 0], [999999.99, 999999.99]])(
    'accepts %s, as a number or as the text a form sends', (fee, stored) => expect(parse(fee).data?.body.courseFee).toBe(stored),
  );
  it.each([-1, '-1', 19.999, '', 'abc', null, true, 0.49, 1000000])('refuses %s', (fee) => expect(parse(fee).success).toBe(false));
});

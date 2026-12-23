import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validateEnv } from '../config/env';
import { logger } from '../utils/logger';
import { testEnv } from './helpers/testEnv';

describe('validateEnv', () => {
  beforeEach(() => {
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
  });

  afterEach(() => {
    Object.assign(process.env, testEnv);
  });

  it('accepts a complete configuration', () => {
    expect(validateEnv().STRIPE_WEBHOOK_SECRET).toBe(testEnv.STRIPE_WEBHOOK_SECRET);
  });

  it('stops startup when STRIPE_WEBHOOK_SECRET is missing', () => {
    delete process.env.STRIPE_WEBHOOK_SECRET;
    expect(() => validateEnv()).toThrow('exit 1');
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('STRIPE_WEBHOOK_SECRET'));
  });

  it.each(['', 'whsec_', 'sk_test_pasted_the_wrong_value'])('stops startup when it is %j', (value) => {
    process.env.STRIPE_WEBHOOK_SECRET = value;
    expect(() => validateEnv()).toThrow('exit 1');
  });

  it('never logs the rejected value', () => {
    process.env.STRIPE_WEBHOOK_SECRET = 'sk_test_pasted_the_wrong_value';
    expect(() => validateEnv()).toThrow('exit 1');
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain('pasted_the_wrong_value');
  });
});

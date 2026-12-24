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

  it.each([
    'mongodb://127.0.0.1:27017/tutorg', 'mongodb://a:27017,b:27017,c:27017/tutorg?replicaSet=rs0', 'mongodb+srv://cluster.example.test/tutorg',
  ])('accepts the database address %s', (uri) => {
    process.env.MONGO_URI = uri;
    expect(validateEnv().MONGO_URI).toBe(uri);
  });

  it.each(['', 'mongodb://', 'https://example.test'])('refuses the database address %j', (uri) => {
    process.env.MONGO_URI = uri;
    expect(() => validateEnv()).toThrow('exit 1');
  });

  it.each([['JWT_SECRET', 'short'], ['TRUST_PROXY_HOPS', 'true'], ['ZEGO_SERVER_SECRET', 'not-32-characters']])(
    'stops startup when %s is %j', (name, value) => {
      process.env[name] = value;
      expect(() => validateEnv()).toThrow('exit 1');
      delete process.env[name];
    });

  it('starts without the optional video call settings', () => {
    Object.assign(process.env, { ZEGO_APP_ID: '', ZEGO_SERVER_SECRET: '' });
    expect(validateEnv().TRUST_PROXY_HOPS).toBe(0);
    delete process.env.ZEGO_APP_ID;
    delete process.env.ZEGO_SERVER_SECRET;
  });

  it('never logs the rejected value', () => {
    process.env.STRIPE_WEBHOOK_SECRET = 'sk_test_pasted_the_wrong_value';
    expect(() => validateEnv()).toThrow('exit 1');
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain('pasted_the_wrong_value');
  });
});

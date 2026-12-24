import request from 'supertest';
import Stripe from 'stripe';
import { describe, expect, it, vi } from 'vitest';
import app from '../app';
import { as, mockAccounts } from './helpers/accounts';
import { testEnv } from './helpers/testEnv';

const URL = '/api/instructor/create-checkout-session';

describe('POST /api/instructor/create-checkout-session', () => {
  it('still requires a login', async () => {
    expect((await request(app).post(URL).send({ amount: 500 })).status).toBe(401);
  });

  it('refuses withdrawals without contacting Stripe', async () => {
    mockAccounts();
    const sessions = Object.getPrototypeOf(new Stripe(testEnv.STRIPE_SECRET_KEY).checkout.sessions);
    const createSession = vi.spyOn(sessions, 'create').mockResolvedValue({ id: 'cs_test' } as any);

    const res = await request(app).post(URL).set(as.tutor()).send({ amount: 500 });

    expect(res.status).toBe(503);
    expect(createSession).not.toHaveBeenCalled();
  });
});

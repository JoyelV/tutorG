import jwt from 'jsonwebtoken';
import request from 'supertest';
import Stripe from 'stripe';
import { describe, expect, it, vi } from 'vitest';
import app from '../app';
import Instructor from '../models/Instructor';
import { TUTOR_ID } from './helpers/stripeEvents';
import { testEnv } from './helpers/testEnv';

const URL = '/api/instructor/create-checkout-session';

describe('POST /api/instructor/create-checkout-session', () => {
  it('still requires a login', async () => {
    expect((await request(app).post(URL).send({ amount: 500 })).status).toBe(401);
  });

  it('refuses withdrawals without contacting Stripe', async () => {
    vi.spyOn(Instructor, 'findById').mockResolvedValue({
      _id: TUTOR_ID, username: 'tutor', email: 'tutor@example.test', isBlocked: false,
    } as any);
    const sessions = Object.getPrototypeOf(new Stripe(testEnv.STRIPE_SECRET_KEY).checkout.sessions);
    const createSession = vi.spyOn(sessions, 'create').mockResolvedValue({ id: 'cs_test' } as any);
    const token = jwt.sign({ id: TUTOR_ID, role: 'instructor' }, testEnv.JWT_SECRET);

    const res = await request(app).post(URL).set('Authorization', `Bearer ${token}`).send({ amount: 500 });

    expect(res.status).toBe(503);
    expect(createSession).not.toHaveBeenCalled();
  });
});

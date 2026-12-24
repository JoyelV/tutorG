import request from 'supertest';
import app from '../../../app';
import { sign } from '../../helpers/stripeEvents';

/** Delivers a payload as Stripe does: signed, over HTTP. */
export const deliver = (payload: string) =>
  request(app).post('/stripe-webhook')
    .set('Content-Type', 'application/json').set('Stripe-Signature', sign(payload)).send(payload);

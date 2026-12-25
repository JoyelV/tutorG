import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import app from '../../app';
import { connect, disconnect, newCourse, newId, newTutor } from './helpers/database';

// Error-information-leakage hardening: a non-AppError (here a Mongoose CastError from an invalid
// id) must be answered with a generic message and no internal detail, while deliberate AppError
// responses keep their real status and message.

beforeAll(async () => { await connect(); });
afterAll(disconnect);

const originalEnv = process.env.NODE_ENV;
afterEach(() => { process.env.NODE_ENV = originalEnv; });

// An invalid ObjectId makes Mongoose throw a CastError inside the instructor lookup.
const triggerInternalError = () => request(app).get('/api/user/instructors/not-a-valid-object-id');

describe('internal errors never leak implementation detail', () => {
  it('returns a generic 500 with no Mongoose/Cast/field detail', async () => {
    process.env.NODE_ENV = 'test';
    const res = await triggerInternalError();
    expect(res.status).toBe(500);
    expect(res.body.message).toBe('Internal Server Error');
    expect(res.body.stack).toBeNull();
    for (const leak of ['Cast', 'ObjectId', 'Mongo', 'not-a-valid-object-id', 'instructor']) {
      expect(res.text).not.toContain(leak);
    }
  });

  it('includes a stack only in development, and the message stays generic', async () => {
    process.env.NODE_ENV = 'development';
    const res = await triggerInternalError();
    expect(res.status).toBe(500);
    expect(res.body.message).toBe('Internal Server Error');
    expect(typeof res.body.stack).toBe('string');
    expect(res.body.stack.length).toBeGreaterThan(0);
  });
});

describe('deliberate errors keep their real status and message', () => {
  it('a 404 AppError is not turned into a generic 500', async () => {
    const res = await request(app).get(`/api/user/courses/${newId()}`);
    expect(res.status).toBe(404);
    expect(res.body.message).toBe('Course not found');
  });

  it('a published course still succeeds (no accidental error)', async () => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    const res = await request(app).get(`/api/user/courses/${course}`);
    expect(res.status).toBe(200);
  });
});

import { createDecipheriv } from 'crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../app';
import Instructor from '../../models/Instructor';
import User from '../../models/User';
import { logger } from '../../utils/logger';
import { asTutor, connect, disconnect, insertOrder, newCourse, newId, newStudent, newTutor } from './helpers/database';

vi.mock('../../middlewares/rateLimiter', () => {
  const pass = (_req: any, _res: any, next: any) => next();
  return { generalRateLimiter: pass, limitByIp: () => pass, clientIp: () => '127.0.0.1' };
});

const SECRET = '0123456789abcdef0123456789abcdef';
let student: Awaited<ReturnType<typeof newStudent>>;
let tutor: string;

const buy = async (studentId: string, tutorId: string, status = 'completed') =>
  insertOrder({ studentId, tutorId, courseId: await newCourse(tutorId), status, amount: 500 });
const roomOf = (a: string, b: string) => [a, b].sort().join('-');
const token = (roomId: string, headers: Record<string, string> = {}, extra = '') =>
  request(app).get(`/api/user/video-call/token?roomId=${roomId}${extra}`).set(headers);

/** Reads a Token04 the way Zego's web SDK writes one. */
const open = (value: string) => {
  expect(value.slice(0, 2)).toBe('04');
  const bytes = Buffer.from(value.slice(2), 'base64');
  const ivEnd = 10 + bytes.readUInt16BE(8);
  const length = bytes.readUInt16BE(ivEnd);
  const cipherText = bytes.subarray(ivEnd + 2);
  expect(cipherText).toHaveLength(length);
  const decipher = createDecipheriv('aes-256-cbc', SECRET, bytes.subarray(10, ivEnd));
  const content = JSON.parse(Buffer.concat([decipher.update(cipherText), decipher.final()]).toString());
  expect(Number(bytes.readBigInt64BE(0))).toBe(content.expire);
  return { ...content, payload: JSON.parse(content.payload) };
};

beforeAll(async () => {
  await connect();
  vi.stubEnv('ZEGO_APP_ID', '12345');
  vi.stubEnv('ZEGO_SERVER_SECRET', SECRET);
});
afterAll(async () => { vi.unstubAllEnvs(); await disconnect(); });
beforeEach(async () => {
  [student, tutor] = [await newStudent(), await newTutor()];
  await buy(student._id, tutor);
});

it('gives both people a token for themselves and this room only', async () => {
  const room = roomOf(student._id, tutor);
  for (const [id, auth] of [[student._id, student.auth], [tutor, asTutor(tutor)]] as const) {
    const res = await token(room, auth, `&userId=${newId()}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ appId: 12345, userId: id });
    const content = open(res.body.data.token);
    expect(content).toMatchObject({ app_id: 12345, user_id: id, payload: { room_id: room } });
    expect(content.expire - content.ctime).toBe(3600);
  }
});

describe('refuses', () => {
  it('visitors', async () => {
    expect((await token(roomOf(student._id, tutor))).status).toBe(401);
    expect((await token(roomOf(student._id, tutor), { Authorization: 'Bearer forged' })).status).toBe(401);
  });

  it('someone outside the room, even after buying from the same instructor', async () => {
    const outsider = await newStudent();
    await buy(outsider._id, tutor);
    expect((await token(roomOf(student._id, tutor), outsider.auth)).status).toBe(403);
    expect((await token(roomOf(student._id, tutor), asTutor(await newTutor()))).status).toBe(403);
  });

  it('a room name that contains the caller but is not a real pair', async () => {
    const [a, b] = [student._id, tutor].sort();
    for (const room of [`${b}-${a}`, `${a}-${b}-${newId()}`, a, b, student._id, `${student._id}-${student._id}`, `${student._id}-`, `${student._id}-lobby`]) {
      expect((await token(room, student.auth)).status).toBe(403);
    }
    expect((await token('', student.auth)).status).toBe(400);
    expect((await token(roomOf(a, b), student.auth, '&roomId=x')).status).toBe(400);
  });

  it.each(['pending', 'failed', 'expired', 'refunded', 'duplicate'])('a student whose only order is %s', async (status) => {
    const other = await newStudent();
    await buy(other._id, tutor, status);
    expect((await token(roomOf(other._id, tutor), other.auth)).status).toBe(403);
    expect((await token(roomOf(other._id, tutor), asTutor(tutor))).status).toBe(403);
  });

  it('two students, and accounts that do not exist', async () => {
    const other = await newStudent();
    expect((await token(roomOf(student._id, other._id), student.auth)).status).toBe(403);
    expect((await token(roomOf(student._id, newId()), student.auth)).status).toBe(403);
  });

  it('either side once one of them is blocked', async () => {
    const room = roomOf(student._id, tutor);
    await User.updateOne({ _id: student._id }, { isBlocked: true });
    expect((await token(room, student.auth)).status).toBe(403);
    expect((await token(room, asTutor(tutor))).status).toBe(403);
    await User.updateOne({ _id: student._id }, { isBlocked: false });
    await Instructor.updateOne({ _id: tutor }, { isBlocked: true });
    expect((await token(room, student.auth)).status).toBe(403);
  });
});

it('never sends or logs the secret, also when it is misconfigured', async () => {
  const room = roomOf(student._id, tutor);
  const responses = [await token(room, student.auth)];
  vi.stubEnv('ZEGO_SERVER_SECRET', 'too-short-secret');
  responses.push(await token(room, student.auth));
  vi.stubEnv('ZEGO_SERVER_SECRET', '');
  responses.push(await token(room, student.auth));
  vi.stubEnv('ZEGO_SERVER_SECRET', SECRET);
  expect(responses.map(({ status }) => status)).toEqual([200, 500, 503]);
  const seen = responses.map(({ text }) => text).join() + JSON.stringify(Object.values(logger).flatMap((level: any) => level.mock?.calls ?? []));
  expect(seen).not.toContain(SECRET);
  expect(seen).not.toContain('too-short-secret');
});

import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import app from '../../app';
import Certificate from '../../models/Certificate';
import Lesson from '../../models/Lesson';
import Orders from '../../models/Orders';
import { connect, disconnect, insertOrder, newCourse, newId, newStudent, newTutor } from './helpers/database';

vi.mock('../../middlewares/rateLimiter', () => {
  const pass = (_req: any, _res: any, next: any) => next();
  return { generalRateLimiter: pass, limitByIp: () => pass, clientIp: () => '127.0.0.1' };
});

beforeAll(async () => { await connect(); });
afterAll(disconnect);

/** A student who has bought a course with `lessonCount` lessons. Returns ids and the auth header. */
const setup = async (lessonCount = 2) => {
  const tutor = await newTutor();
  const course = await newCourse(tutor, 500);
  const lessons: string[] = [];
  for (let i = 0; i < lessonCount; i++) {
    const lesson = await Lesson.create({ courseId: course, lessonTitle: `L${i}`, lessonDescription: 'd', lessonVideo: `https://v.test/${course}/${i}` });
    lessons.push(String(lesson._id));
  }
  const student = await newStudent();
  await insertOrder({ studentId: student._id, courseId: course, tutorId: tutor, amount: 500, status: 'completed', holdsCourse: true, sessionId: `cs_${course}`, paymentIntentId: `pi_${course}` });
  return { tutor, course, lessons, student };
};

const complete = (student: { auth: any }, course: string, completedLesson: string) =>
  request(app).put(`/api/user/progress/${course}`).set(student.auth).send({ completedLesson });
const getCert = (student: { auth: any }, course: string) =>
  request(app).get(`/api/user/courses-complete/${course}`).set(student.auth);
const verify = (certificateId: string) => request(app).get(`/api/user/certificates/verify/${certificateId}`);
const finishAll = async (student: { auth: any }, course: string, lessons: string[]) => {
  for (const lesson of lessons) await complete(student, course, lesson);
};

describe('earning a certificate', () => {
  it('issues one only after every real lesson is completed, with no private data', async () => {
    const { course, lessons, student } = await setup(2);

    expect((await getCert(student, course)).status).toBe(403); // nothing completed yet
    await complete(student, course, lessons[0]);
    expect((await getCert(student, course)).status).toBe(403); // still incomplete

    await complete(student, course, lessons[1]);
    const res = await getCert(student, course);
    expect(res.status).toBe(200);
    expect(res.body.data.certificateId).toMatch(/^[0-9a-f]{32}$/); // unpredictable id
    expect(res.body.data.studentName).toBe(`student-${student._id}`);
    expect(JSON.stringify(res.body)).not.toContain('@example.test'); // no email leaked
  });

  it('is issued once; a second request returns the same certificate', async () => {
    const { course, lessons, student } = await setup(1);
    await finishAll(student, course, lessons);
    const first = await getCert(student, course);
    const second = await getCert(student, course);
    expect(first.body.data.certificateId).toBe(second.body.data.certificateId);
    expect(await Certificate.countDocuments({ courseId: course, studentId: student._id })).toBe(1);
  });
});

describe('forged completion is rejected', () => {
  it('a fabricated lesson id does not count and cannot complete the course', async () => {
    const { course, student } = await setup(1);
    const res = await complete(student, course, String(new mongoose.Types.ObjectId())); // valid ObjectId, not a lesson
    expect(res.status).toBe(400);
    expect((await getCert(student, course)).status).toBe(403);
  });

  it('a non-ObjectId lesson id is rejected', async () => {
    const { course, student } = await setup(1);
    expect((await complete(student, course, 'not-an-id')).status).toBe(400);
  });

  it("a lesson from another course does not count", async () => {
    const { course, student } = await setup(1);
    const otherTutor = await newTutor();
    const otherCourse = await newCourse(otherTutor, 500);
    const foreign = await Lesson.create({ courseId: otherCourse, lessonTitle: 'X', lessonDescription: 'd', lessonVideo: 'v' });
    expect((await complete(student, course, String(foreign._id))).status).toBe(400);
    expect((await getCert(student, course)).status).toBe(403);
  });

  it('a duplicated completion of one lesson does not inflate progress', async () => {
    const { course, lessons, student } = await setup(2);
    await complete(student, course, lessons[0]);
    const again = await complete(student, course, lessons[0]);
    expect(again.body.data.progressPercentage).toBe(50); // still 1 of 2, not 100
    expect((await getCert(student, course)).status).toBe(403);
  });
});

describe('access control on issuance', () => {
  it('refuses a certificate to someone who never bought the course', async () => {
    const { course } = await setup(1);
    const outsider = await newStudent();
    expect((await getCert(outsider, course)).status).toBe(404); // not purchased
  });

  it("one student's completion never completes the course for another", async () => {
    const { course, lessons, student } = await setup(1);
    await finishAll(student, course, lessons);
    const other = await newStudent();
    await insertOrder({ studentId: other._id, courseId: course, tutorId: await newTutor(), amount: 500, status: 'completed', holdsCourse: true, paymentIntentId: `pi_other_${course}` });
    // The second student bought it but completed nothing of their own.
    expect((await getCert(other, course)).status).toBe(403);
  });

  it('concurrent duplicate completion requests still issue exactly one certificate', async () => {
    const { course, lessons, student } = await setup(1);
    const results = await Promise.all(Array.from({ length: 10 }, () => complete(student, course, lessons[0])));
    expect(results.every((r) => r.status === 200 || r.status === 201)).toBe(true);
    const certs = await Promise.all(Array.from({ length: 5 }, () => getCert(student, course)));
    const ids = new Set(certs.map((r) => r.body.data.certificateId));
    expect(ids.size).toBe(1);
    expect(await Certificate.countDocuments({ courseId: course, studentId: student._id })).toBe(1);
  });
});

describe('public verification', () => {
  it('confirms a real certificate without exposing an email', async () => {
    const { course, lessons, student } = await setup(1);
    await finishAll(student, course, lessons);
    const { certificateId } = (await getCert(student, course)).body.data;

    const res = await verify(certificateId);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ valid: true, status: 'valid', courseName: expect.any(String), studentName: `student-${student._id}` });
    expect(JSON.stringify(res.body)).not.toContain('@example.test');
    expect(res.body.data.studentId).toBeUndefined();
  });

  it('reports an unknown certificate as not found', async () => {
    const res = await verify(newId());
    expect(res.status).toBe(404);
    expect(res.body.data.valid).toBe(false);
  });

  it('shows a certificate as revoked once the purchase is charged back, and blocks the download', async () => {
    const { course, lessons, student } = await setup(1);
    await finishAll(student, course, lessons);
    const { certificateId } = (await getCert(student, course)).body.data;

    // The buyer wins a chargeback: the order keeps its completed status but a lost dispute revokes
    // access (NOT_DISPUTED), exactly as the dispute pipeline records it.
    await Orders.updateOne({ studentId: student._id, courseId: course }, {
      $set: { holdsCourse: false },
      $push: { disputes: { disputeId: 'dp_test', amountPaise: 50000, status: 'lost', date: new Date() } },
    });

    const res = await verify(certificateId);
    expect(res.status).toBe(404);
    expect(res.body.data).toMatchObject({ valid: false, status: 'revoked' });
    expect((await getCert(student, course)).status).toBe(404); // download/issue now refused
  });
});

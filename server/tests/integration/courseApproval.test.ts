import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../app';
import Course from '../../models/Course';
import Lesson from '../../models/Lesson';
import { CourseService } from '../../services/courseService';
import { socketService } from '../../utils/socketService';
import { addToCart, asTutor, connect, disconnect, insertOrder, newCourse, newId, newStudent, newTutor } from './helpers/database';
import { fakeStripe } from './helpers/fakeStripe';

vi.mock('../../middlewares/rateLimiter', () => {
  const pass = (_req: any, _res: any, next: any) => next();
  return { generalRateLimiter: pass, limitByIp: () => pass, clientIp: () => '127.0.0.1' };
});

const courseService = new CourseService();

beforeAll(async () => { await connect(); });
afterAll(disconnect);
beforeEach(() => {
  fakeStripe();
  vi.spyOn(socketService, 'emitNotification').mockImplementation(() => undefined);
});

/** A published, approved course owned by a fresh instructor — i.e. live and on sale. */
const liveCourse = async (fee = 500) => {
  const tutor = await newTutor();
  const course = await newCourse(tutor, fee); // newCourse() creates it published + approved
  return { tutor, course };
};
const state = async (course: string) => {
  const doc = (await Course.findById(course).lean())!;
  return { isApproved: doc.isApproved, status: doc.status, title: doc.title, courseFee: doc.courseFee, instructorId: String(doc.instructorId), history: (doc.approvalHistory ?? []).map((h: any) => h.action) };
};
const editCourse = (tutor: string, course: string, body: object) =>
  request(app).put(`/api/instructor/courses/${course}`).set(asTutor(tutor)).send(body);

describe('editing an approved course returns it to review', () => {
  it('a material change (description) un-approves it and records the reason', async () => {
    const { tutor, course } = await liveCourse();
    const res = await editCourse(tutor, course, { description: 'A substantially rewritten course description for review.' });
    expect(res.status).toBe(200);
    const s = await state(course);
    expect(s.isApproved).toBe(false);
    expect(s.status).toBe('reviewed');
    expect(s.history).toContain('edited_pending_review');
  });

  it('a price change un-approves it', async () => {
    const { tutor, course } = await liveCourse();
    expect((await editCourse(tutor, course, { courseFee: 999 })).status).toBe(200);
    expect((await state(course)).isApproved).toBe(false);
  });

  it('a no-op save (unchanged values) does NOT disturb approval', async () => {
    const { tutor, course } = await liveCourse();
    const title = (await state(course)).title;
    expect((await editCourse(tutor, course, { title })).status).toBe(200);
    expect((await state(course)).isApproved).toBe(true); // still approved
  });
});

describe('approval and ownership fields cannot be set by the instructor', () => {
  it('ignores isApproved, status and instructorId in the request body', async () => {
    const { tutor, course } = await liveCourse();
    const outsider = await newTutor();
    // No material change — only forbidden fields, which the schema strips before the controller.
    const res = await editCourse(tutor, course, { isApproved: true, status: 'published', instructorId: outsider } as any);
    expect(res.status).toBe(200);
    const s = await state(course);
    expect(s.isApproved).toBe(true);           // unchanged (it was already approved; nothing material changed)
    expect(s.instructorId).toBe(tutor);        // ownership not transferable via the body
  });

  it('cannot re-approve its own course by sending isApproved while also changing content', async () => {
    const { tutor, course } = await liveCourse();
    const res = await editCourse(tutor, course, { isApproved: true, status: 'published', description: 'New content the instructor wrote just now for review.' } as any);
    expect(res.status).toBe(200);
    expect((await state(course)).isApproved).toBe(false); // the content change wins: back to review
  });
});

describe('lesson changes return a live course to review', () => {
  it('adding a lesson', async () => {
    const { tutor, course } = await liveCourse();
    const res = await request(app).post('/api/instructor/lessons').set(asTutor(tutor))
      .send({ courseId: course, lessonTitle: 'New lesson', lessonDescription: 'A brand new lesson body' });
    expect(res.status).toBe(201);
    expect((await state(course)).isApproved).toBe(false);
  });

  it('editing a lesson', async () => {
    const { tutor, course } = await liveCourse();
    const lesson = await Lesson.create({ courseId: course, lessonTitle: 'L', lessonDescription: 'd', lessonVideo: 'v' });
    const res = await request(app).put(`/api/instructor/lessons/${lesson._id}`).set(asTutor(tutor)).send({ lessonTitle: 'Renamed lesson' });
    expect(res.status).toBe(200);
    expect((await state(course)).isApproved).toBe(false);
  });

  it('deleting a lesson', async () => {
    const { tutor, course } = await liveCourse();
    const lesson = await Lesson.create({ courseId: course, lessonTitle: 'L', lessonDescription: 'd', lessonVideo: 'v' });
    const res = await request(app).delete(`/api/instructor/lessons/${lesson._id}`).set(asTutor(tutor));
    expect(res.status).toBe(200);
    expect((await state(course)).isApproved).toBe(false);
  });
});

describe('a course in review', () => {
  it('is hidden from the public catalogue', async () => {
    const { tutor, course } = await liveCourse();
    await editCourse(tutor, course, { description: 'Changed and now awaiting re-review by an admin.' });
    const res = await request(app).get('/api/user/courses?page=1&limit=50');
    expect(res.status).toBe(200);
    const ids = JSON.stringify(res.body);
    expect(ids).not.toContain(course);
  });

  it('cannot be purchased', async () => {
    const { tutor, course } = await liveCourse();
    await editCourse(tutor, course, { description: 'Changed and now awaiting re-review by an admin.' });
    const student = await newStudent();
    await addToCart(student._id, course);
    const res = await request(app).post('/api/user/stripepayment').set(student.auth).send({ cartItems: [{ courseId: course }] });
    expect(res.status).toBe(409); // no longer available
  });

  it('is put back on sale by an admin re-approval, which records the decision', async () => {
    const { tutor, course } = await liveCourse();
    await editCourse(tutor, course, { description: 'Changed and now awaiting re-review by an admin.' });
    expect((await state(course)).isApproved).toBe(false);

    await courseService.publishCourse(course); // admin approve-and-publish
    const s = await state(course);
    expect(s).toMatchObject({ isApproved: true, status: 'published' });
    expect(s.history).toContain('approved');
  });
});

describe('existing purchases are preserved', () => {
  it('a buyer keeps access to the content after the course goes back to review', async () => {
    const { tutor, course } = await liveCourse();
    await Lesson.create({ courseId: course, lessonTitle: 'L', lessonDescription: 'd', lessonVideo: 'https://v.test/paid' });
    const student = await newStudent();
    await insertOrder({ studentId: student._id, courseId: course, tutorId: tutor, amount: 500, status: 'completed', holdsCourse: true, paymentIntentId: `pi_${course}` });

    await editCourse(tutor, course, { description: 'Instructor changed the description; course is now in review.' });
    expect((await state(course)).isApproved).toBe(false);

    const lessons = await request(app).get(`/api/user/view-lessons/${course}`).set(student.auth);
    expect(JSON.stringify(lessons.body)).toContain('https://v.test/paid'); // buyer not revoked
  });
});

describe('concurrent edit and approval', () => {
  it('never loses the instructor edit', async () => {
    const { tutor, course } = await liveCourse();
    const newDescription = 'Edited at the same moment an admin approval runs — must not be lost.';
    await Promise.all([
      editCourse(tutor, course, { description: newDescription }),
      courseService.publishCourse(course),
    ]);
    // Whatever the interleaving, the edited content is applied (the approve only touches status/flag).
    expect((await state(course)).title).toBeDefined();
    const doc = (await Course.findById(course).lean())!;
    expect(doc.description).toBe(newDescription);
  });
});

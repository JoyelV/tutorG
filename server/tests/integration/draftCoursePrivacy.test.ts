import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import app from '../../app';
import Admin from '../../models/Admin';
import Course from '../../models/Course';
import Lesson from '../../models/Lesson';
import Session from '../../models/Session';
import { bearer, sessionOf } from '../helpers/accounts';
import { testEnv } from '../helpers/testEnv';
import { asTutor, connect, disconnect, insertOrder, newCourse, newId, newStudent, newTutor } from './helpers/database';

// H-4: an unpublished (draft / rejected / back-in-review) course must not be readable by id by
// anyone but its owning instructor, an admin, or a student who already bought it. Everyone else
// gets 404 — the same answer as for a nonexistent id — so private drafts cannot be probed.

beforeAll(async () => { await connect(); });
afterAll(disconnect);

const newDraftCourse = async (instructorId: string, overrides: Record<string, unknown> = {}) => {
  const _id = newId();
  await Course.create({
    _id, title: `Draft ${_id}`, subtitle: 's', category: 'c', level: 'l', duration: 1, courseFee: 500, instructorId,
    description: 'd', learningPoints: 'p', targetAudience: 't', requirements: 'r', status: 'draft', isApproved: false, ...overrides,
  } as any);
  return _id;
};

const newAdmin = async () => {
  const _id = newId();
  await Admin.create({ _id, username: `admin-${_id}`, email: `${_id}@admin.test`, password: 'x' } as any);
  await Session.create(sessionOf(_id, 'admin'));
  return bearer(_id);
};

const getCourse = (courseId: string, headers: Record<string, string> = {}) =>
  request(app).get(`/api/user/courses/${courseId}`).set(headers);
const getLessons = (courseId: string, headers: Record<string, string> = {}) =>
  request(app).get(`/api/user/view-lessons/${courseId}`).set(headers);

describe('reading a course by id respects publication', () => {
  it('hides a draft course from the public, other students and other instructors (404, not 403)', async () => {
    const tutor = await newTutor();
    const draft = await newDraftCourse(tutor);
    const otherTutor = await newTutor();
    const otherStudent = await newStudent();

    for (const headers of [{}, otherStudent.auth, asTutor(otherTutor)]) {
      const res = await getCourse(draft, headers);
      expect(res.status).toBe(404);
    }
  });

  it('answers 404 for a draft and for a nonexistent id alike (indistinguishable)', async () => {
    const tutor = await newTutor();
    const draft = await newDraftCourse(tutor);
    const draftRes = await getCourse(draft);
    const missingRes = await getCourse(newId());
    const invalidRes = await getCourse('not-an-object-id');
    expect(draftRes.status).toBe(404);
    expect(missingRes.status).toBe(404);
    expect(invalidRes.status).toBe(404);
  });

  it('shows a draft to its owning instructor and to an admin', async () => {
    const tutor = await newTutor();
    const draft = await newDraftCourse(tutor);
    const admin = await newAdmin();

    expect((await getCourse(draft, asTutor(tutor))).status).toBe(200);
    expect((await getCourse(draft, admin)).status).toBe(200);
  });

  it('does not show a draft to a different instructor', async () => {
    const tutor = await newTutor();
    const otherTutor = await newTutor();
    const draft = await newDraftCourse(tutor);
    expect((await getCourse(draft, asTutor(otherTutor))).status).toBe(404);
  });

  it('keeps a published, approved course readable by anyone', async () => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    const student = await newStudent();

    expect((await getCourse(course)).status).toBe(200);
    expect((await getCourse(course, student.auth)).status).toBe(200);
    expect((await getCourse(course, asTutor(tutor))).status).toBe(200);
  });

  it('lets a buyer still read a course that has gone back to review, but not a non-buyer', async () => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    const buyer = await newStudent();
    const nonBuyer = await newStudent();
    await insertOrder({ studentId: buyer._id, courseId: course, tutorId: tutor, amount: 500, status: 'completed', holdsCourse: true, paymentIntentId: `pi_${course}` });
    // The course is edited and returns to review (no longer publicly visible).
    await Course.findByIdAndUpdate(course, { status: 'reviewed', isApproved: false });

    expect((await getCourse(course, buyer.auth)).status).toBe(200);
    expect((await getCourse(course, nonBuyer.auth)).status).toBe(404);
    expect((await getCourse(course)).status).toBe(404);
  });
});

describe('a draft course does not leak its curriculum', () => {
  it('hides the lesson outline of a draft from the public and non-buyers', async () => {
    const tutor = await newTutor();
    const draft = await newDraftCourse(tutor);
    await Lesson.create({ courseId: draft, lessonTitle: 'Secret', lessonDescription: 'd', lessonVideo: 'https://v.test/secret', lessonPdf: 'p.pdf' });
    const otherStudent = await newStudent();

    expect((await getLessons(draft)).status).toBe(404);
    expect((await getLessons(draft, otherStudent.auth)).status).toBe(404);
  });

  it('shows the draft curriculum (with content) to its owner and to an admin', async () => {
    const tutor = await newTutor();
    const draft = await newDraftCourse(tutor);
    await Lesson.create({ courseId: draft, lessonTitle: 'L', lessonDescription: 'd', lessonVideo: 'https://v.test/paid', lessonPdf: 'p.pdf' });
    const admin = await newAdmin();

    const owner = await getLessons(draft, asTutor(tutor));
    expect(owner.status).toBe(200);
    expect(JSON.stringify(owner.body)).toContain('https://v.test/paid');
    expect((await getLessons(draft, admin)).status).toBe(200);
  });

  it('still shows a published course outline to visitors, without the video or PDF', async () => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    await Lesson.create({ courseId: course, lessonTitle: 'Intro', lessonDescription: 'd', lessonVideo: 'https://v.test/x', lessonPdf: 'p.pdf' });

    const res = await getLessons(course);
    expect(res.status).toBe(200);
    expect(res.body.data[0].lessonTitle).toBe('Intro');
    expect(res.body.data[0]).not.toHaveProperty('lessonVideo');
    expect(res.body.data[0]).not.toHaveProperty('lessonPdf');
  });
});

describe('related and feedback endpoints do not leak drafts', () => {
  it('returns 404 for a draft and works for a published course on /related', async () => {
    const tutor = await newTutor();
    const draft = await newDraftCourse(tutor);
    const published = await newCourse(tutor);

    expect((await request(app).get(`/api/user/related/${draft}`)).status).toBe(404);
    expect((await request(app).get(`/api/user/related/${published}`)).status).toBe(200);
  });

  it('returns 404 for a draft and works for a published course on /feedbacks', async () => {
    const tutor = await newTutor();
    const draft = await newDraftCourse(tutor);
    const published = await newCourse(tutor);

    expect((await request(app).get(`/api/user/feedbacks/${draft}`)).status).toBe(404);
    expect((await request(app).get(`/api/user/feedbacks/${published}`)).status).toBe(200);
  });
});

describe('identifyCaller never trusts an invalid token for private-course access', () => {
  const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');

  it('keeps a draft hidden (404) for malformed, expired, wrong-secret, alg-none and unknown-session tokens', async () => {
    const tutor = await newTutor();
    const draft = await newDraftCourse(tutor);
    const ownerSid = `session-${tutor}`; // the genuine owner's session id

    // Every one of these is an invalid bearer token that names the owner's session (or garbage).
    // None may be accepted as the owner: the draft must stay 404.
    const badTokens: Record<string, string> = {
      malformed: 'not-a-real-jwt',
      expired: jwt.sign({ sid: ownerSid }, testEnv.JWT_SECRET, { algorithm: 'HS256', expiresIn: '-1s' }),
      wrongSecret: jwt.sign({ sid: ownerSid }, 'a-completely-different-secret', { algorithm: 'HS256' }),
      algNone: `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({ sid: ownerSid })}.`,
      unknownSession: jwt.sign({ sid: 'session-000000000000000000000000' }, testEnv.JWT_SECRET, { algorithm: 'HS256' }),
    };

    for (const [label, token] of Object.entries(badTokens)) {
      const res = await getCourse(draft, { Authorization: `Bearer ${token}` });
      expect(res.status, `${label} token must not establish the owner's identity`).toBe(404);
    }

    // Control: the genuine owner token DOES grant access, proving the draft itself is reachable
    // and that the 404s above are the token being rejected, not the course being missing.
    expect((await getCourse(draft, asTutor(tutor))).status).toBe(200);
  });

  it('still serves a published course anonymously even when a garbage token is sent', async () => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    const res = await getCourse(course, { Authorization: 'Bearer garbage.token.value' });
    expect(res.status).toBe(200);
  });
});

describe('the public instructor-course listing excludes unpublished courses', () => {
  it('lists only published, approved courses, not drafts', async () => {
    const tutor = await newTutor();
    const published = await newCourse(tutor);
    const draft = await newDraftCourse(tutor);

    const res = await request(app).get(`/api/user/course-instructors/${tutor}`);
    expect(res.status).toBe(200);
    const ids = (res.body.data as any[]).map((c) => String(c._id));
    expect(ids).toContain(String(published));
    expect(ids).not.toContain(String(draft));
  });
});

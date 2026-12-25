import { Writable } from 'stream';
import { v2 as cloudinary } from 'cloudinary';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../app';
import Admin from '../../models/Admin';
import Course from '../../models/Course';
import Instructor from '../../models/Instructor';
import RateInstructor from '../../models/RateInstructor';
import Session from '../../models/Session';
import { bearer, sessionOf } from '../helpers/accounts';
import { asTutor, connect, disconnect, insertOrder, newCourse, newId, newStudent, newTutor } from './helpers/database';

// WS4 input-integrity: course rating bounds (M-1), one tutor rating per student even under
// concurrency (M-2), admin-created tutors validated like self-signup (M-14), and search that
// cannot be injected or made to 500 / fetch unbounded (M-13).

beforeAll(async () => { await connect(); });
afterAll(disconnect);

// The hardened upload middleware performs a real Cloudinary upload; stand in for it so the
// admin add-tutor flow (which uploads a profile image) does not hit the network with test creds.
beforeEach(() => {
  vi.spyOn(cloudinary.uploader, 'upload_stream').mockImplementation(((options: any, cb: any) => {
    if (typeof options === 'function') { cb = options; }
    return new Writable({
      write(_chunk, _enc, next) { next(); },
      final(done) { done(); cb(null, { secure_url: 'https://cloud.test/x', url: 'https://cloud.test/x', public_id: 'x', bytes: 1, resource_type: 'image' }); },
    });
  }) as any);
});

const newAdmin = async () => {
  const _id = newId();
  await Admin.create({ _id, username: `admin-${_id}`, email: `${_id}@admin.test`, password: 'x' } as any);
  await Session.create(sessionOf(_id, 'admin'));
  return bearer(_id);
};

// A complete 1x1 PNG, which the hardened upload middleware accepts.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

describe('course ratings are bounded (M-1)', () => {
  const rate = async (course: string, student: { auth: Record<string, string> }, body: unknown) =>
    request(app).patch(`/api/user/rating/${course}`).set(student.auth).send(body as object);

  it('rejects out-of-range, missing and non-numeric ratings', async () => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    const student = await newStudent();
    await insertOrder({ studentId: student._id, courseId: course, tutorId: tutor, amount: 500, status: 'completed', holdsCourse: true, paymentIntentId: `pi_${course}` });

    for (const body of [{ rating: 1000 }, { rating: 0 }, { rating: 6 }, { rating: -1 }, { rating: 'abc' }, { feedback: 'no rating' }]) {
      expect((await rate(course, student, body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it('accepts a valid rating and never stores an average outside 1..5', async () => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    const student = await newStudent();
    await insertOrder({ studentId: student._id, courseId: course, tutorId: tutor, amount: 500, status: 'completed', holdsCourse: true, paymentIntentId: `pi_${course}` });

    expect((await rate(course, student, { rating: 5, feedback: 'great' })).status).toBe(200);
    const stored = await Course.findById(course).lean();
    expect(stored!.averageRating).toBeGreaterThanOrEqual(1);
    expect(stored!.averageRating).toBeLessThanOrEqual(5);
  });
});

describe('a student can rate an instructor only once, even concurrently (M-2)', () => {
  it('eight concurrent ratings produce exactly one', async () => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    const student = await newStudent();
    await insertOrder({ studentId: student._id, courseId: course, tutorId: tutor, amount: 500, status: 'completed', holdsCourse: true, paymentIntentId: `pi_${course}` });

    const attempts = await Promise.all(
      Array.from({ length: 8 }, () =>
        request(app).put(`/api/user/instructorRating/${tutor}`).set(student.auth).send({ rating: 5, comment: 'solid' })),
    );
    // None 500s; the race losers are reported as already-rated, not crashes.
    for (const res of attempts) expect(res.status).toBeLessThan(500);

    expect(await RateInstructor.countDocuments({ userId: student._id, instructorId: tutor })).toBe(1);
    expect((await Instructor.findById(tutor).lean())!.numberOfRatings).toBe(1);
  });
});

describe('admin-created tutors are validated like self-signup (M-14)', () => {
  const addTutor = async (admin: Record<string, string>, fields: Record<string, string>) => {
    const req = request(app).post('/api/admin/add-tutor').set(admin);
    for (const [k, v] of Object.entries(fields)) req.field(k, v);
    return req.attach('image', PNG, { filename: 'me.png', contentType: 'image/png' });
  };
  // The Instructor model requires all social links, so a complete, valid payload includes them.
  const valid = {
    username: 'New Tutor', email: 'new.tutor@example.test', phone: '9876543210', password: 'Passw0rd!123',
    website: 'https://t.example.com', facebook: 'https://facebook.com/t', twitter: 'https://twitter.com/t',
    linkedin: 'https://linkedin.com/in/t', instagram: 'https://instagram.com/t', github: 'https://github.com/t',
  };

  it('rejects an invalid email', async () => {
    const admin = await newAdmin();
    expect((await addTutor(admin, { ...valid, email: 'not-an-email' })).status).toBe(400);
  });

  it('rejects a weak password', async () => {
    const admin = await newAdmin();
    expect((await addTutor(admin, { ...valid, password: 'x' })).status).toBe(400);
  });

  it('rejects a javascript: website', async () => {
    const admin = await newAdmin();
    expect((await addTutor(admin, { ...valid, website: 'javascript:alert(1)' })).status).toBe(400);
  });

  it('accepts a valid tutor', async () => {
    const admin = await newAdmin();
    expect((await addTutor(admin, valid)).status).toBe(201);
  });
});

describe('course search cannot be injected or made to error (M-13)', () => {
  it('handles regex metacharacters, bad filters and extreme pagination with 200', async () => {
    const tutor = await newTutor();
    await newCourse(tutor);

    for (const qs of ['searchTerm=(', 'searchTerm=.*', 'page=-1', 'page=abc', 'limit=1000000', 'filter[a]=1', 'limit=-5']) {
      const res = await request(app).get(`/api/user/courses?${qs}`);
      expect(res.status, qs).toBe(200);
    }
  });

  it('clamps the page size to at most 50', async () => {
    const res = await request(app).get('/api/user/courses?limit=1000000');
    expect(res.status).toBe(200);
    expect(res.body.data.courses.length).toBeLessThanOrEqual(50);
  });

  it('matches the search term literally (a metacharacter finds nothing, not an error)', async () => {
    const res = await request(app).get('/api/user/courses?searchTerm=%5E%28');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data.courses)).toBe(true);
  });
});

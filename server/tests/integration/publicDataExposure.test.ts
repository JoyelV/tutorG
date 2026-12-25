import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import app from '../../app';
import Course from '../../models/Course';
import Instructor from '../../models/Instructor';
import { connect, disconnect, newCourse, newStudent, newTutor } from './helpers/database';

// M-7: public (unauthenticated) endpoints must not expose instructor email addresses or the ids
// of enrolled students. Enrolment is exposed only as a count.

beforeAll(async () => { await connect(); });
afterAll(disconnect);

const enrol = async (courseId: string, studentId: string) => {
  await Course.findByIdAndUpdate(courseId, { $push: { students: studentId } });
};

describe('public course responses never carry enrolled-student ids', () => {
  it('a single course exposes a count, not the student id list', async () => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    const student = await newStudent();
    await enrol(course, student._id);

    const res = await request(app).get(`/api/user/courses/${course}`);
    expect(res.status).toBe(200);
    expect(res.body.data).not.toHaveProperty('students');
    expect(res.body.data.studentsCount).toBe(1);
    // The enrolled student's id must not appear anywhere in the payload.
    expect(res.text).not.toContain(student._id);
  });

  it('the course catalogue omits student ids on every item', async () => {
    const tutor = await newTutor();
    const course = await newCourse(tutor);
    const student = await newStudent();
    await enrol(course, student._id);

    const res = await request(app).get('/api/user/courses?page=1&limit=50');
    expect(res.status).toBe(200);
    for (const c of res.body.data.courses) {
      expect(c).not.toHaveProperty('students');
      expect(c).toHaveProperty('studentsCount');
    }
    expect(res.text).not.toContain(student._id);
  });

  it('recent, related and per-instructor listings omit student ids', async () => {
    const tutor = await newTutor();
    const a = await newCourse(tutor);
    const b = await newCourse(tutor);
    const student = await newStudent();
    await enrol(a, student._id);
    await enrol(b, student._id);

    for (const path of ['/api/user/courses/recent', `/api/user/related/${a}`, `/api/user/course-instructors/${tutor}`]) {
      const res = await request(app).get(path);
      expect(res.status, path).toBe(200);
      for (const c of res.body.data as any[]) {
        expect(c, path).not.toHaveProperty('students');
      }
      expect(res.text, path).not.toContain(student._id);
    }
  });
});

describe('public instructor responses never carry the email address', () => {
  it('omits the email from the compact public instructor data', async () => {
    const tutor = await newTutor();
    const email = (await Instructor.findById(tutor).lean())!.email as string;

    const res = await request(app).get(`/api/user/instructorData/${tutor}`);
    expect(res.status).toBe(200);
    expect(res.body.data).not.toHaveProperty('email');
    expect(res.text).not.toContain(email);
  });

  it('omits the email from the full public instructor profile', async () => {
    const tutor = await newTutor();
    const email = (await Instructor.findById(tutor).lean())!.email as string;

    const res = await request(app).get(`/api/user/instructors/${tutor}`);
    expect(res.status).toBe(200);
    expect(res.body.data).not.toHaveProperty('email');
    expect(res.text).not.toContain(email);
  });
});

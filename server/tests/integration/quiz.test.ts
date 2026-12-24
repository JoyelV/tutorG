import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import app from '../../app';
import Quiz from '../../models/Quiz';
import UserQuizResponse from '../../models/UserQuizResponse';
import Orders from '../../models/Orders';
import { asTutor, connect, disconnect, insertOrder, newCourse, newStudent, newTutor } from './helpers/database';

vi.mock('../../middlewares/rateLimiter', () => {
  const pass = (_req: any, _res: any, next: any) => next();
  return { generalRateLimiter: pass, limitByIp: () => pass, clientIp: () => '127.0.0.1' };
});

beforeAll(async () => { await connect(); });
afterAll(disconnect);

/** An enrolled student and a two-question quiz (answers: Q1='a', Q2='c'). */
const setup = async () => {
  const tutor = await newTutor();
  const course = await newCourse(tutor, 500);
  const quiz = await Quiz.create({
    courseId: course,
    questions: [
      { question: 'Q1', answer: 'a', options: ['a', 'b', 'c', 'd'] },
      { question: 'Q2', answer: 'c', options: ['a', 'b', 'c', 'd'] },
    ],
  });
  const student = await newStudent();
  await insertOrder({ studentId: student._id, courseId: course, tutorId: tutor, amount: 500, status: 'completed', holdsCourse: true, paymentIntentId: `pi_${course}` });
  return { tutor, course, student, quizId: String(quiz._id), q1: String(quiz.questions[0]._id), q2: String(quiz.questions[1]._id) };
};

const submit = (student: { auth: any }, body: object) =>
  request(app).post('/api/user/quizzes/attempt').set(student.auth).send(body);

describe('server-authoritative scoring', () => {
  it('scores correct answers against the stored key', async () => {
    const { student, quizId, q1, q2 } = await setup();
    const res = await submit(student, { quizId, answers: [{ questionId: q1, answer: 'a' }, { questionId: q2, answer: 'c' }] });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ score: 2, totalQuestions: 2, correctAnswers: 2 });
  });

  it('scores a wrong answer as zero for that question', async () => {
    const { student, quizId, q1, q2 } = await setup();
    const res = await submit(student, { quizId, answers: [{ questionId: q1, answer: 'a' }, { questionId: q2, answer: 'b' }] });
    expect(res.body.data.score).toBe(1);
  });

  it('ignores a client-supplied score; the server decides it', async () => {
    const { student, quizId, q1 } = await setup();
    const res = await submit(student, { quizId, score: 999, correctAnswers: 999, answers: [{ questionId: q1, answer: 'a' }] } as any);
    expect(res.status).toBe(200);
    expect(res.body.data.score).toBe(1); // not 999
  });

  it('never returns the answer key', async () => {
    const { student, quizId, q1 } = await setup();
    const res = await submit(student, { quizId, answers: [{ questionId: q1, answer: 'b' }] });
    expect(JSON.stringify(res.body)).not.toContain('"answer"');
  });
});

describe('answer validation rejects manipulation', () => {
  it('submitting every option for a question (duplicate question id)', async () => {
    const { student, quizId, q1 } = await setup();
    const res = await submit(student, { quizId, answers: ['a', 'b', 'c', 'd'].map((answer) => ({ questionId: q1, answer })) });
    expect(res.status).toBe(400);
  });

  it('a fabricated question id', async () => {
    const { student, quizId } = await setup();
    const res = await submit(student, { quizId, answers: [{ questionId: String(new mongoose.Types.ObjectId()), answer: 'a' }] });
    expect(res.status).toBe(400);
  });

  it('a question from another quiz', async () => {
    const { student, quizId } = await setup();
    const otherTutor = await newTutor();
    const otherCourse = await newCourse(otherTutor, 500);
    const otherQuiz = await Quiz.create({ courseId: otherCourse, questions: [{ question: 'X', answer: 'a', options: ['a', 'b', 'c', 'd'] }] });
    const res = await submit(student, { quizId, answers: [{ questionId: String(otherQuiz.questions[0]._id), answer: 'a' }] });
    expect(res.status).toBe(400);
  });

  it('a repeated question', async () => {
    const { student, quizId, q1 } = await setup();
    const res = await submit(student, { quizId, answers: [{ questionId: q1, answer: 'a' }, { questionId: q1, answer: 'a' }] });
    expect(res.status).toBe(400);
  });

  it('an answer that is not one of the options', async () => {
    const { student, quizId, q1 } = await setup();
    const res = await submit(student, { quizId, answers: [{ questionId: q1, answer: 'not-an-option' }] });
    expect(res.status).toBe(400);
  });

  it('a multi-select answer (array) is refused at the shape check', async () => {
    const { student, quizId, q1 } = await setup();
    const res = await submit(student, { quizId, answers: [{ questionId: q1, answer: ['a', 'b'] }] } as any);
    expect(res.status).toBe(400);
  });
});

describe('attempt integrity', () => {
  it('enforces the attempt limit', async () => {
    const { student, quizId, q1, q2 } = await setup();
    const body = { quizId, answers: [{ questionId: q1, answer: 'a' }, { questionId: q2, answer: 'c' }] };
    for (let i = 0; i < 5; i++) expect((await submit(student, body)).status).toBe(200);
    expect((await submit(student, body)).status).toBe(400); // 6th refused
  });

  it('concurrent submissions never exceed the limit or duplicate the record', async () => {
    const { student, quizId, q1 } = await setup();
    const body = { quizId, answers: [{ questionId: q1, answer: 'a' }] };
    const results = await Promise.all(Array.from({ length: 10 }, () => submit(student, body)));
    const ok = results.filter((r) => r.status === 200).length;
    expect(ok).toBe(5);                   // exactly the limit succeed
    expect(await UserQuizResponse.countDocuments({ quizId })).toBe(1);
    const row = (await UserQuizResponse.findOne({ quizId }))!;
    expect(row.attempts).toBe(5);         // never past the limit
  });
});

describe('quiz access', () => {
  it('refuses an attempt from someone who did not buy the course', async () => {
    const { quizId, q1 } = await setup();
    const outsider = await newStudent();
    expect((await submit(outsider, { quizId, answers: [{ questionId: q1, answer: 'a' }] })).status).toBe(404);
  });

  it('refuses an attempt after a lost chargeback', async () => {
    const { student, course, quizId, q1 } = await setup();
    await Orders.updateOne({ studentId: student._id, courseId: course }, {
      $set: { holdsCourse: false },
      $push: { disputes: { disputeId: 'dp_x', amountPaise: 50000, status: 'lost', date: new Date() } },
    });
    expect((await submit(student, { quizId, answers: [{ questionId: q1, answer: 'a' }] })).status).toBe(404);
  });

  it('does not expose the answer key to an enrolled student fetching the quiz', async () => {
    const { student, course } = await setup();
    const res = await request(app).get(`/api/user/quizzes/${course}`).set(student.auth);
    expect(res.status).toBe(200);
    const questions = res.body.data?.[0]?.questions ?? [];
    for (const q of questions) expect(q.answer).toBeUndefined();
  });

  it('an instructor cannot submit a student attempt', async () => {
    const { tutor, quizId, q1 } = await setup();
    const res = await request(app).post('/api/user/quizzes/attempt').set(asTutor(tutor))
      .send({ quizId, answers: [{ questionId: q1, answer: 'a' }] });
    expect(res.status).toBe(403); // requireRole('user')
  });
});

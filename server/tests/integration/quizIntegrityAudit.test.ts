import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import app from '../../app';
import Quiz from '../../models/Quiz';
import UserQuizResponse from '../../models/UserQuizResponse';
import Orders from '../../models/Orders';
import { asTutor, connect, disconnect, insertOrder, newCourse, newStudent, newTutor } from './helpers/database';

// WS5 — INDEPENDENT re-verification of H-3 (Branch 11, fix/quiz-integrity 9fa1fd7c). This suite
// is written from scratch and attacks the live quiz endpoints; it changes no quiz code. It also
// serves as a regression guard that the Branch 14 changes (error handler, validation) did not
// weaken quiz integrity. If any case here fails, H-3 is NOT confirmed.

beforeAll(async () => { await connect(); });
afterAll(disconnect);

/** A three-question quiz (answers a / c / b) with an enrolled buyer. */
const seed = async () => {
  const tutor = await newTutor();
  const course = await newCourse(tutor, 500);
  const quiz = await Quiz.create({
    courseId: course,
    questions: [
      { question: 'One', answer: 'a', options: ['a', 'b', 'c', 'd'] },
      { question: 'Two', answer: 'c', options: ['a', 'b', 'c', 'd'] },
      { question: 'Three', answer: 'b', options: ['a', 'b', 'c', 'd'] },
    ],
  });
  const student = await newStudent();
  await insertOrder({ studentId: student._id, courseId: course, tutorId: tutor, amount: 500, status: 'completed', holdsCourse: true, paymentIntentId: `pi_${course}` });
  return {
    tutor, course, student,
    quizId: String(quiz._id),
    q: quiz.questions.map((x: any) => String(x._id)),
  };
};

const submit = (auth: any, body: object) => request(app).post('/api/user/quizzes/attempt').set(auth).send(body);

describe('H-3 verification — scoring is server-authoritative', () => {
  it('computes the real score and never trusts client-sent score/completion', async () => {
    const { student, quizId, q } = await seed();
    const res = await submit(student.auth, {
      quizId,
      score: 999, correctAnswers: 999, isCompleted: true, totalQuestions: 999,
      answers: [{ questionId: q[0], answer: 'a' }, { questionId: q[1], answer: 'a' }, { questionId: q[2], answer: 'b' }],
    } as any);
    expect(res.status).toBe(200);
    // Two of three correct (Q2 answered 'a' instead of 'c'); the injected 999 is ignored.
    expect(res.body.data.score).toBe(2);
    expect(res.body.data.totalQuestions).toBe(3);
    expect(res.body.data.score).toBeLessThanOrEqual(res.body.data.totalQuestions);
  });

  it('cannot reach a perfect score by submitting every option for a question', async () => {
    const { student, quizId, q } = await seed();
    const everyOption = ['a', 'b', 'c', 'd'].map((answer) => ({ questionId: q[0], answer }));
    const res = await submit(student.auth, { quizId, answers: everyOption });
    expect(res.status).toBe(400); // duplicate question id refused outright
  });
});

describe('H-3 verification — answer validation', () => {
  const cases: Array<[string, (q: string[]) => unknown]> = [
    ['empty answers', () => []],
    ['fabricated question id', () => [{ questionId: String(new mongoose.Types.ObjectId()), answer: 'a' }]],
    ['duplicate question id', (q) => [{ questionId: q[0], answer: 'a' }, { questionId: q[0], answer: 'b' }]],
    ['answer not among the options', (q) => [{ questionId: q[0], answer: 'z' }]],
    ['array (multi-select) answer', (q) => [{ questionId: q[0], answer: ['a', 'b'] }]],
  ];

  it.each(cases)('rejects %s with 400', async (_label, build) => {
    const { student, quizId, q } = await seed();
    const res = await submit(student.auth, { quizId, answers: build(q) } as any);
    expect(res.status).toBe(400);
  });

  it('rejects a question belonging to a different quiz', async () => {
    const { student, quizId } = await seed();
    const other = await seed();
    const res = await submit(student.auth, { quizId, answers: [{ questionId: other.q[0], answer: 'a' }] });
    expect(res.status).toBe(400);
  });
});

describe('H-3 verification — attempt integrity under concurrency', () => {
  it('allows at most five attempts and keeps one record', async () => {
    const { student, quizId, q } = await seed();
    const body = { quizId, answers: [{ questionId: q[0], answer: 'a' }, { questionId: q[1], answer: 'c' }, { questionId: q[2], answer: 'b' }] };
    const results = await Promise.all(Array.from({ length: 12 }, () => submit(student.auth, body)));
    expect(results.filter((r) => r.status === 200).length).toBe(5);
    expect(await UserQuizResponse.countDocuments({ quizId })).toBe(1);
    expect((await UserQuizResponse.findOne({ quizId }))!.attempts).toBe(5);
    // A further sequential attempt is still refused.
    expect((await submit(student.auth, body)).status).toBe(400);
  });
});

describe('H-3 verification — access control and key exposure', () => {
  it('refuses anonymous, non-buyer, instructor, and lost-chargeback callers', async () => {
    const { tutor, student, course, quizId, q } = await seed();
    const body = { quizId, answers: [{ questionId: q[0], answer: 'a' }] };

    expect((await request(app).post('/api/user/quizzes/attempt').send(body)).status).toBe(401);
    expect((await submit((await newStudent()).auth, body)).status).toBe(404);
    expect((await submit(asTutor(tutor), body)).status).toBe(403);

    await Orders.updateOne({ studentId: student._id, courseId: course }, {
      $set: { holdsCourse: false },
      $push: { disputes: { disputeId: 'dp_audit', amountPaise: 50000, status: 'lost', date: new Date() } },
    });
    expect((await submit(student.auth, body)).status).toBe(404);
  });

  it('never exposes the answer key, on fetch or on submit', async () => {
    const { student, course, quizId, q } = await seed();
    const fetched = await request(app).get(`/api/user/quizzes/${course}`).set(student.auth);
    expect(fetched.status).toBe(200);
    for (const quiz of fetched.body.data ?? []) {
      for (const question of quiz.questions ?? []) expect(question.answer).toBeUndefined();
    }
    const submitted = await submit(student.auth, { quizId, answers: [{ questionId: q[0], answer: 'a' }] });
    expect(JSON.stringify(submitted.body)).not.toContain('"answer"');
  });
});

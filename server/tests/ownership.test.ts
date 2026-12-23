import request from 'supertest';
import Stripe from 'stripe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app';
import Cart from '../models/Cart';
import Course from '../models/Course';
import Lesson from '../models/Lesson';
import Message from '../models/Message';
import Notification from '../models/Notification';
import Orders from '../models/Orders';
import Progress from '../models/Progress';
import Quiz from '../models/Quiz';
import RateInstructor from '../models/RateInstructor';
import Wishlist from '../models/wishlist';
import { as, ids, mockAccounts, query } from './helpers/accounts';
import { testEnv } from './helpers/testEnv';

vi.mock('../middlewares/rateLimiter', () => {
  const pass = (_req: any, _res: any, next: any) => next();
  return { generalRateLimiter: pass, authRateLimiter: pass };
});

const COURSE = '1'.repeat(24);
const LESSON = '2'.repeat(24);
const QUIZ = '3'.repeat(24);
const course = { _id: COURSE, title: 'Node', instructorId: ids.tutor, students: [], trailer: 'trailer.mp4' };
const lesson = { _id: LESSON, courseId: COURSE, lessonTitle: 'Intro', lessonVideo: 'v.mp4', lessonPdf: 'p.pdf' };
const lessonBody = { courseId: COURSE, lessonTitle: 'Streams', lessonDescription: 'How streams work' };
const quizBody = { questions: [{ question: 'Q', options: ['a', 'b', 'c', 'd'], answer: 'a' }] };

beforeEach(() => { mockAccounts(); });

describe('an instructor and another instructor\'s course', () => {
  const writes = () => ({
    updateCourse: vi.spyOn(Course, 'findByIdAndUpdate').mockReturnValue(query(course)),
    deleteCourse: vi.spyOn(Course, 'findByIdAndDelete').mockReturnValue(query(course)),
    saveLesson: vi.spyOn(Lesson.prototype, 'save').mockImplementation(async function (this: any) { return this; } as any),
    updateLesson: vi.spyOn(Lesson, 'findByIdAndUpdate').mockReturnValue(query(lesson)),
    deleteLesson: vi.spyOn(Lesson, 'findByIdAndDelete').mockReturnValue(query(lesson)),
    saveQuiz: vi.spyOn(Quiz.prototype, 'save').mockImplementation(async function (this: any) { return this; } as any),
    deleteQuiz: vi.spyOn(Quiz, 'findOneAndDelete').mockReturnValue(query({})),
  });
  const reads = () => {
    vi.spyOn(Course, 'findById').mockReturnValue(query(course));
    vi.spyOn(Lesson, 'findById').mockReturnValue(query(lesson));
    vi.spyOn(Lesson, 'find').mockReturnValue(query([lesson]));
    vi.spyOn(Quiz, 'find').mockReturnValue(query([{ _id: QUIZ }]));
    vi.spyOn(Quiz, 'findOne').mockImplementation(() => query(new Quiz({ ...quizBody, courseId: COURSE })));
  };

  const cases = [
    ['get', `/courses/${COURSE}`, undefined, 200],
    ['put', `/courses/${COURSE}`, { title: 'A new title' }, 200],
    ['delete', `/courses/${COURSE}`, {}, 200],
    ['get', `/courses/${COURSE}/lessons`, undefined, 200],
    ['post', '/lessons', lessonBody, 201],
    ['get', `/lessons/${LESSON}`, undefined, 200],
    ['put', `/lessons/${LESSON}`, { lessonTitle: 'Renamed' }, 200],
    ['delete', `/lessons/${LESSON}`, {}, 200],
    ['post', `/quizzes/${COURSE}`, quizBody, 201],
    ['get', `/quizzes/${COURSE}`, undefined, 200],
    ['get', `/quizzes/${COURSE}/${QUIZ}`, undefined, 200],
    ['put', `/quizzes/${COURSE}/${QUIZ}`, quizBody, 200],
    ['delete', `/quizzes/${COURSE}/${QUIZ}`, {}, 200],
  ] as const;

  it.each(cases)('%s %s is refused and changes nothing', async (method, path, body) => {
    reads();
    const spies = writes();
    const res = await request(app)[method](`/api/instructor${path}`).set(as.otherTutor()).send(body as any);
    expect(res.status).toBe(404);
    for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled();
  });

  it.each(cases)('%s %s works for the owner', async (method, path, body, status) => {
    reads();
    writes();
    const res = await request(app)[method](`/api/instructor${path}`).set(as.tutor()).send(body as any);
    expect(res.status).toBe(status);
  });

  it('deletes the lesson named in the URL, not one named in the body', async () => {
    reads();
    const { deleteLesson } = writes();
    await request(app).delete(`/api/instructor/lessons/${LESSON}`).set(as.tutor()).send({ lessonId: '7'.repeat(24) });
    expect(deleteLesson).toHaveBeenCalledWith(LESSON);
  });
});

describe('orders', () => {
  it('needs a login to look orders up by checkout session', async () => {
    const find = vi.spyOn(Orders, 'find').mockReturnValue(query([{ _id: '4'.repeat(24) }]));
    expect((await request(app).get('/api/user/getorders?session_id=cs_1')).status).toBe(401);
    expect(find).not.toHaveBeenCalled();
  });

  it('only ever searches the caller\'s own orders', async () => {
    const find = vi.spyOn(Orders, 'find').mockReturnValue(query([]));
    const res = await request(app).get('/api/user/getorders?session_id=cs_1').set(as.otherStudent());
    expect(find).toHaveBeenCalledWith({ sessionId: 'cs_1', studentId: ids.otherStudent });
    expect(res.status).toBe(404);
  });
});

describe('messages', () => {
  const url = (sender: string, receiver: string) => `/api/user/messages?senderId=${sender}&receiverId=${receiver}`;

  it('refuses a conversation the caller is not part of', async () => {
    const find = vi.spyOn(Message, 'find').mockReturnValue(query([{ content: 'private' }]));
    const res = await request(app).get(url(ids.student, ids.tutor)).set(as.otherStudent());
    expect(res.status).toBe(403);
    expect(find).not.toHaveBeenCalled();
  });

  it.each([[ids.student, ids.tutor], [ids.tutor, ids.student]])('returns the caller\'s own conversation', async (a, b) => {
    const find = vi.spyOn(Message, 'find').mockReturnValue(query([{ content: 'hello' }]));
    const res = await request(app).get(url(a, b)).set(as.student());
    expect(res.status).toBe(200);
    expect(find).toHaveBeenCalledWith({
      $or: [{ sender: ids.student, receiver: ids.tutor }, { sender: ids.tutor, receiver: ids.student }],
    });
  });
});

describe('cart, wishlist and checkout act for the logged-in student', () => {
  it.each([
    ['/api/user/cart', Cart], ['/api/user/wishlist', Wishlist],
  ] as const)('POST %s ignores a userId in the body', async (path, model: any) => {
    vi.spyOn(Orders, 'findOne').mockReturnValue(query(null));
    vi.spyOn(model, 'findOne').mockReturnValue(query(null));
    let saved: any;
    vi.spyOn(model.prototype, 'save').mockImplementation(async function (this: any) { saved = this; return this; } as any);

    const res = await request(app).post(path).set(as.student()).send({ userId: ids.otherStudent, courseId: COURSE });

    expect(res.status).toBe(201);
    expect(String(saved.user)).toBe(ids.student);
  });

  it.each([
    ['/api/user/cart/', Cart], ['/api/user/wishlist/', Wishlist],
  ] as const)('DELETE %s cannot remove another student\'s item', async (path, model: any) => {
    vi.spyOn(model, 'findByIdAndDelete').mockReturnValue(query({ _id: LESSON }));
    const remove = vi.spyOn(model, 'findOneAndDelete').mockReturnValue(query(null));
    const res = await request(app).delete(path + LESSON).set(as.otherStudent());
    expect(res.status).toBe(404);
    expect(remove).toHaveBeenCalledWith({ _id: LESSON, user: ids.otherStudent });
  });

  it('records the logged-in student as the buyer', async () => {
    const sessions = Object.getPrototypeOf(new Stripe(testEnv.STRIPE_SECRET_KEY).checkout.sessions);
    const create = vi.spyOn(sessions, 'create').mockResolvedValue({ url: 'https://stripe.test' } as any);
    await request(app).post('/api/user/stripepayment').set(as.student())
      .send({ cartItems: [{ courseId: COURSE, studentId: ids.otherStudent, courseFee: 10, title: 'Node' }] });
    const { metadata } = create.mock.calls[0][0] as any;
    expect(JSON.parse(metadata.cartItems)).toEqual([{ courseId: COURSE, studentId: ids.student }]);
  });
});

describe('course content needs a purchase', () => {
  const enrolled = (value: boolean) => vi.spyOn(Orders, 'exists').mockReturnValue(query(value ? { _id: LESSON } : null));
  beforeEach(() => {
    vi.spyOn(Course, 'findById').mockReturnValue(query(course));
    vi.spyOn(Lesson, 'find').mockReturnValue(query([lesson]));
  });

  const contentFor = async (headers = {}) =>
    (await request(app).get(`/api/user/view-lessons/${COURSE}`).set(headers)).body.data[0];

  it('shows visitors and non-buyers the outline without the video or PDF', async () => {
    enrolled(false);
    for (const headers of [{}, as.student(), as.otherTutor(), { Authorization: 'Bearer expired' }]) {
      const outline = await contentFor(headers);
      expect(outline.lessonTitle).toBe('Intro');
      expect(outline).not.toHaveProperty('lessonVideo');
      expect(outline).not.toHaveProperty('lessonPdf');
    }
  });

  it('gives the full lesson to a buyer, the course owner and an admin', async () => {
    const orders = enrolled(false);
    expect((await contentFor(as.tutor())).lessonVideo).toBe('v.mp4');
    expect((await contentFor(as.admin())).lessonVideo).toBe('v.mp4');
    orders.mockReturnValue(query({ _id: LESSON }));
    expect((await contentFor(as.student())).lessonVideo).toBe('v.mp4');
  });

  it.each([
    ['get', `/quizzes/${COURSE}`, undefined],
    ['post', '/quizzes/attempt', { quizId: QUIZ, answers: [] }],
    ['put', `/progress/${COURSE}`, { completedLesson: LESSON }],
    ['patch', `/rating/${COURSE}`, { rating: 5, feedback: 'great' }],
    ['get', `/courses-complete/${COURSE}`, undefined],
    ['get', `/courses/download-certificate/${COURSE}`, undefined],
  ] as const)('%s %s is refused without a purchase', async (method, path, body) => {
    enrolled(false);
    vi.spyOn(Quiz, 'find').mockReturnValue(query([new Quiz({ ...quizBody, courseId: COURSE })]));
    vi.spyOn(Quiz, 'findById').mockReturnValue(query(new Quiz({ ...quizBody, courseId: COURSE })));
    const progress = vi.spyOn(Progress, 'findOne').mockReturnValue(query(null));
    const res = await request(app)[method](`/api/user${path}`).set(as.student()).send(body as any);
    expect(res.status).toBe(404);
    expect(progress).not.toHaveBeenCalled();
  });
});

it('only lets people who bought from an instructor rate them', async () => {
  const exists = vi.spyOn(Orders, 'exists').mockReturnValue(query(null));
  const save = vi.spyOn(RateInstructor.prototype, 'save');
  const res = await request(app).put(`/api/user/instructorRating/${ids.tutor}`).set(as.student()).send({ rating: 1 });
  expect(res.status).toBe(404);
  expect(exists).toHaveBeenCalledWith({ studentId: ids.student, tutorId: ids.tutor });
  expect(save).not.toHaveBeenCalled();
});

describe('notifications and calls', () => {
  it('returns only the caller\'s notifications', async () => {
    const find = vi.spyOn(Notification, 'find').mockReturnValue(query([]));
    expect((await request(app).get('/api/user/notifications').set(as.tutor())).status).toBe(200);
    expect(find).toHaveBeenCalledWith({ tutorId: ids.tutor });
  });

  it('issues a call token only for a room the caller belongs to', async () => {
    vi.stubEnv('ZEGO_APP_ID', '1');
    vi.stubEnv('ZEGO_SERVER_SECRET', 'x'.repeat(32));
    const token = (roomId: string, headers: Record<string, string>) =>
      request(app).get(`/api/user/video-call/token?userId=${ids.student}&roomId=${roomId}`).set(headers);
    const room = [ids.student, ids.tutor].sort().join('-');
    expect((await token(room, as.student())).status).toBe(200);
    expect((await token(room, as.tutor())).status).toBe(200);
    expect((await token(room, as.otherStudent())).status).toBe(403);
    vi.unstubAllEnvs();
  });
});

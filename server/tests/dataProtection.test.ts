import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app';
import Admin from '../models/Admin';
import Category from '../models/Category';
import Course from '../models/Course';
import Feedback from '../models/Feedback';
import Instructor from '../models/Instructor';
import Orders from '../models/Orders';
import Quiz from '../models/Quiz';
import Session from '../models/Session';
import User from '../models/User';
import { as, ids, mockAccounts, PASSWORD_HASH, query } from './helpers/accounts';

vi.mock('../middlewares/rateLimiter', () => {
  const pass = (_req: any, _res: any, next: any) => next();
  return { generalRateLimiter: pass, limitByIp: () => pass, clientIp: () => '127.0.0.1' };
});

const COURSE = '1'.repeat(24);
let accounts: ReturnType<typeof mockAccounts>;
beforeEach(() => { accounts = mockAccounts(); });

/** Applies an update to the real document the way findByIdAndUpdate would. */
const mockUpdates = (model: any, store: Map<string, any>) =>
  vi.spyOn(model, 'findByIdAndUpdate').mockImplementation(((id: string, updates: any) => {
    const doc = store.get(id);
    doc?.set(updates);
    return Promise.resolve(doc);
  }) as any);

describe('password hashes never leave the server', () => {
  const expectNoHash = (res: request.Response) => {
    expect(res.status).toBe(200);
    expect(res.text).not.toContain(PASSWORD_HASH);
    expect(res.text).not.toContain('"password"');
  };

  it.each([
    ['/api/user/profile', as.student], ['/api/instructor/profile', as.tutor], ['/api/admin/profile', as.admin],
    [`/api/admin/instructors/${ids.tutor}/profile`, as.admin],
  ])('GET %s', async (path, auth) => {
    expectNoHash(await request(app).get(path).set(auth()));
  });

  it('profile updates and account status changes', async () => {
    vi.spyOn(Session, 'deleteMany').mockResolvedValue({} as any);
    mockUpdates(User, accounts.users);
    mockUpdates(Instructor, accounts.instructors);
    mockUpdates(Admin, accounts.admins);
    vi.spyOn(User.prototype, 'save').mockImplementation(async function (this: any) { return this; } as any);
    const body = { username: 'renamed' };
    expectNoHash(await request(app).put('/api/user/profile').set(as.student()).send(body));
    expectNoHash(await request(app).put('/api/instructor/profile').set(as.tutor()).send(body));
    expectNoHash(await request(app).put('/api/admin/profile').set(as.admin()).send(body));
    expectNoHash(await request(app).patch(`/api/admin/users/${ids.student}`).set(as.admin()).send({ isBlocked: true }));
    expectNoHash(await request(app).patch(`/api/admin/instructors/${ids.tutor}`).set(as.admin()).send({ isBlocked: true }));
  });

  it('the admin list of instructors, which also leaves out balances', async () => {
    const select = vi.fn((_fields: string) => query([]));
    vi.spyOn(Instructor, 'find').mockImplementation(((_filter: any, fields?: string) => {
      if (fields) select(fields);
      return { ...query([...accounts.instructors.values()]), select };
    }) as any);
    const res = await request(app).get('/api/admin/instructors').set(as.admin());
    expectNoHash(res);
    expect(select).toHaveBeenCalledOnce();
    expect(select.mock.calls[0][0]).not.toMatch(/password|balance|earnings|transactions|withdrawals/i);
  });
});

describe('public endpoints', () => {
  it('instructor data has exactly the fields the public page shows, and no email', async () => {
    const res = await request(app).get(`/api/user/instructorData/${ids.tutor}`);
    expect(res.status).toBe(200);
    // email is private contact data and must not appear in a public projection (M-7).
    expect(Object.keys(res.body.data).sort())
      .toEqual(['_id', 'averageRating', 'numberOfRatings', 'role', 'username']);
  });

  it('course feedback does not reveal reviewers\' email addresses', async () => {
    vi.spyOn(Course, 'findById').mockReturnValue(query({ _id: COURSE, title: 'Node', status: 'published', isApproved: true }));
    vi.spyOn(Feedback, 'find').mockReturnValue(query([
      { userId: { _id: ids.student, username: 'student', email: 'student@example.test' }, rating: 5, feedback: 'good' },
    ]));
    const res = await request(app).get(`/api/user/feedbacks/${COURSE}`);
    expect(res.body.data.feedbacks[0]).toMatchObject({ username: 'student', rating: 5, feedback: 'good' });
    expect(res.text).not.toContain('student@example.test');
  });
});

it('a student receives quiz questions without the answers', async () => {
  vi.spyOn(Orders, 'exists').mockReturnValue(query({ _id: COURSE }));
  vi.spyOn(Quiz, 'find').mockReturnValue(query([
    new Quiz({ courseId: COURSE, questions: [{ question: 'Q', options: ['a', 'b', 'c', 'd'], answer: 'a' }] }),
  ]));
  const res = await request(app).get(`/api/user/quizzes/${COURSE}`).set(as.student());
  expect(res.status).toBe(200);
  expect(res.body.data[0].questions[0]).toMatchObject({ question: 'Q', options: ['a', 'b', 'c', 'd'] });
  expect(res.text).not.toContain('"answer"');
});

describe('protected fields cannot be written by their owner', () => {
  const attack = {
    username: 'renamed', email: 'attacker@example.test', role: 'admin', isBlocked: false, password: 'attacker', currentBalance: 1e6, earnings: 1e6,
    totalWithdrawals: 0, transactions: [], averageRating: 5, numberOfRatings: 999, _id: ids.admin, onlineStatus: true,
  };

  it('student profile', async () => {
    const doc = accounts.users.get(ids.student);
    const before = doc.toObject();
    vi.spyOn(User.prototype, 'save').mockImplementation(async function (this: any) { return this; } as any);
    const res = await request(app).put('/api/user/profile').set(as.student()).send({ ...attack, isBlocked: true });
    expect(res.status).toBe(200);
    expect(doc.toObject()).toEqual({ ...before, username: 'renamed' });
  });

  it.each([
    ['instructor', Instructor, () => as.tutor(), ids.tutor, () => accounts.instructors],
    ['admin', Admin, () => as.admin(), ids.admin, () => accounts.admins],
  ] as const)('%s profile', async (role, model: any, auth, id, store) => {
    const update = mockUpdates(model, store());
    const res = await request(app).put(`/api/${role}/profile`).set(auth()).send(attack);
    expect(res.status).toBe(200);
    expect(update).toHaveBeenCalledWith(id, { username: 'renamed' }, expect.anything());
  });

  it('keeps every field the instructor profile page sends', async () => {
    const update = mockUpdates(Instructor, accounts.instructors);
    const form = {
      username: 'renamed', phone: '9876543210', address: { line1: 'a', line2: 'b' },
      about: 'About', website: 'https://w.test', facebook: 'https://facebook.com/t', twitter: 'https://twitter.com/t',
      linkedin: 'https://linkedin.com/in/t', instagram: 'https://instagram.com/t', github: 'https://github.com/t',
      gender: 'female', dob: '1990-01-01', image: 'https://img.test/a.png',
    };
    expect((await request(app).put('/api/instructor/profile').set(as.tutor()).send(form)).status).toBe(200);
    expect(update).toHaveBeenCalledWith(ids.tutor, form, expect.anything());
  });

  const courseForm = {
    title: 'Learning Node', subtitle: 'A practical course', category: '5'.repeat(24), language: 'English',
    level: 'Beginner', duration: 10, courseFee: 499, description: 'A long enough description', requirements: 'None',
    learningPoints: 'Streams', targetAudience: 'Developers', thumbnail: 'https://img.test/t.png', trailer: 'https://v.test/t.mp4',
  };
  const courseAttack = { isApproved: true, status: 'published', instructorId: ids.otherTutor, students: [ids.student], averageRating: 5 };

  it('a new course belongs to its author and starts as an unapproved draft', async () => {
    vi.spyOn(Category, 'findById').mockReturnValue(query({ categoryName: 'Tech', subCategories: [] }));
    let saved: any;
    vi.spyOn(Course.prototype, 'save').mockImplementation(async function (this: any) { saved = this; return this; } as any);
    const res = await request(app).post('/api/instructor/courses').set(as.tutor()).send({ ...courseForm, ...courseAttack });
    expect(res.status).toBe(201);
    expect(saved.toObject()).toMatchObject({ isApproved: false, status: 'draft', students: [], averageRating: 0, trailer: courseForm.trailer });
    expect(String(saved.instructorId)).toBe(ids.tutor);
    expect(saved.validateSync()).toBeUndefined();
  });

  it('an instructor cannot approve, publish or give away their own course', async () => {
    vi.spyOn(Course, 'findById').mockReturnValue(query({ _id: COURSE, instructorId: ids.tutor }));
    const update = vi.spyOn(Course, 'findByIdAndUpdate').mockReturnValue(query({ _id: COURSE }));
    const res = await request(app).put(`/api/instructor/courses/${COURSE}`).set(as.tutor())
      .send({ title: 'A new title', requirements: 'Some', ...courseAttack });
    expect(res.status).toBe(200);
    // Only the allowed fields reach the database, wrapped in $set; isApproved, status and
    // instructorId from the attack body never appear.
    expect(update).toHaveBeenCalledWith(COURSE, { $set: { title: 'A new title', requirements: 'Some' } }, expect.anything());
  });
});

describe('MongoDB operator injection', () => {
  it.each(['session_id[$ne]=x', 'session_id[$gt]=', 'session_id[$regex]=.*', 'session_id[]=a&session_id[]=b', 'session_id[a]=b'])(
    'the order lookup refuses ?%s', async (attack) => {
      const find = vi.spyOn(Orders, 'find').mockReturnValue(query([{ _id: COURSE }]));
      expect((await request(app).get(`/api/user/getorders?${attack}`).set(as.student())).status).toBe(400);
      expect(find).not.toHaveBeenCalled();
    });

  it('refuses operators anywhere in a JSON body', async () => {
    const find = vi.spyOn(Quiz, 'findById').mockReturnValue(query(null));
    for (const body of [{ quizId: { $ne: null } }, { quizId: 'x', answers: [{ questionId: { $gt: '' } }] }]) {
      expect((await request(app).post('/api/user/quizzes/attempt').set(as.student()).send(body)).status).toBe(400);
    }
    expect(find).not.toHaveBeenCalled();
  });

  it('still accepts a value that merely contains a dollar sign', async () => {
    const find = vi.spyOn(Course, 'find').mockReturnValue(query([]));
    vi.spyOn(Course, 'countDocuments').mockReturnValue(query(0));
    expect((await request(app).get('/api/user/courses').query({ searchTerm: 'earn $100' })).status).toBe(200);
    expect(find).toHaveBeenCalled();
  });
});

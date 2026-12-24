import request from 'supertest';
import { beforeEach, expect, it, vi } from 'vitest';
import app from '../app';
import Course from '../models/Course';
import Lesson from '../models/Lesson';
import Orders from '../models/Orders';
import Progress from '../models/Progress';
import { as, ids, mockAccounts, query } from './helpers/accounts';

vi.mock('../middlewares/rateLimiter', () => {
  const pass = (_req: any, _res: any, next: any) => next();
  return { generalRateLimiter: pass, limitByIp: () => pass, clientIp: () => '127.0.0.1' };
});

const COURSE = '1'.repeat(24);
let filters: any[];

beforeEach(() => {
  mockAccounts();
  filters = [];
  const record = (value: unknown) => ((filter: any) => { filters.push(filter); return query(value); }) as any;
  vi.spyOn(Orders, 'find').mockImplementation(record([]));
  vi.spyOn(Orders, 'findOne').mockImplementation(record(null));
  vi.spyOn(Orders, 'exists').mockImplementation(record(null));
  vi.spyOn(Orders, 'countDocuments').mockImplementation(record(0));
  vi.spyOn(Course, 'findById').mockReturnValue(query({ _id: COURSE, instructorId: ids.tutor }));
  vi.spyOn(Lesson, 'find').mockReturnValue(query([{ courseId: COURSE, lessonTitle: 'Intro' }]));
  vi.spyOn(Progress, 'findOne').mockReturnValue(query(null));
});

// An order now exists before it is paid. If any of these forgot to check, starting a checkout
// and closing the tab would unlock the course for free.
it.each([
  ['student', 'get', `/api/user/view-lessons/${COURSE}`],
  ['student', 'get', `/api/user/quizzes/${COURSE}`],
  ['student', 'get', `/api/user/courses-enrolled/${COURSE}`],
  ['student', 'get', `/api/user/courses/download-certificate/${COURSE}`],
  ['student', 'patch', `/api/user/rating/${COURSE}`],
  ['student', 'put', `/api/user/instructorRating/${ids.tutor}`],
  ['student', 'post', '/api/user/cart'],
  ['student', 'get', '/api/user/orders'],
  ['student', 'get', '/api/user/purchase-history'],
  ['student', 'get', '/api/user/getorders?session_id=cs_1'],
  ['student', 'get', '/api/user/my-tutors'],
  ['tutor', 'get', '/api/instructor/students'],
  ['tutor', 'get', '/api/instructor/students-chat'],
  ['admin', 'get', '/api/admin/orders'],
] as const)('%s %s %s looks only at paid orders', async (who, method, path) => {
  await request(app)[method](path).set(as[who]()).send(method === 'get' ? undefined : { courseId: COURSE, rating: 5 });
  expect(filters.length).toBeGreaterThan(0);
  for (const filter of filters) expect(filter?.status).toEqual({ $nin: ['pending', 'failed', 'expired', 'duplicate', 'refunded'] });
});

import { randomBytes, randomUUID } from 'crypto';
import mongoose from 'mongoose';
import { inject } from 'vitest';
import CartModel from '../../../models/Cart';
import Course from '../../../models/Course';
import Instructor from '../../../models/Instructor';
import Orders from '../../../models/Orders';
import Session from '../../../models/Session';
import User from '../../../models/User';
import { bearer, sessionOf } from '../../helpers/accounts';

export const newId = () => randomBytes(12).toString('hex');

/** Each test file gets a database of its own. Returns the URI for tests that start a process. */
export const connect = async () => {
  mongoose.set('bufferCommands', true);
  // Not `new URL`: it cannot read an address with several hosts.
  const uri = inject('mongoUri').replace('/?', `/test-${randomUUID()}?`);
  await mongoose.connect(uri);
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  return uri;
};

export const disconnect = async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
};

export const newTutor = async (currentBalance = 0) => {
  const _id = newId();
  const link = 'https://example.test';
  await Instructor.create({
    _id, username: `tutor-${_id}`, email: `${_id}@example.test`, password: 'x', currentBalance,
    website: link, facebook: link, twitter: link, linkedin: link, instagram: link, github: link,
  } as any);
  await Session.create(sessionOf(_id, 'instructor'));
  return _id;
};

export const newCourse = async (instructorId: string, courseFee = 500) => {
  const _id = newId();
  await Course.create({
    _id, title: `Course ${_id}`, subtitle: 's', category: 'c', level: 'l', duration: 1, courseFee, instructorId,
    description: 'd', learningPoints: 'p', targetAudience: 't', requirements: 'r', status: 'published', isApproved: true,
  } as any);
  return _id;
};

export const newStudent = async () => {
  const _id = newId();
  await User.create({ _id, username: `student-${_id}`, email: `${_id}@example.test`, password: 'x' } as any);
  await Session.create(sessionOf(_id, 'user'));
  return { _id, auth: bearer(_id) };
};

/** Someone who logs in as this instructor. */
export const asTutor = (id: string) => bearer(id);

export const addToCart = (user: string, course: string) => CartModel.create({ user, course: [course] } as any);

/** Writes an order directly, for states the application itself does not produce. */
export const insertOrder = async (order: Record<string, any>) => {
  const _id = new mongoose.Types.ObjectId();
  const id = (value: string) => new mongoose.Types.ObjectId(value);
  await Orders.collection.insertOne({
    paymentMethod: 'Stripe', createdAt: new Date(), ...order,
    _id, studentId: id(order.studentId), courseId: id(order.courseId), tutorId: id(order.tutorId),
  } as any);
  return String(_id);
};

export const balanceOf = async (tutor: string) => (await Instructor.findById(tutor))!.currentBalance;
export const ordersOf = async (student: string) => Orders.find({ studentId: student }).sort({ createdAt: 1 }).lean() as any;
export const studentsOf = async (course: string) => (await Course.findById(course).lean())!.students.map(String);
export const cartOf = (user: string) => CartModel.countDocuments({ user });

/** Makes the MongoDB primary itself fail the next matching commands. */
export const failNext = (failCommands: string[], data: object, times = 1) =>
  mongoose.connection.db!.admin().command({
    configureFailPoint: 'failCommand', mode: { times }, data: { failCommands, ...data },
  });
export const stopFailing = () =>
  mongoose.connection.db!.admin().command({ configureFailPoint: 'failCommand', mode: 'off' });

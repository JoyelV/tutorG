import mongoose from 'mongoose';
import Admin from '../models/Admin';
import AttemptCounter from '../models/AttemptCounter';
import EmailToken from '../models/EmailToken';
import Instructor from '../models/Instructor';
import Orders from '../models/Orders';
import PendingRegistration from '../models/PendingRegistration';
import Session from '../models/Session';
import SimulatedPayout from '../models/SimulatedPayout';
import StripeEvent from '../models/StripeEvent';
import User from '../models/User';

/** Models whose unique or expiry indexes the application relies on. */
const INDEXED = [
  Orders, StripeEvent, SimulatedPayout, User, Instructor, Admin, Session, EmailToken, PendingRegistration, AttemptCounter,
];

/**
 * Connects, and refuses a database on which payments and logins would not be safe: transactions need
 * a replica set, and the unique indexes are what stops two requests from selling a course twice or
 * two accounts from sharing an email address.
 */
export const connectDatabase = async (uri: string): Promise<void> => {
  await mongoose.connect(uri);
  const server = await mongoose.connection.db!.admin().command({ hello: 1 });
  if (!server.setName && server.msg !== 'isdbgrid') {
    throw new Error('MongoDB must run as a replica set, because payments and logins use transactions');
  }
  await Promise.all(INDEXED.map((model) => model.init()));
};

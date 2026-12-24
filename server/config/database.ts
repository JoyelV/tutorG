import mongoose from 'mongoose';
import Orders from '../models/Orders';
import SimulatedPayout from '../models/SimulatedPayout';
import StripeEvent from '../models/StripeEvent';

/**
 * Connects, and refuses a database on which payments would not be safe: transactions need a
 * replica set, and the unique indexes are what stops two requests from selling a course twice.
 */
export const connectDatabase = async (uri: string): Promise<void> => {
  await mongoose.connect(uri);
  const server = await mongoose.connection.db!.admin().command({ hello: 1 });
  if (!server.setName && server.msg !== 'isdbgrid') {
    throw new Error('MongoDB must run as a replica set, because payments use transactions');
  }
  await Promise.all([Orders.init(), StripeEvent.init(), SimulatedPayout.init()]);
};

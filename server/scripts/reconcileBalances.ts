import 'dotenv/config'; // first: the modules below read the environment
import mongoose from 'mongoose';
import Instructor from '../models/Instructor';
import Orders from '../models/Orders';
import Refund from '../models/Refund';
import { reconcile } from '../services/earningsService';

/**
 * Prints every instructor whose stored balance differs from what orders, refunds and payouts add
 * up to, with possible reasons. Read-only: it does not even create indexes. Run it with
 * `npm run reconcile`, before a release and whenever a balance is questioned.
 */
const main = async () => {
  mongoose.set({ autoIndex: false, autoCreate: false });
  await mongoose.connect(process.env.MONGO_URI ?? '');

  const instructors = await Instructor.find().select('_id').lean();
  const reports = [];
  for (const { _id } of instructors) reports.push(await reconcile(String(_id)));
  const different = reports.filter((report) => report.differencePaise !== 0);

  const known = new Set(instructors.map(({ _id }) => String(_id)));
  const ordersWithoutInstructor = (await Orders.distinct('tutorId')).map(String).filter((id) => !known.has(id));
  const refundsToReview = await Refund.find({ status: 'needs_review' }).select('_id paymentIntentId amountPaise').lean();

  console.log(JSON.stringify({ checked: reports.length, different, ordersWithoutInstructor, refundsToReview }, null, 2));
  await mongoose.disconnect();
  process.exitCode = different.length + ordersWithoutInstructor.length + refundsToReview.length ? 1 : 0;
};

main().catch((error) => { console.error(error); process.exit(2); });

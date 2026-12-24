import { execFile } from 'child_process';
import mongoose from 'mongoose';
import { afterAll, beforeAll, expect, it } from 'vitest';
import Instructor from '../../models/Instructor';
import Refund from '../../models/Refund';
import { getEarnings, getHistory, reconcile } from '../../services/earningsService';
import { connect, disconnect, insertOrder, newCourse, newId, newStudent, newTutor } from './helpers/database';

let uri: string;
beforeAll(async () => { uri = await connect(); });
afterAll(disconnect);

const paid = async (tutor: string, extra: object = {}) =>
  insertOrder({ studentId: (await newStudent())._id, courseId: await newCourse(tutor), tutorId: tutor, amount: 500, status: 'completed', ...extra });

it('agrees with old orders in every form they were saved in', async () => {
  const tutor = await newTutor(300);
  await paid(tutor); await paid(tutor, { status: 'success' }); await paid(tutor, { status: undefined });
  expect(await reconcile(tutor)).toMatchObject({ storedBalancePaise: 30000, expectedBalancePaise: 30000, differencePaise: 0 });
});

it('explains a balance that a repeated webhook credited twice, and changes nothing', async () => {
  const tutor = await newTutor(200);
  const [studentId, courseId] = [(await newStudent())._id, await newCourse(tutor)];
  const order = { studentId, courseId, tutorId: tutor, amount: 500, status: 'completed', sessionId: 'cs_same' };
  await insertOrder(order); await insertOrder(order);
  const before = await mongoose.connection.collection('orders').find({ tutorId: new mongoose.Types.ObjectId(tutor) }).toArray();

  const report = await reconcile(tutor);
  expect(report).toMatchObject({ storedBalancePaise: 20000, expectedBalancePaise: 10000, differencePaise: 10000 });
  expect(report.repeatedOrders).toEqual([{ orderId: expect.any(String), sharePaise: 10000 }]);
  expect((await getEarnings(tutor)).grossEarningsPaise).toBe(10000);

  expect(await mongoose.connection.collection('orders').find({ tutorId: new mongoose.Types.ObjectId(tutor) }).toArray()).toEqual(before);
  expect((await Instructor.findById(tutor))!.currentBalance).toBe(200);
});

it('counts the old "withdrawals" as simulated, and reports unusable ones', async () => {
  const tutor = await newTutor(60);
  await paid(tutor);
  await Instructor.collection.updateOne({ _id: new mongoose.Types.ObjectId(tutor) }, { $set: {
    transactions: [{ date: new Date(), method: 'Stripe', status: 'completed', amount: 40 }, { date: new Date(), method: 'Stripe', status: 'completed', amount: null }],
  } } as any);
  expect(await getEarnings(tutor)).toMatchObject({ simulatedPayoutsPaise: 4000, availableBalancePaise: 6000 });
  expect(await reconcile(tutor)).toMatchObject({ differencePaise: 0, invalidLegacyPayouts: 1 });
  expect((await getHistory(tutor, 1)).entries.map((entry) => entry.type)).toContain('simulated_payout');
});

it('reports amounts with fractions of a paise', async () => {
  const tutor = await newTutor(100);
  await paid(tutor, { amount: 499.999 });
  expect((await reconcile(tutor)).ordersWithFractionsOfPaise).toHaveLength(1);
});

it('the command lists the problems, exits with 1 and writes nothing', async () => {
  await paid(newId());
  await Refund.create({ _id: 're_unclear', paymentIntentId: 'pi_x', amountPaise: 5, status: 'needs_review', createdAt: new Date() });
  const snapshot = async () => {
    const collections = (await mongoose.connection.db!.collections()).sort((a, b) => a.collectionName.localeCompare(b.collectionName));
    return Promise.all(collections.map(async (c) => [c.collectionName, await c.indexes(), await c.find().toArray()]));
  };
  const before = await snapshot();
  const { code, stdout } = await new Promise<{ code: unknown; stdout: string }>((resolve) =>
    execFile(process.execPath, ['-r', 'ts-node/register/transpile-only', 'scripts/reconcileBalances.ts'], { env: { ...process.env, MONGO_URI: uri } },
      (error, out) => resolve({ code: error?.code ?? 0, stdout: out })));
  expect(code).toBe(1);
  const report = JSON.parse(stdout.slice(stdout.indexOf('{')));
  expect(report).toMatchObject({ checked: 4, refundsToReview: [{ _id: 're_unclear' }] });
  expect(report.different).toHaveLength(1); // the balance credited twice
  expect(report.ordersWithoutInstructor).toHaveLength(1);
  expect(await snapshot()).toEqual(before);
});

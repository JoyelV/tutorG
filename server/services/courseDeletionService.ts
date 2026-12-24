import Course from '../models/Course';
import Orders, { REFUNDED, UNPAID } from '../models/Orders';
import { AppError } from '../utils/AppError';
import { inTransaction } from '../utils/transaction';
import { closeAbandonedCheckouts } from './checkoutService';

/**
 * Deletes a course only while nobody has paid, or is paying, for it. Whether the caller owns the
 * course is checked by `requireCourseOwner`.
 *
 * Starting a checkout changes the course record too. If one starts between the check and the
 * deletion, the two transactions conflict, and this one is run again and finds the new order.
 */
export const deleteCourse = async (courseId: string) => {
  await closeAbandonedCheckouts(courseId);
  return inTransaction(async (tx) => {
    // Also a payment that still has to be refunded, but not one that was.
    const bought = await Orders.exists({ courseId, status: { $nin: [...UNPAID, REFUNDED] } }).session(tx)
      ?? await Course.exists({ _id: courseId, 'students.0': { $exists: true } }).session(tx);
    if (bought) {
      throw new AppError(409, 'This course cannot be deleted, because students have bought it and keep access to it.');
    }
    if (await Orders.exists({ courseId, status: 'pending' }).session(tx)) {
      throw new AppError(409, 'This course cannot be deleted right now, because a student is paying for it. An unfinished payment closes within a day.');
    }
    const course = await Course.findOneAndDelete({ _id: courseId }, { session: tx }).lean();
    if (!course) throw new AppError(404, 'Course not found');
    return course;
  });
};

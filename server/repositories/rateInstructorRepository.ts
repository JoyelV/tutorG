import RateInstructor from '../models/RateInstructor';
import Instructor from '../models/Instructor';
import Orders, { PAID } from '../models/Orders';
import { isDuplicateKey } from '../utils/transaction';

export class RateInstructorRepository {
  async findInstructorById(instructorId: string) {
    return await Instructor.findById(instructorId);
  }

  async isStudentOf(userId: string, instructorId: string) {
    return (await Orders.exists({ studentId: userId, tutorId: instructorId, ...PAID })) !== null;
  }

  async findExistingRating(userId: string, instructorId: string) {
    return await RateInstructor.findOne({ userId, instructorId });
  }

  /** Inserts the rating. Returns false when this (student, instructor) already has one — including
   * when a concurrent request inserted it first (the unique index then rejects this one), so the
   * average can never be inflated by a race. */
  async saveRating(userId: string, instructorId: string, rating: number, comment?: string): Promise<boolean> {
    try {
      await new RateInstructor({ userId, instructorId, rating, comment }).save();
      return true;
    } catch (error) {
      if (isDuplicateKey(error)) return false;
      throw error;
    }
  }

  async getTotalRatings(instructorId: string) {
    return await RateInstructor.find({ instructorId }).exec();
  }

  async updateInstructorRatings(instructorId: string, averageRating: number, numberOfRatings: number) {
    return await Instructor.findByIdAndUpdate(
      instructorId,
      { averageRating, numberOfRatings },
      { new: true }
    );
  }
}

import RateInstructor from '../models/RateInstructor';
import Instructor from '../models/Instructor';
import Orders, { PAID } from '../models/Orders';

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

  async saveRating(userId: string, instructorId: string, rating: number, comment?: string) {
    const newRating = new RateInstructor({
      userId,
      instructorId,
      rating,
      comment,
    });
    return await newRating.save();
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

import User from "../models/Instructor";
import { IInstructor } from "../entities/IInstructor";
import Course from "../models/Course";

export const instructorRepository = {
  async findCoursesByInstructor(instructorId: string) {
    return Course.find({ instructorId });
  },

  async findUserById(userId: string): Promise<IInstructor | null> {
    return User.findById(userId);
  },

  async updateUser(userId: string, updates: Partial<IInstructor>): Promise<IInstructor | null> {
    return User.findByIdAndUpdate(userId, updates, { new: true });
  },

  async getAllInstructors() {
    return User.find().select('username email phone image gender role isBlocked averageRating numberOfRatings');
  },

  async changeTutorStatus(id: string) {
    const instructor = await User.findById(id);
    if (!instructor) throw new Error("Instructor not found");

    return User.findByIdAndUpdate(
      id,
      { isBlocked: !instructor.isBlocked },
      { new: true }
    );
  },

  async updateTutorStatus(tutorId: string, isBlocked: boolean) {
    return User.findByIdAndUpdate(tutorId, { isBlocked }, { new: true });
  },

  async createTutor(tutorData: any) {
    const newTutor = new User(tutorData);
    return newTutor.save();
  },

  async getTopTutors(limit: number) {
    return User.find()
      .sort({ averageRating: -1 })
      .limit(limit)
      .select("username headline areasOfExpertise image averageRating numberOfRatings");
  },
};

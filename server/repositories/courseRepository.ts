import mongoose, { Model, Types } from 'mongoose';
import { ICourse, ICourseProgress } from '../entities/ICourse';
import Category from '../models/Category';
import CourseProgress from '../models/Progress';
import Notifications from '../models/Notification';
import Lessons from '../models/Lesson';
import { CategoryDocument } from '../models/Category';
import { LessonDocument } from '../models/Lesson';
import { INotification } from '../models/Notification';
import Feedback from '../models/Feedback';
import { NOT_DISPUTED, ORDER, PAID } from '../models/Orders';
import { IUser } from '../entities/IUser';
import Certificate, { ICertificate, newCertificateId } from '../models/Certificate';
import { isDuplicateKey } from '../utils/transaction';

// Local helper type for lean() results (plain JS objects)
type Lean<T> = T & Record<string, any>;

// Model imports
const Course: Model<ICourse> = mongoose.model<ICourse>('Course');
const Orders: Model<ORDER> = mongoose.model<ORDER>('Orders');
const Users: Model<IUser> = mongoose.model<IUser>('User');

export class CourseRepository {
  async findCourses(
    query: any,
    sort: any,
    page: number,
    limit: number
  ): Promise<{ courses: ICourse[]; total: number }> {
    const skip = (page - 1) * limit;
    const courses = await Course.find(query)
      .sort(sort)
      .skip(skip)
      .limit(limit)
      .lean()
      .exec();
    const total = await Course.countDocuments(query);
    return { courses: courses as unknown as Lean<ICourse>[], total };
  }

  async isEnrolled(courseId: string, studentId: string): Promise<boolean> {
    return (await Orders.exists({ courseId, studentId, ...PAID, ...NOT_DISPUTED })) !== null;
  }

  async findCourseById(courseId: string): Promise<Lean<ICourse> | null> {
    return (await Course.findById(courseId).lean().exec()) as unknown as Lean<ICourse> | null;
  }

  async findRelatedCourses(
    category: string,
    courseId: string,
    limit: number
  ): Promise<ICourse[]> {
    return (await Course.find({
      category,
      _id: { $ne: courseId },
      status: 'published',
      isApproved: true,
    })
      .limit(limit)
      .lean()
      .exec()) as unknown as Lean<ICourse>[];
  }

  async findRecentlyAddedCourses(): Promise<ICourse[]> {
    return (await Course.find({ status: 'published', isApproved: true })
      .sort({ createdAt: -1 })
      .limit(5)
      .lean()
      .exec()) as unknown as Lean<ICourse>[];
  }

  async findInstructorCourses(instructorId: string): Promise<Lean<ICourse>[]> {
    // Public listing of an instructor's courses: only published AND approved ones, matching the
    // main catalogue filter, so an unapproved course is never listed to the public.
    return (await Course.find({ instructorId, status: 'published', isApproved: true }).lean().exec()) as unknown as Lean<ICourse>[];
  }

  async findAllCourses(
    page: number,
    limit: number
  ): Promise<{ courses: ICourse[]; total: number; allCourses: ICourse[] }> {
    const skip = (page - 1) * limit;
    const courses = await Course.find()
      .skip(skip)
      .limit(limit)
      .lean()
      .exec();
    const allCourses = await Course.find().lean().exec();
    const total = await Course.countDocuments();
    return {
      courses: courses as unknown as Lean<ICourse>[],
      total,
      allCourses: allCourses as unknown as Lean<ICourse>[],
    };
  }

  async updateCourseRating(
    courseId: string,
    userId: string,
    rating: number,
    feedback: string
  ): Promise<ICourse> {
    const session = await mongoose.startSession();
    session.startTransaction();
    try {
      // 1. Create/Update Feedback
      await Feedback.findOneAndUpdate(
        { courseId: new Types.ObjectId(courseId), userId: new Types.ObjectId(userId) },
        { rating, feedback },
        // runValidators: an upsert skips schema validators by default, which let an out-of-range
        // rating through (M-1). The route also validates the request; this is defence in depth.
        { upsert: true, session, runValidators: true }
      );

      // 2. Recalculate Course Stats
      const feedbacks = await Feedback.find({ courseId: new Types.ObjectId(courseId) }).session(session);
      const reviewCount = feedbacks.length;
      const averageRating = reviewCount > 0
        ? feedbacks.reduce((acc, curr) => acc + curr.rating, 0) / reviewCount
        : 0;

      const updatedCourse = await Course.findByIdAndUpdate(
        courseId,
        { averageRating, reviewCount },
        { new: true, session }
      );

      if (!updatedCourse) {
        throw new Error('Course not found');
      }

      await session.commitTransaction();
      return updatedCourse.toObject() as ICourse;
    } catch (error) {
      await session.abortTransaction();
      throw error;
    } finally {
      session.endSession();
    }
  }

  async findCourseWithFeedbacks(courseId: string): Promise<any | null> {
    const course = await Course.findById(courseId).lean().exec();
    if (!course) return null;

    const feedbacks = await Feedback.find({ courseId: new Types.ObjectId(courseId) })
      .populate('userId', 'username image')
      .sort({ createdAt: -1 })
      .lean()
      .exec();

    return {
      ...course,
      ratingsAndFeedback: feedbacks,
    };
  }

  async findIndividualCourse(courseId: string): Promise<Lean<ICourse> | null> {
    return (await Course.findById(courseId).lean().exec()) as Lean<ICourse> | null;
  }

  async findCompletionCertificate(
    courseId: string,
    studentId: string
  ): Promise<{
    course?: ICourse | null;
    studentProgress?: ICourseProgress | null;
    student?: IUser | null;
  }> {
    const course = (await Course.findById(courseId).lean().exec()) as unknown as Lean<ICourse> | null;
    const studentProgress = (await CourseProgress.findOne({
      courseId,
      studentId,
    })
      .lean()
      .exec()) as unknown as ICourseProgress | null;
    const student = (await Users.findById(studentId).lean().exec()) as IUser | null;
    return { course, studentProgress, student };
  }

  async findStudentCourseSummary(studentId: string): Promise<{
    enrolledCourses: ICourse[];
    completedCourses: any[];
    ongoingCourses: any[];
    uniqueTutors: string[];
  }> {
    const enrolledCourses = await Course.find({ students: studentId }).lean().exec() as unknown as Lean<ICourse>[];
    const progress = await CourseProgress.find({ studentId }).lean().exec();
    const completedCourses = progress
      .filter((p) => p.completionDate)
      .map((p) => enrolledCourses.find((c) => c._id.toString() === p.courseId.toString()));
    const ongoingCourses = enrolledCourses.filter(
      (c) => !progress.some((p) => p.courseId.toString() === c._id.toString() && p.completionDate)
    );
    const uniqueTutors = [...new Set(enrolledCourses.map((c) => c.instructorId.toString()))];
    return {
      enrolledCourses: enrolledCourses as unknown as Lean<ICourse>[],
      completedCourses: completedCourses.filter(Boolean) as any[],
      ongoingCourses: ongoingCourses as any[],
      uniqueTutors,
    };
  }

  async findIndividualCourseData(
    courseId: string,
    studentId: string
  ): Promise<{
    course: ICourse | null;
    order: ORDER | null;
    studentProgress: ICourseProgress | null;
    totalLessons: number;
  }> {
    const course = (await Course.findById(courseId).lean().exec()) as Lean<ICourse> | null;
    const order = (await Orders.findOne({ courseId, studentId, ...PAID, ...NOT_DISPUTED }).lean().exec()) as ORDER | null;
    const studentProgress = (await CourseProgress.findOne({
      courseId,
      studentId,
    })
      .lean()
      .exec()) as unknown as ICourseProgress | null;
    const lessons = await Lessons.find({ courseId }).lean().exec() as unknown as Lean<LessonDocument>[];
    const totalLessons = lessons.length;
    return { course, order, studentProgress, totalLessons };
  }

  async findTutorCourses(
    page: number,
    limit: number
  ): Promise<{ courses: ICourse[]; total: number }> {
    const skip = (page - 1) * limit;
    const courses = await Course.find({ status: 'published' })
      .skip(skip)
      .limit(limit)
      .lean()
      .exec();
    const total = await Course.countDocuments({ status: 'published' });
    return { courses: courses as unknown as Lean<ICourse>[], total };
  }

  async findMyTutorCourses(
    instructorId: string,
    page: number,
    limit: number
  ): Promise<{ courses: ICourse[]; total: number }> {
    const skip = (page - 1) * limit;
    const courses = await Course.find({ instructorId })
      .skip(skip)
      .limit(limit)
      .lean()
      .exec();
    const total = await Course.countDocuments({ instructorId });
    return { courses: courses as unknown as Lean<ICourse>[], total };
  }

  async findViewCourse(courseId: string): Promise<Lean<ICourse> | null> {
    return (await Course.findById(courseId).lean().exec()) as Lean<ICourse> | null;
  }

  async createCourse(courseData: Partial<ICourse>): Promise<ICourse> {
    const course = new Course(courseData);
    return (await course.save()).toObject() as ICourse;
  }

  async findCategoryById(categoryId: string): Promise<Lean<CategoryDocument> | null> {
    return (await Category.findById(categoryId).lean().exec()) as Lean<CategoryDocument> | null;
  }

  async updateCourse(courseId: string, courseData: Partial<ICourse>): Promise<Lean<ICourse> | null> {
    return (await Course.findByIdAndUpdate(courseId, courseData, { new: true }).lean().exec()) as Lean<ICourse> | null;
  }

  /**
   * Applies an instructor's content edit. When `review` is set, the course is returned to pending
   * review (unapproved, status 'reviewed') in the SAME atomic update and the change is recorded, so
   * an edit can never leave approved content changed, and a concurrent admin approval cannot be lost.
   */
  async applyCourseEdit(courseId: string, fields: Partial<ICourse>, review: boolean): Promise<Lean<ICourse> | null> {
    const update: Record<string, any> = { $set: { ...fields } };
    if (review) {
      update.$set.isApproved = false;
      update.$set.status = 'reviewed';
      update.$push = { approvalHistory: { action: 'edited_pending_review', at: new Date() } };
    }
    return (await Course.findByIdAndUpdate(courseId, update, { new: true }).lean().exec()) as Lean<ICourse> | null;
  }

  /**
   * A lesson change on a LIVE course returns it to pending review. Atomic and conditional: a course
   * that was only a draft (never approved) is left as a draft.
   */
  async markCoursePendingReview(courseId: string, note: string): Promise<void> {
    await Course.updateOne(
      { _id: courseId, $or: [{ isApproved: true }, { status: 'published' }] },
      { $set: { isApproved: false, status: 'reviewed' }, $push: { approvalHistory: { action: 'edited_pending_review', at: new Date(), note } } },
    );
  }

  async toggleCourseApproval(courseId: string): Promise<ICourse> {
    // Atomic flip with an audit entry, so a concurrent instructor edit cannot be silently lost.
    const course = await Course.findByIdAndUpdate(
      courseId,
      [
        { $set: { isApproved: { $not: ['$isApproved'] } } },
        { $set: { approvalHistory: { $concatArrays: [{ $ifNull: ['$approvalHistory', []] }, [{ action: { $cond: ['$isApproved', 'approved', 'unapproved'] }, at: '$$NOW' }]] } } },
      ],
      { new: true },
    ).lean().exec();
    if (!course) {
      throw new Error('Course not found');
    }
    return course as unknown as ICourse;
  }

  async publishCourse(courseId: string): Promise<ICourse> {
    // Publishing is the admin's approve-and-publish action: it is the only path that marks content
    // approved, so the course goes on sale (ON_SALE needs both status 'published' and isApproved).
    const course = await Course.findByIdAndUpdate(
      courseId,
      { $set: { status: 'published', isApproved: true }, $push: { approvalHistory: { action: 'approved', at: new Date() } } },
      { new: true },
    ).lean().exec();
    if (!course) {
      throw new Error('Course not found');
    }
    return course as unknown as ICourse;
  }

  async rejectCourse(courseId: string): Promise<ICourse> {
    const course = await Course.findByIdAndUpdate(
      courseId,
      { $set: { status: 'rejected', isApproved: false }, $push: { approvalHistory: { action: 'rejected', at: new Date() } } },
      { new: true },
    ).lean().exec();
    if (!course) {
      throw new Error('Course not found');
    }
    return course as unknown as ICourse;
  }

  async createNotification(notificationData: {
    tutorId: string;
    title: string;
    subtitle: string;
    thumbnail: string;
    message: string;
    isRead: boolean;
  }): Promise<INotification> {
    const notification = new Notifications({
      ...notificationData,
      tutorId: new Types.ObjectId(notificationData.tutorId),
    });
    return (await notification.save()).toObject() as INotification;
  }

  async createLesson(lessonData: {
    lessonTitle: string;
    lessonDescription: string;
    lessonVideo?: string;
    lessonPdf?: string;
    courseId: string;
  }): Promise<LessonDocument> {
    const lesson = new Lessons(lessonData);
    return (await lesson.save()).toObject() as LessonDocument;
  }

  async deleteLesson(lessonId: string): Promise<Lean<LessonDocument> | null> {
    return (await Lessons.findByIdAndDelete(lessonId).lean().exec()) as unknown as Lean<LessonDocument> | null;
  }

  async findLessonsByCourseId(courseId: string): Promise<Lean<LessonDocument>[]> {
    return (await Lessons.find({ courseId }).lean().exec()) as unknown as Lean<LessonDocument>[];
  }

  async findLessonById(lessonId: string): Promise<Lean<LessonDocument> | null> {
    return (await Lessons.findById(lessonId).lean().exec()) as unknown as Lean<LessonDocument> | null;
  }

  async updateLesson(
    lessonId: string,
    lessonData: {
      lessonTitle?: string;
      lessonDescription?: string;
      lessonVideo?: string;
      lessonPdf?: string;
    }
  ): Promise<LessonDocument | null> {
    return (await Lessons.findByIdAndUpdate(lessonId, lessonData, { new: true }).lean().exec()) as unknown as Lean<LessonDocument> | null;
  }

  /** True only if the id is a real, current lesson of exactly this course. */
  async lessonBelongsToCourse(lessonId: string, courseId: string): Promise<boolean> {
    return (await Lessons.exists({ _id: lessonId, courseId })) !== null;
  }

  /**
   * Completion computed from the course's CURRENT lessons, so that only real lessons count and a
   * deleted lesson is no longer required. Progress entries that are not (or no longer) lessons of
   * the course are ignored, never inflating the total.
   */
  async courseCompletion(courseId: string, studentId: string): Promise<{ total: number; completed: number; isCompleted: boolean }> {
    const lessons = await Lessons.find({ courseId }).select('_id').lean().exec();
    const courseLessonIds = lessons.map((lesson) => String(lesson._id));
    const progress = await CourseProgress.findOne({ courseId, studentId }).lean().exec();
    const done = new Set(((progress?.completedLessons as Types.ObjectId[] | undefined) ?? []).map((id) => String(id)));
    const completed = courseLessonIds.filter((id) => done.has(id)).length;
    const total = courseLessonIds.length;
    return { total, completed, isCompleted: total > 0 && completed === total };
  }

  /**
   * Records one completed lesson and recomputes completion, server-side. The caller has already
   * checked the lesson belongs to the course. Atomic and idempotent: one row per (course,
   * student) via the unique index, `$addToSet` so a repeat is a no-op, and the completion stamp is
   * written once by the first request to finish the course.
   */
  async updateProgress(
    courseId: string,
    studentId: string,
    completedLesson: string
  ): Promise<{ isCompleted: boolean; progressPercentage: number }> {
    const lessonId = new Types.ObjectId(completedLesson);
    for (let attempt = 0; ; attempt++) {
      try {
        await CourseProgress.updateOne({ courseId, studentId }, { $addToSet: { completedLessons: lessonId } }, { upsert: true });
        break;
      } catch (error) {
        // Two concurrent first-time requests can both try to insert the row; the loser retries
        // against the row the winner created.
        if (isDuplicateKey(error) && attempt < 3) continue;
        throw error;
      }
    }

    const { total, completed, isCompleted } = await this.courseCompletion(courseId, studentId);
    const progressPercentage = total > 0 ? (completed / total) * 100 : 0;

    if (isCompleted) {
      // First writer sets the stamp; a later or concurrent one leaves it unchanged.
      await CourseProgress.updateOne(
        { courseId, studentId, completionDate: { $exists: false } },
        { $set: { completionDate: new Date(), isCompleted: true, progressPercentage: 100 } },
      );
    } else {
      await CourseProgress.updateOne({ courseId, studentId }, { $set: { isCompleted: false, progressPercentage } });
    }
    return { isCompleted, progressPercentage };
  }

  /** Issues the certificate once; a repeat returns the same one (unique on course+student). */
  async issueCertificate(data: {
    courseId: string; studentId: string; studentName: string; courseName: string; instructorName: string;
  }): Promise<ICertificate> {
    const key = { courseId: data.courseId, studentId: data.studentId };
    const existing = await Certificate.findOne(key).lean().exec();
    if (existing) return existing as unknown as ICertificate;
    try {
      const created = await Certificate.create({ ...key, certificateId: newCertificateId(), studentName: data.studentName, courseName: data.courseName, instructorName: data.instructorName });
      return created.toObject() as unknown as ICertificate;
    } catch (error) {
      if (isDuplicateKey(error)) return (await Certificate.findOne(key).lean().exec()) as unknown as ICertificate;
      throw error;
    }
  }

  async findCertificate(certificateId: string): Promise<ICertificate | null> {
    return (await Certificate.findOne({ certificateId }).lean().exec()) as unknown as ICertificate | null;
  }

  async findEnrolledCoursesCount(instructorId: string): Promise<number> {
    const courses = await Course.find({ instructorId }).lean().exec() as unknown as Lean<ICourse>[];
    return courses.reduce((acc, course) => acc + (course.students?.length || 0), 0);
  }

  async findInstructorCoursesCount(instructorId: string): Promise<number> {
    return await Course.countDocuments({ instructorId });
  }

  async findInstructorStudentsCount(instructorId: string): Promise<number> {
    const courses = await Course.find({ instructorId }).lean().exec() as unknown as Lean<ICourse>[];
    const studentIds = new Set(courses.flatMap((course) => course.students?.map((s: Types.ObjectId | string) => s.toString()) || []));
    return studentIds.size;
  }

  async findNotifications(tutorId: string): Promise<Lean<INotification>[]> {
    return (await Notifications.find({ tutorId }).lean().exec()) as unknown as Lean<INotification>[];
  }
}
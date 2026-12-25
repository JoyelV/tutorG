import { CourseRepository } from '../repositories/courseRepository';
import { ICourse, IPopulatedCourseFeedback } from '../entities/ICourse';
import { IUser } from '../entities/IUser';
import { Role } from './accountService';
import mongoose, { Types } from 'mongoose';
import { instructorRepository } from '../repositories/instructorRepository';
import { AppError } from '../utils/AppError';

interface Viewer {
  userId?: string;
  role?: Role;
}

/** The course fields safe to expose on public (unauthenticated) endpoints. Built by allow-list,
 * so internal or private data (the enrolled-student id list, the approval history, the checkout
 * counter) is never returned to the public. The enrolment figure is given as a count only. */
export interface PublicCourse {
  _id: unknown;
  title: string;
  subtitle: string;
  category: string;
  subCategory?: string;
  language?: string;
  level: string;
  duration: number;
  courseFee: number;
  thumbnail: string;
  trailer: string;
  description: string;
  learningPoints: string;
  targetAudience: string;
  requirements: string;
  instructorId: unknown;
  status: string;
  createdAt: Date;
  averageRating: number;
  reviewCount: number;
  isApproved: boolean;
  studentsCount: number;
}

/** Escapes regex metacharacters so a search term is matched literally, never interpreted as a
 * pattern (an unescaped `(` or `[` throws, and a crafted pattern is a search-injection / DoS). */
const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const toPublicCourse = (course: any): PublicCourse => ({
  _id: course._id,
  title: course.title,
  subtitle: course.subtitle,
  category: course.category,
  subCategory: course.subCategory,
  language: course.language,
  level: course.level,
  duration: course.duration,
  courseFee: course.courseFee,
  thumbnail: course.thumbnail,
  trailer: course.trailer,
  description: course.description,
  learningPoints: course.learningPoints,
  targetAudience: course.targetAudience,
  requirements: course.requirements,
  instructorId: course.instructorId,
  status: course.status,
  createdAt: course.createdAt,
  averageRating: course.averageRating ?? 0,
  reviewCount: course.reviewCount ?? 0,
  isApproved: course.isApproved,
  // Enrolment as a count, never the student ids themselves.
  studentsCount: Array.isArray(course.students) ? course.students.length : 0,
});

export class CourseService {
  private courseRepository: CourseRepository;

  constructor() {
    this.courseRepository = new CourseRepository();
  }

  /** Answers 404 rather than 403, so that ids of other instructors' courses cannot be probed. */
  async assertCourseOwner(courseId: string, instructorId: string): Promise<void> {
    const course = mongoose.isValidObjectId(courseId) ? await this.courseRepository.findCourseById(courseId) : null;
    if (!course || course.instructorId.toString() !== instructorId) {
      throw new AppError(404, 'Course not found');
    }
  }

  async assertLessonOwner(lessonId: string, instructorId: string): Promise<void> {
    const lesson = mongoose.isValidObjectId(lessonId) ? await this.courseRepository.findLessonById(lessonId) : null;
    if (!lesson) {
      throw new AppError(404, 'Lesson not found');
    }
    await this.assertCourseOwner(lesson.courseId, instructorId);
  }

  async assertEnrolled(courseId: string, studentId: string): Promise<void> {
    if (!mongoose.isValidObjectId(courseId) || !(await this.courseRepository.isEnrolled(courseId, studentId))) {
      throw new AppError(404, 'You have not purchased this course');
    }
  }

  /** A course the public may see: it is both published and approved. A draft, a rejected course,
   * or one that has gone back to review is NOT publicly visible. */
  private static isPubliclyVisible(course: Pick<ICourse, 'status' | 'isApproved'>): boolean {
    return course.status === 'published' && course.isApproved === true;
  }

  /** Who may see a course that is not publicly visible: the owning instructor, an admin, or a
   * student who already purchased it (so a buyer keeps access after a course returns to review).
   * Everyone else is answered 404, so a private draft cannot be told apart from a nonexistent id. */
  private async canAccessUnlisted(course: ICourse, viewer: Viewer): Promise<boolean> {
    if (!viewer.userId) return false;
    if (viewer.role === 'admin') return true;
    if (viewer.role === 'instructor') return course.instructorId.toString() === viewer.userId;
    if (viewer.role === 'user') return this.courseRepository.isEnrolled(String((course as any)._id), viewer.userId);
    return false;
  }

  /** Loads a course by id and enforces visibility. Anyone not allowed to see it gets 404 — the
   * same answer as for an id that does not exist — so unpublished drafts cannot be probed by id. */
  private async getVisibleCourse(courseId: string, viewer: Viewer): Promise<ICourse> {
    const course = mongoose.isValidObjectId(courseId)
      ? await this.courseRepository.findIndividualCourse(courseId)
      : null;
    if (!course) {
      throw new AppError(404, 'Course not found');
    }
    if (!CourseService.isPubliclyVisible(course) && !(await this.canAccessUnlisted(course, viewer))) {
      throw new AppError(404, 'Course not found');
    }
    return course;
  }

  /** Buyers, the course owner and admins see lesson content. Everyone else sees the outline. */
  private async canViewContent(courseId: string, viewer: Viewer): Promise<boolean> {
    if (!viewer.userId) return false;
    if (viewer.role === 'admin') return true;
    if (viewer.role === 'user') return this.courseRepository.isEnrolled(courseId, viewer.userId);
    const course = await this.courseRepository.findCourseById(courseId);
    return course?.instructorId.toString() === viewer.userId;
  }

  async getCurriculum(courseId: string, viewer: Viewer): Promise<any[]> {
    // A draft's curriculum (even just the outline) must not leak: gate on visibility first, so an
    // unpublished course is 404 for anyone but its owner, an admin, or a student who bought it.
    await this.getVisibleCourse(courseId, viewer);
    const lessons = await this.getLessonsByCourseId(courseId);
    if (await this.canViewContent(courseId, viewer)) return lessons;
    return lessons.map(({ lessonVideo, lessonPdf, ...outline }) => outline);
  }

  async createCourse(courseData: Partial<ICourse>): Promise<ICourse> {
    const { category } = courseData;
    if (!category) {
      throw new Error('Category is required');
    }

    const categoryData = await this.courseRepository.findCategoryById(
      category as string
    );
    if (!categoryData) {
      throw new Error('Category not found');
    }

    const coursePayload = {
      ...courseData,
      category: categoryData.categoryName,
      subCategory: categoryData.subCategories[0]?.name || '',
      thumbnail: courseData.thumbnail || ' ',
      trailer: courseData.trailer || ' ',
    };

    return await this.courseRepository.createCourse(coursePayload);
  }

  async getCourses(
    page: number,
    limit: number,
    searchTerm: string,
    categoryFilter: string,
    sortOption: string
  ): Promise<{
    courses: PublicCourse[];
    total: number;
    totalPages: number;
    currentPage: number;
  }> {
    const query: any = {
      status: 'published',
      isApproved: true,
    };

    if (searchTerm) query.title = new RegExp(escapeRegExp(searchTerm), 'i');
    if (categoryFilter && categoryFilter !== 'All Courses')
      query.category = categoryFilter;

    const sort: any = {};
    if (sortOption === 'Low to High') sort.courseFee = 1;
    if (sortOption === 'High to Low') sort.courseFee = -1;
    if (sortOption === 'Latest') sort.createdAt = -1;
    if (sortOption === 'Popular') sort.averageRating = -1;

    const { courses, total } = await this.courseRepository.findCourses(
      query,
      sort,
      page,
      limit
    );

    return {
      courses: courses.map(toPublicCourse),
      total,
      totalPages: Math.ceil(total / limit),
      currentPage: page,
    };
  }

  async getRelatedCourses(courseId: string): Promise<PublicCourse[]> {
    const course = mongoose.isValidObjectId(courseId)
      ? await this.courseRepository.findCourseById(courseId)
      : null;
    // "Related courses" is a public discovery rail. Only a publicly visible course has one; for an
    // unpublished or nonexistent id the answer is the same 404, so drafts cannot be probed here.
    if (!course || !CourseService.isPubliclyVisible(course)) {
      throw new AppError(404, 'Course not found');
    }

    const related = await this.courseRepository.findRelatedCourses(
      course.category,
      courseId,
      5
    );
    return related.map(toPublicCourse);
  }

  async getRecentlyAddedCourses(): Promise<PublicCourse[]> {
    const courses = await this.courseRepository.findRecentlyAddedCourses();
    return courses.map(toPublicCourse);
  }

  async getInstructorCourses(instructorId: string): Promise<PublicCourse[]> {
    if (!instructorId) {
      throw new Error('Instructor ID is required');
    }
    const courses = await this.courseRepository.findInstructorCourses(instructorId);
    return courses.map(toPublicCourse);
  }

  async getCourseDatas(page: number, limit: number): Promise<{
    courses: ICourse[];
    totalPages: number;
    currentPage: number;
    total: ICourse[];
  }> {
    const { courses, total, allCourses } = await this.courseRepository.findAllCourses(
      page,
      limit
    );
    return {
      courses,
      totalPages: Math.ceil(total / limit),
      currentPage: page,
      total: allCourses,
    };
  }

  async updateCourseRating(
    courseId: string,
    userId: string,
    rating: number,
    feedback: string
  ): Promise<ICourse> {
    if (!mongoose.Types.ObjectId.isValid(courseId)) {
      throw new Error('Invalid course ID format');
    }
    if (!mongoose.Types.ObjectId.isValid(userId)) {
      throw new Error('Invalid user ID format');
    }

    const course = await this.courseRepository.updateCourseRating(
      courseId,
      userId,
      rating,
      feedback
    );
    if (!course) {
      throw new Error('Course not found');
    }
    return course;
  }

  async getCourseWithFeedbacks(courseId: string): Promise<IPopulatedCourseFeedback> {
    const course = mongoose.isValidObjectId(courseId)
      ? await this.courseRepository.findCourseWithFeedbacks(courseId)
      : null;
    // The public reviews page exists only for a publicly visible course; otherwise 404, so a
    // draft's title (or the fact it exists) is not revealed through its feedback endpoint.
    if (!course || !CourseService.isPubliclyVisible(course)) {
      throw new AppError(404, 'Course not found');
    }

    return {
      courseId: course._id as Types.ObjectId,
      courseTitle: course.title,
      feedbacks: course.ratingsAndFeedback.map((feedback: any) => {
        // Built field by field: this is a public page, so a reviewer's email must not slip in.
        const { _id, username, image } = feedback.userId as unknown as IUser;
        return {
          userId: { _id, username, image } as IUser,
          username,
          image,
          rating: feedback.rating,
          feedback: feedback.feedback,
          createdAt: feedback.createdAt,
          updatedAt: feedback.updatedAt,
        };
      }),
    };
  }

  async getInstructorData(instructorId: string): Promise<any> {
    if (!instructorId) {
      throw new Error('User ID is missing');
    }
    const user = await instructorRepository.findUserById(instructorId);
    if (!user) {
      throw new Error('User not found');
    }
    return user;
  }

  /** The fields the public course page shows. The full record holds the email, balances and
   * transactions; none of those is exposed here (email is private contact data, not public). */
  async getPublicInstructorData(instructorId: string) {
    const { _id, username, role, image, averageRating, numberOfRatings } = await this.getInstructorData(instructorId);
    return { _id, username, role, image, averageRating, numberOfRatings };
  }

  /** The public course-detail page. A published, approved course is visible to anyone; an
   * unpublished one only to its owner, an admin or a buyer. Everyone else gets 404, so draft
   * courses cannot be read, or even distinguished from nonexistent ids, by guessing ids. */
  async getIndividualCourse(courseId: string, viewer: Viewer = {}): Promise<PublicCourse> {
    return toPublicCourse(await this.getVisibleCourse(courseId, viewer));
  }

  /**
   * Issues (or re-returns) the completion certificate. Completion is decided here, on the server,
   * from the course's real lessons — never from anything the client sends. The caller must have
   * already checked the student's purchase access (assertEnrolled), which also fails once a
   * chargeback is lost or the order is refunded. Issuance is idempotent, so this never mints a
   * second certificate for the same student and course.
   */
  async getCompletionCertificate(
    courseId: string,
    studentId: string
  ): Promise<{
    certificateId: string;
    courseName: string;
    studentName: string;
    instructorName: string;
    completionDate: string;
  }> {
    const { course, student } = await this.courseRepository.findCompletionCertificate(courseId, studentId);
    if (!course) {
      throw new AppError(404, 'Course not found');
    }
    if (!(await this.courseRepository.courseCompletion(courseId, studentId)).isCompleted) {
      throw new AppError(403, 'You have not completed this course yet');
    }

    const instructor = await instructorRepository.findUserById(course.instructorId.toString());
    const certificate = await this.courseRepository.issueCertificate({
      courseId,
      studentId,
      studentName: student?.username || 'Anonymous',
      courseName: course.title,
      instructorName: instructor?.username || 'TutorG Instructor',
    });

    return {
      certificateId: certificate.certificateId,
      courseName: certificate.courseName,
      studentName: certificate.studentName,
      instructorName: certificate.instructorName,
      completionDate: new Date(certificate.issuedAt).toLocaleDateString('en-GB'),
    };
  }

  /**
   * Public certificate check. Returns only what a certificate already shows in public (the name,
   * course, instructor and date) — never an email or any other private detail. A certificate whose
   * purchase is no longer valid (refunded, or a lost chargeback) reads as revoked.
   */
  async verifyCertificate(certificateId: unknown): Promise<{
    valid: boolean;
    status?: 'valid' | 'revoked';
    certificateId?: string;
    studentName?: string;
    courseName?: string;
    instructorName?: string;
    issuedAt?: Date;
  }> {
    const cert = typeof certificateId === 'string' ? await this.courseRepository.findCertificate(certificateId) : null;
    if (!cert) return { valid: false };
    const stillValid = await this.courseRepository.isEnrolled(String(cert.courseId), String(cert.studentId));
    return {
      valid: stillValid,
      status: stillValid ? 'valid' : 'revoked',
      certificateId: cert.certificateId,
      studentName: cert.studentName,
      courseName: cert.courseName,
      instructorName: cert.instructorName,
      issuedAt: cert.issuedAt,
    };
  }

  async getStudentCourseSummary(studentId: string): Promise<{
    enrolledCourses: any[];
    totalEnrolled: number;
    completedCourses: any[];
    totalCompleted: number;
    ongoingCourses: any[];
    totalOngoing: number;
    uniqueTutors: number;
  }> {
    const { enrolledCourses, completedCourses, ongoingCourses, uniqueTutors } =
      await this.courseRepository.findStudentCourseSummary(studentId);

    return {
      enrolledCourses,
      totalEnrolled: enrolledCourses.length,
      completedCourses,
      totalCompleted: completedCourses.length,
      ongoingCourses,
      totalOngoing: ongoingCourses.length,
      uniqueTutors: uniqueTutors.length,
    };
  }

  async getIndividualCourseData(
    courseId: string,
    studentId: string
  ): Promise<{
    course: ICourse;
    completedLessons: number;
    totalLessons: number;
  }> {
    const { course, order, studentProgress, totalLessons } =
      await this.courseRepository.findIndividualCourseData(courseId, studentId);

    if (!course) {
      throw new Error('Course not found');
    }
    if (!order) {
      throw new Error('You have not purchased this course');
    }

    const completedLessonsCount = studentProgress
      ? studentProgress.completedLessons.length
      : 0;

    return {
      course,
      completedLessons: completedLessonsCount,
      totalLessons,
    };
  }

  async toggleCourseApproval(courseId: string): Promise<ICourse> {
    const course = await this.courseRepository.toggleCourseApproval(courseId);
    if (!course) {
      throw new Error('Course not found');
    }
    return course;
  }

  async getTutorCourses(page: number, limit: number): Promise<{
    courses: ICourse[];
    totalCourses: number;
    totalPages: number;
    currentPage: number;
  }> {
    if (isNaN(page) || isNaN(limit)) {
      throw new Error('Invalid page or limit value');
    }

    const { courses, total } = await this.courseRepository.findTutorCourses(
      page,
      limit
    );

    return {
      courses,
      totalCourses: total,
      totalPages: Math.ceil(total / limit),
      currentPage: page,
    };
  }

  async getMyTutorCourses(
    instructorId: string,
    page: number,
    limit: number
  ): Promise<{
    courses: ICourse[];
    totalCourses: number;
    totalPages: number;
    currentPage: number;
  }> {
    if (isNaN(page) || isNaN(limit)) {
      throw new Error('Invalid page or limit value');
    }

    const { courses, total } = await this.courseRepository.findMyTutorCourses(
      instructorId,
      page,
      limit
    );

    return {
      courses,
      totalCourses: total,
      totalPages: Math.ceil(total / limit),
      currentPage: page,
    };
  }

  async getViewCourse(courseId: string): Promise<ICourse> {
    const course = await this.courseRepository.findViewCourse(courseId);
    if (!course) {
      throw new Error('Course not found');
    }
    return course;
  }

  async addLesson(lessonData: {
    lessonTitle: string;
    lessonDescription: string;
    lessonVideo?: string;
    lessonPdf?: string;
    courseId: string;
  }): Promise<any> {
    if (
      !lessonData.lessonTitle ||
      !lessonData.lessonDescription ||
      !lessonData.courseId
    ) {
      throw new Error('All required fields must be filled');
    }
    const lesson = await this.courseRepository.createLesson(lessonData);
    // New lesson content was not in the approved course, so a live course goes back for review.
    await this.courseRepository.markCoursePendingReview(lessonData.courseId, 'lesson added');
    return lesson;
  }

  async deleteLesson(lessonId: string): Promise<void> {
    const lesson = await this.courseRepository.deleteLesson(lessonId);
    if (!lesson) {
      throw new Error('Lesson not found');
    }
    await this.courseRepository.markCoursePendingReview(lesson.courseId, 'lesson deleted');
  }

  async getLessonsByCourseId(courseId: string): Promise<any[]> {
    const lessons = await this.courseRepository.findLessonsByCourseId(courseId);
    if (!lessons || lessons.length === 0) {
      throw new Error('No lessons found for this course');
    }
    return lessons;
  }

  async getLessonById(lessonId: string): Promise<any> {
    const lesson = await this.courseRepository.findLessonById(lessonId);
    if (!lesson) {
      throw new Error('Lesson not found');
    }
    return lesson;
  }

  async updateLesson(
    lessonId: string,
    lessonData: {
      lessonTitle?: string;
      lessonDescription?: string;
      lessonVideo?: string;
      lessonPdf?: string;
    }
  ): Promise<any> {
    const existingLesson = await this.courseRepository.findLessonById(lessonId);
    if (!existingLesson) {
      throw new Error('Lesson not found');
    }

    if (!lessonData.lessonPdf && existingLesson.lessonPdf) {
      lessonData.lessonPdf = existingLesson.lessonPdf;
    }

    const updatedLesson = await this.courseRepository.updateLesson(
      lessonId,
      lessonData
    );
    if (!updatedLesson) {
      throw new Error('Failed to update lesson');
    }
    // Edited lesson content differs from what was approved, so a live course returns to review.
    await this.courseRepository.markCoursePendingReview(existingLesson.courseId, 'lesson edited');
    return updatedLesson;
  }

  /** Material fields: changing any of these on a live course requires a fresh admin review. */
  private static readonly MATERIAL_FIELDS: (keyof ICourse)[] = [
    'title', 'subtitle', 'description', 'category', 'subCategory', 'level', 'courseFee',
    'language', 'duration', 'requirements', 'learningPoints', 'targetAudience', 'thumbnail', 'trailer',
  ];

  async editCourse(courseId: string, courseData: Partial<ICourse>): Promise<ICourse> {
    const existing = await this.courseRepository.findCourseById(courseId);
    if (!existing) {
      throw new AppError(404, 'Course not found');
    }

    if (courseData.category) {
      const categoryData = await this.courseRepository.findCategoryById(courseData.category);
      if (!categoryData) {
        throw new Error(`Category '${courseData.category}' not found`);
      }
      courseData = {
        ...courseData,
        category: categoryData.categoryName,
        subCategory: categoryData.subCategories[0]?.name || '',
      };
    }

    // Only a real change to a material field matters: a save that changes nothing must not drag a
    // live course pointlessly back into review.
    const changed = CourseService.MATERIAL_FIELDS.some(
      (key) => courseData[key] !== undefined && String(courseData[key]) !== String((existing as any)[key] ?? ''),
    );
    // An approved or published course whose content changed must be approved again before sale.
    const review = changed && (existing.isApproved || existing.status === 'published');

    const updatedCourse = await this.courseRepository.applyCourseEdit(courseId, courseData, review);
    if (!updatedCourse) {
      throw new AppError(404, 'Course not found');
    }
    return updatedCourse;
  }

  async publishCourse(courseId: string): Promise<ICourse> {
    const course = await this.courseRepository.publishCourse(courseId);
    if (!course) {
      throw new Error('Course not found');
    }

    await this.courseRepository.createNotification({
      tutorId: course.instructorId.toString(),
      title: course.title,
      subtitle: course.subtitle,
      thumbnail: course.thumbnail,
      message: `Your course "${course.title}" has been successfully published.`,
      isRead: false,
    });

    return course;
  }

  async rejectCourse(courseId: string): Promise<ICourse> {
    const course = await this.courseRepository.rejectCourse(courseId);
    if (!course) {
      throw new Error('Course not found');
    }
    return course;
  }

  async updateProgress(
    courseId: string,
    studentId: string,
    completedLesson: string,
    videoSource: string
  ): Promise<{ message: string; progressPercentage?: number }> {
    const course = await this.courseRepository.findCourseById(courseId);
    if (!course) {
      throw new Error('Course not found');
    }

    if (videoSource && videoSource === course.trailer) {
      return { message: 'Trailer viewed successfully' };
    }

    // Only a real, current lesson of THIS course may count towards completion. This rejects
    // fabricated ids, ids of a deleted lesson, and lessons belonging to another course, so
    // completion (and therefore a certificate) can never be reached with made-up progress.
    if (!mongoose.isValidObjectId(completedLesson) || !(await this.courseRepository.lessonBelongsToCourse(completedLesson, courseId))) {
      throw new AppError(400, 'That lesson is not part of this course');
    }

    const progress = await this.courseRepository.updateProgress(
      courseId,
      studentId,
      completedLesson
    );

    return {
      message: progress.isCompleted
        ? 'Course completed successfully!'
        : 'Progress updated successfully',
      progressPercentage: progress.progressPercentage,
    };
  }

  async getEnrolledCoursesCount(instructorId: string): Promise<number> {
    return await this.courseRepository.findEnrolledCoursesCount(instructorId);
  }

  async getMyCoursesCount(instructorId: string): Promise<number> {
    return await this.courseRepository.findInstructorCoursesCount(instructorId);
  }

  async getMyStudentsCount(instructorId: string): Promise<number> {
    return await this.courseRepository.findInstructorStudentsCount(instructorId);
  }

  async getNotifications(tutorId: string): Promise<any[]> {
    return await this.courseRepository.findNotifications(tutorId);
  }
}
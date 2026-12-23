import { CourseService } from '../services/courseService';
import { asyncHandler } from '../utils/asyncHandler';
import { AuthenticatedRequest } from '../utils/VerifyToken';

const courseService = new CourseService();

// Both run after verifyToken and requireRole('instructor').

/** The course comes from the URL, or from the body when a lesson is being added. */
export const requireCourseOwner = asyncHandler(async (req: AuthenticatedRequest, _res: unknown, next: () => void) => {
  await courseService.assertCourseOwner(req.params.courseId ?? req.body.courseId, req.userId!);
  next();
});

export const requireLessonOwner = asyncHandler(async (req: AuthenticatedRequest, _res: unknown, next: () => void) => {
  await courseService.assertLessonOwner(req.params.lessonId, req.userId!);
  next();
});

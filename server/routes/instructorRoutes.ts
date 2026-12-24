import { Router } from 'express';
import {
    fetchUserProfile,
    editUserProfile,
    uploadImage,
    getStripePayment,
}
    from '../controllers/instructorController';
import { authController, changePassword, confirmEmailChange, logout, requestEmailChange } from '../controllers/authController';
import { uploadSingleImage } from '../config/multerConfig';
import { addLesson, createCourse, deleteCourse, deleteLesson, editCourse, getEnrolledMyCourses, getMyCourses, getMyStudents, getMyTutorCourses, getViewChapter, getViewChapters, getViewCourses, updateChapter } from '../controllers/courseController';
import { createSimulatedPayout, getEarningDetails, getEarningHistory, getMyEarnings } from '../controllers/earningsController';
import { getMyMessages, getStudentsByInstructor, getStudentsChat } from '../controllers/userController';
import { requireRole, verifyToken } from '../utils/VerifyToken';
import { getCategories } from '../controllers/categoryController';
import { QuizController } from '../controllers/quizController'
import { limitByIp } from '../middlewares/rateLimiter';
import { HOUR, MINUTE } from '../services/attemptLimiter';
import { requireCourseOwner, requireLessonOwner } from '../middlewares/requireOwnership';
import { validate } from '../middlewares/validate';
import { addLessonSchema, createCourseSchema, updateCourseSchema } from '../validations/courseSchema';
import { forgotPasswordSchema, loginSchema, resetPasswordSchema } from '../validations/authSchema';
import { simulatedPayoutSchema } from '../validations/payoutSchema';
import { changeEmailSchema, confirmEmailSchema, updateInstructorProfileSchema, updatePasswordSchema } from '../validations/userSchema';

const router = Router();
const auth = authController('instructor');
const quizController = new QuizController();

/**
 * @swagger
 * tags:
 *   name: Instructor
 *   description: Instructor specific operations and statistics
 */

// AUTHENTICATION
router.post('/login', validate(loginSchema), auth.login);
router.post('/forgot-password', limitByIp('mail', 20, HOUR), validate(forgotPasswordSchema), auth.forgotPassword);
router.post('/reset-password', limitByIp('reset-password', 20, 15 * MINUTE), validate(resetPasswordSchema), auth.resetPassword);
router.post('/logout', verifyToken, logout);

router.get('/categories', getCategories);

// Everything below is for instructors only, including routes added later.
router.use(verifyToken, requireRole('instructor'));

//PROFILE MANAGEMENT
router.get('/profile', fetchUserProfile);
router.put('/profile', validate(updateInstructorProfileSchema), editUserProfile);
router.put('/profile/password', validate(updatePasswordSchema), changePassword);
router.post('/profile/email', validate(changeEmailSchema), requestEmailChange);
router.post('/profile/email/confirm', validate(confirmEmailSchema), confirmEmailChange);
router.put('/profile/image', uploadSingleImage('image'), uploadImage);

//CHAT MANANGEMENT
router.get('/messages', getMyMessages);

//COURSE MANAGEMENT
router.get('/courses', getMyTutorCourses);
router.post("/courses", validate(createCourseSchema), createCourse);
router.get('/courses/:courseId', requireCourseOwner, getViewCourses);
router.put("/courses/:courseId", requireCourseOwner, validate(updateCourseSchema), editCourse);
router.delete("/courses/:courseId", requireCourseOwner, deleteCourse);

//LESSON MANAGEMENT
router.get('/courses/:courseId/lessons', requireCourseOwner, getViewChapters);
router.post('/lessons', validate(addLessonSchema), requireCourseOwner, addLesson);
router.get('/lessons/:lessonId', requireLessonOwner, getViewChapter);
router.put('/lessons/:lessonId', requireLessonOwner, updateChapter);
router.delete('/lessons/:lessonId', requireLessonOwner, deleteLesson);
router.post('/quizzes/:courseId', requireCourseOwner, quizController.addQuiz);
router.get('/quizzes/:courseId', requireCourseOwner, quizController.getQuizzesByCourse);
router.get('/quizzes/:courseId/:quizId', requireCourseOwner, quizController.getQuizById);
router.put('/quizzes/:courseId/:quizId', requireCourseOwner, quizController.updateQuiz);
router.delete('/quizzes/:courseId/:quizId', requireCourseOwner, quizController.deleteQuiz);

//STUDENT LIST
router.get('/students', getStudentsByInstructor);
router.get('/students-chat', getStudentsChat);
//STATS & FINANCE
router.get('/stats/courses-published', getEnrolledMyCourses);
router.get('/stats/courses-total', getMyCourses);
router.get('/stats/students-total', getMyStudents);
/**
 * @swagger
 * /api/instructor/stats/earnings-total:
 *   get:
 *     summary: Get instructor's total earnings
 *     tags: [Instructor]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Total earnings amount
 */
router.get('/stats/earnings-total', getMyEarnings);

/**
 * @swagger
 * /api/instructor/earnings/details:
 *   get:
 *     summary: Gross and net earnings, refunds, simulated payouts and available balance, in paise
 *     tags: [Instructor]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Earning details and balance
 */
router.get('/earnings/details', getEarningDetails);

router.get('/earnings/history', getEarningHistory);

/**
 * @swagger
 * /api/instructor/payouts/simulated:
 *   post:
 *     summary: Record a simulated payout. It lowers the available balance; no money is sent.
 *     tags: [Instructor]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties: { amount: { type: string, example: "150.00" }, requestId: { type: string, format: uuid } }
 *     responses:
 *       201:
 *         description: Simulated payout recorded
 *       409:
 *         description: The amount is more than the available balance
 */
router.post('/payouts/simulated', validate(simulatedPayoutSchema), createSimulatedPayout);

/**
 * @swagger
 * /api/instructor/create-checkout-session:
 *   post:
 *     summary: Real bank payout (not supported)
 *     tags: [Instructor]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties: { amount: { type: number } }
 *     responses:
 *       503:
 *         description: Real payouts are not supported
 */
router.post('/create-checkout-session', getStripePayment);

export default router;

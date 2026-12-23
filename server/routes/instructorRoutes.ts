import { Router } from 'express';
import {
    login,
    sendOtp,
    resetPassword,
    fetchUserProfile,
    verifyPasswordOtp,
    resendOtp,
    editUserProfile,
    editPassword,
    uploadImage,
    getStripePayment,
    logout
}
    from '../controllers/instructorController';
import upload from '../config/multerConfig';
import { addLesson, createCourse, deleteCourse, deleteLesson, editCourse, getEarningDetails, getEnrolledMyCourses, getMyCourses, getMyEarnings, getMyStudents, getMyTutorCourses, getViewChapter, getViewChapters, getViewCourses, getWithdrawalHistory, updateChapter } from '../controllers/courseController';
import { getMyMessages, getStudentsByInstructor, getStudentsChat } from '../controllers/userController';
import { requireRole, verifyToken } from '../utils/VerifyToken';
import { getCategories } from '../controllers/categoryController';
import { QuizController } from '../controllers/quizController'
import { authRateLimiter } from '../middlewares/rateLimiter';
import { requireCourseOwner, requireLessonOwner } from '../middlewares/requireOwnership';
import { validate } from '../middlewares/validate';
import { addLessonSchema, createCourseSchema, updateCourseSchema } from '../validations/courseSchema';
import { loginSchema, otpSchema, resetPasswordSchema } from '../validations/authSchema';
import { updateInstructorProfileSchema, updatePasswordSchema } from '../validations/userSchema';

const router = Router();
const quizController = new QuizController();

/**
 * @swagger
 * tags:
 *   name: Instructor
 *   description: Instructor specific operations and statistics
 */

// AUTHENTICATION
router.post('/login', authRateLimiter, validate(loginSchema), login);
router.post('/logout', verifyToken, logout);
router.post('/send-otp', authRateLimiter, sendOtp);
router.post('/resend-otp', authRateLimiter, resendOtp);
router.post('/verify-otp', authRateLimiter, validate(otpSchema), verifyPasswordOtp);
router.post('/reset-password', authRateLimiter, validate(resetPasswordSchema), resetPassword);

router.get('/categories', getCategories);

// Everything below is for instructors only, including routes added later.
router.use(verifyToken, requireRole('instructor'));

//PROFILE MANAGEMENT
router.get('/profile', fetchUserProfile);
router.put('/profile', validate(updateInstructorProfileSchema), editUserProfile);
router.put('/profile/password', validate(updatePasswordSchema), editPassword);
router.put('/profile/image', upload.single('image'), uploadImage);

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
 *     summary: Get detailed earning breakdown
 *     tags: [Instructor]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Earning details and balance
 */
router.get('/earnings/details', getEarningDetails);

router.get('/withdrawals', getWithdrawalHistory);

/**
 * @swagger
 * /api/instructor/create-checkout-session:
 *   post:
 *     summary: Withdraw earnings (temporarily disabled)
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
 *         description: Withdrawals are temporarily unavailable
 */
router.post('/create-checkout-session', getStripePayment);

export default router;

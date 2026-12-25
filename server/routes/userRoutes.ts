import { Router } from 'express';
import { fetchUserProfile, uploadImage, editUserProfile, getMyMessages, getStatsCounts } from '../controllers/userController';
import { authController, changePassword, confirmEmailChange, googleSignIn, logout, register, requestEmailChange, verifyRegistration } from '../controllers/authController';
import { getZegoToken } from '../controllers/videoCallController';
import { uploadSingleImage } from '../config/multerConfig';
import { downloadCertificate, getCompletionCertificate, getCourses, getCurriculum, getCourseWithFeedbacks, getIndividualCourseData, getIndividualCourses, getInstructorCourses, getNotifications, getPublicInstructorData, getRecentlyAddedCourses, getRelatedCourses, getStudentCourseSummary, updateCourseRating, updateProgress, verifyCertificate } from '../controllers/courseController';
import { addToCart, getCartItems, removeCartItem } from '../controllers/cartController';
import { addToWishlist, getWishlistItems, removeWishlistItem } from '../controllers/wishlistController';
import { stripePayment } from '../controllers/paymentController';
import { OrderController } from "../controllers/orderController";
import { identifyCaller, requireRole, verifyToken } from '../utils/VerifyToken';
import { addInstructorRating, getInstructorById, getInstructorFeedback, getMyTutors, getTopTutors } from '../controllers/instructorController';
import { QuizController } from '../controllers/quizController'
import { getCategories } from '../controllers/categoryController';
import { validate } from '../middlewares/validate';
import { checkoutSchema } from '../validations/checkoutSchema';
import { quizAttemptSchema } from '../validations/quizSchema';
import { courseRatingSchema } from '../validations/courseSchema';
import { forgotPasswordSchema, googleLoginSchema, loginSchema, registerSchema, resetPasswordSchema, verifyRegistrationSchema } from '../validations/authSchema';
import { changeEmailSchema, confirmEmailSchema, updatePasswordSchema, updateProfileSchema } from '../validations/userSchema';
import { limitByIp } from '../middlewares/rateLimiter';
import { HOUR, MINUTE } from '../services/attemptLimiter';

const router = Router();
const auth = authController('user');
const orderController = new OrderController();
const quizController = new QuizController();
const student = [verifyToken, requireRole('user')];

/**
 * @swagger
 * tags:
 *   name: Authentication
 *   description: User authentication and password management
 */

/**
 * @swagger
 * /api/user/register:
 *   post:
 *     summary: Register a new student
 *     tags: [Authentication]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [username, email, password]
 *             properties:
 *               username: { type: string }
 *               email: { type: string, format: email }
 *               password: { type: string, format: password }
 *     responses:
 *       200:
 *         description: An email was sent. Returns the registrationId to send back with the code.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ApiResponse' }
 */
router.post('/register', limitByIp('mail', 20, HOUR), validate(registerSchema), register);

/**
 * @swagger
 * /api/user/verify-registerotp:
 *   post:
 *     summary: Verify OTP for registration
 *     tags: [Authentication]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [registrationId, otp]
 *             properties:
 *               registrationId: { type: string }
 *               otp: { type: string }
 *     responses:
 *       201:
 *         description: User registered successfully
 */
router.post('/verify-registerotp', limitByIp('verify-registration', 30, 15 * MINUTE), validate(verifyRegistrationSchema), verifyRegistration);

/**
 * @swagger
 * /api/user/login:
 *   post:
 *     summary: Login as a student
 *     tags: [Authentication]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, password]
 *             properties:
 *               email: { type: string }
 *               password: { type: string }
 *     responses:
 *       200:
 *         description: Login successful
 */
router.post('/login', validate(loginSchema), auth.login);
router.post('/forgot-password', limitByIp('mail', 20, HOUR), validate(forgotPasswordSchema), auth.forgotPassword);
router.post('/reset-password', limitByIp('reset-password', 20, 15 * MINUTE), validate(resetPasswordSchema), auth.resetPassword);
router.post('/google-login', limitByIp('google-login', 30, 15 * MINUTE), validate(googleLoginSchema), googleSignIn);

/**
 * @swagger
 * /api/user/logout:
 *   post:
 *     summary: Logout user
 *     tags: [Authentication]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Logout successful
 */
router.post('/logout', verifyToken, logout);

/**
 * @swagger
 * tags:
 *   name: Profile
 *   description: User profile and password management
 */

/**
 * @swagger
 * /api/user/profile:
 *   get:
 *     summary: Get user profile
 *     tags: [Profile]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Profile data
 */
router.get('/profile', student, fetchUserProfile);
router.put('/profile', student, validate(updateProfileSchema), editUserProfile);
router.put('/profile/password', student, validate(updatePasswordSchema), changePassword);
router.post('/profile/email', student, validate(changeEmailSchema), requestEmailChange);
router.post('/profile/email/confirm', student, validate(confirmEmailSchema), confirmEmailChange);
router.put('/profile/image', student, uploadSingleImage('image'), uploadImage);
router.get('/my-tutors', student, getMyTutors);

//Home page
router.get('/top-tutors', getTopTutors);
router.get('/stats', getStatsCounts);

//InstructorProfile Display
router.get('/instructors/:instructorId', getInstructorById);
router.get('/course-instructors/:instructorId', getInstructorCourses);
router.get('/instructor-feedback/:instructorId', getInstructorFeedback);

//CHAT MANAGEMENT
router.get('/messages', student, getMyMessages);

/**
 * @swagger
 * tags:
 *   name: Courses
 *   description: Course browsing and enrollment
 */

/**
 * @swagger
 * /api/user/courses:
 *   get:
 *     summary: Get all courses
 *     tags: [Courses]
 *     responses:
 *       200:
 *         description: List of courses
 */
router.get('/courses', getCourses);
router.get('/related/:courseId', getRelatedCourses);
router.get('/courses/recent', getRecentlyAddedCourses);
router.get('/categories', getCategories);
router.get('/courses/:courseId', identifyCaller, getIndividualCourses);
router.get('/view-lessons/:courseId', identifyCaller, getCurriculum);
router.get('/dashboard/course-stats', student, getStudentCourseSummary);
router.get('/courses-enrolled/:courseId', student, getIndividualCourseData);
router.get('/courses-complete/:courseId', student, getCompletionCertificate);

/**
 * @swagger
 * /api/user/courses/download-certificate/{courseId}:
 *   get:
 *     summary: Download course completion certificate as PDF
 *     tags: [Courses]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: courseId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: PDF certificate file
 *         content:
 *           application/pdf:
 *             schema:
 *               type: string
 *               format: binary
 */
router.get('/courses/download-certificate/:courseId', student, downloadCertificate);

/**
 * @swagger
 * /api/user/certificates/verify/{certificateId}:
 *   get:
 *     summary: Publicly verify a completion certificate (no private data exposed)
 *     tags: [Certificates]
 *     parameters:
 *       - in: path
 *         name: certificateId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: The certificate is valid }
 *       404: { description: No such certificate, or it has been revoked }
 */
router.get('/certificates/verify/:certificateId', verifyCertificate);

router.patch('/rating/:courseId', student, validate(courseRatingSchema), updateCourseRating);
router.get('/feedbacks/:courseId', getCourseWithFeedbacks);
router.get('/instructorData/:instructorId', getPublicInstructorData);
router.get('/quizzes/:courseId', student, quizController.getQuizzesForStudent);
router.post('/quizzes/attempt', student, validate(quizAttemptSchema), quizController.submitQuiz);
router.put('/progress/:id', student, updateProgress);
router.get('/notifications', verifyToken, getNotifications);
router.put('/instructorRating/:instructorId', student, addInstructorRating);
router.get('/video-call/token', verifyToken, requireRole('user', 'instructor'), getZegoToken);

/**
 * @swagger
 * tags:
 *   name: Cart
 *   description: Student shopping cart management
 */

/**
 * @swagger
 * /api/user/cart:
 *   get:
 *     summary: Get cart items
 *     tags: [Cart]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Cart details
 *   post:
 *     summary: Add course to cart
 *     tags: [Cart]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties: { courseId: { type: string } }
 *     responses:
 *       201:
 *         description: Course added to cart
 */
router.get('/cart', student, getCartItems);
router.post('/cart', student, addToCart);
router.delete("/cart/:cartItemId", student, removeCartItem);

//WISHLIST MANAGEMENT
router.get("/wishlist", student, getWishlistItems);
router.post("/wishlist", student, addToWishlist);
router.delete("/wishlist/:wishlistItemId", student, removeWishlistItem);

//CHECKOUT
router.post('/stripepayment', student, validate(checkoutSchema), stripePayment);

//ORDER MANAGEMENT
router.get('/orders', student, orderController.getUserOrders.bind(orderController));
router.get('/purchase-history', student, orderController.getEnrolledOrders.bind(orderController));
router.get("/getorders", student, orderController.getOrdersBySessionId.bind(orderController));

export default router;
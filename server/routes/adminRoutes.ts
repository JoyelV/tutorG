import { Router } from 'express';
import {
  login,
  sendOtp,
  resetPassword,
  verifyPasswordOtp,
  fetchUserProfile,
  editUserProfile,
  editPassword,
  uploadImage,
  getAllUsers,
  getAllInstructors,
  getAnalytics,
  getRevenueAnalytics,
  getCategoryDistribution,
  getTopCourses,
}
  from '../controllers/adminController';
import upload from '../config/multerConfig';
import { toggleUserStatus } from '../controllers/userController';
import { addTutors, toggleTutorStatus } from '../controllers/instructorController';
import { deleteCategory, getCategoriesPagination, saveCategory, updateCategory } from '../controllers/categoryController';
import { courseStatus, getCourseDatas, getInstructorData, getViewCourses, publishCourse, rejectCourse } from '../controllers/courseController';
import { addReview, getReviews } from '../controllers/reviewController';
import { requireRole, verifyToken } from '../utils/VerifyToken';
import { validate } from '../middlewares/validate';
import { updateAdminProfileSchema } from '../validations/userSchema';
import { OrderController } from "../controllers/orderController";

const router = Router();
const orderController = new OrderController();

// AUTHENTICATION
router.post('/login', login);
router.post('/send-otp', sendOtp);
router.post('/verify-otp', verifyPasswordOtp);
router.post('/reset-password', resetPassword);

// Everything below is for admins only, including routes added later.
router.use(verifyToken, requireRole('admin'));

//PROFILE MANAGEMENT
router.get('/profile', fetchUserProfile);
router.put('/profile', validate(updateAdminProfileSchema), editUserProfile);
router.put('/profile/password', editPassword);
router.put('/profile/image', upload.single('image'), uploadImage);

//Student,QA & Tutor Management
router.get('/users', getAllUsers);
router.get('/instructors', getAllInstructors);
router.patch('/users/:userId', toggleUserStatus);
router.patch('/instructors/:tutorId', toggleTutorStatus);
router.post('/add-tutor', upload.single('image'), addTutors);

//Category Management
router.get('/categories', getCategoriesPagination);
router.post('/categories', saveCategory);
router.put('/categories/:id', updateCategory);
router.patch('/categories/block/:id', deleteCategory);

//Course Management
router.patch('/courses/:courseId/status', courseStatus);
router.get('/courses/stats', getCourseDatas);
router.get('/courses/:courseId', getViewCourses);
router.patch('/courses/:courseId/publish', publishCourse);
router.patch('/courses/:courseId/reject', rejectCourse);
router.post('/courses/:courseId/reviews', addReview);
router.get('/courses/:courseId/reviews', getReviews);
router.get('/instructors/:instructorId/profile', getInstructorData);

//Order Management
router.get("/orders", orderController.getOrders.bind(orderController));
router.get("/orders/:orderId", orderController.getOrderDetail.bind(orderController));

//Analytics Management
router.get('/analytics/dashboard-stats', getAnalytics);
router.get('/analytics/revenue-analytics', getRevenueAnalytics);
router.get('/analytics/category-distribution', getCategoryDistribution);
router.get('/analytics/top-courses', getTopCourses);

export default router;

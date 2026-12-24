import { Request, Response } from "express";
import {
  getUserProfileService,
  updateUserProfile,
  uploadUserImage,
  getDashboardData,
  getRevenueData,
  getCategoryData,
  getTopSellingCourses,
} from "../services/adminService";
import { userRepository } from "../repositories/userRepository";
import { instructorRepository } from "../repositories/instructorRepository";
import { AuthenticatedRequest } from "../utils/VerifyToken";
import { asyncHandler } from "../utils/asyncHandler";
import { AppError } from "../utils/AppError";
import { ApiResponse } from "../utils/ApiResponse";

/* =========================
   GET ALL USERS
========================= */
export const getAllUsers = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const users = await userRepository.getAllUsers();
  res.status(200).json(new ApiResponse(200, users));
});

/* =========================
   GET ALL INSTRUCTORS
========================= */
export const getAllInstructors = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const instructors = await instructorRepository.getAllInstructors();
  res.status(200).json(new ApiResponse(200, instructors));
});

/* =========================
   FETCH PROFILE
========================= */
export const fetchUserProfile = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const userId = req.userId;
  if (!userId) {
    throw new AppError(400, "User ID missing");
  }
  const user = await getUserProfileService(userId);
  res.status(200).json(new ApiResponse(200, user));
});

/* =========================
   UPDATE PROFILE
========================= */
export const editUserProfile = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const userId = req.userId;
  const updates = req.body;
  if (!userId) {
    throw new AppError(400, "User ID missing");
  }
  const updatedUser = await updateUserProfile(userId, updates);
  res.status(200).json(new ApiResponse(200, updatedUser, "Profile updated successfully"));
});

/* =========================
   UPLOAD PROFILE IMAGE
========================= */
export const uploadImage = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const userId = req.userId;
  if (!req.file) {
    throw new AppError(400, "No file uploaded");
  }
  if (!userId) {
    throw new AppError(400, "User ID missing");
  }

  const imageUrl = (req.file as any).path;
  const updatedUser = await uploadUserImage(userId, imageUrl);
  res.status(200).json(new ApiResponse(200, { imageUrl, user: updatedUser }, "Image upload successful"));
});

/* =========================
   ANALYTICS CONTROLLERS
========================= */

export const getAnalytics = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const stats = await getDashboardData();
  res.status(200).json(new ApiResponse(200, stats, "Dashboard stats fetched successfully"));
});

export const getRevenueAnalytics = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const revenueData = await getRevenueData();
  res.status(200).json(new ApiResponse(200, revenueData, "Revenue analytics fetched successfully"));
});

export const getCategoryDistribution = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const categoryData = await getCategoryData();
  res.status(200).json(new ApiResponse(200, categoryData, "Category distribution fetched successfully"));
});

export const getTopCourses = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const courses = await getTopSellingCourses();
  res.status(200).json(new ApiResponse(200, courses, "Top selling courses fetched successfully"));
});

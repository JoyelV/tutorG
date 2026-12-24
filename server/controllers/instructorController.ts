import { Request, Response } from 'express';
import { updateUserProfile, uploadUserImage, getUserProfileService, addTutorService, getTopTutorsService, getInstructorByIdService, toggleTutorStatusService } from '../services/instructorService';
import { endAllSessions } from '../services/sessionService';
import { AuthenticatedRequest } from '../utils/VerifyToken';
import { OrderService } from '../services/orderService';
import { RateInstructorService } from '../services/rateInstructorService';
import { FeedbackService } from '../services/feedbackService';
import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../utils/AppError';
import { ApiResponse } from '../utils/ApiResponse';
import { logger } from '../utils/logger';

export const fetchUserProfile = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const userId = req.userId;

  if (!userId) {
    throw new AppError(400, 'User ID is missing in the request');
  }

  const user = await getUserProfileService(userId);
  res.status(200).json(new ApiResponse(200, user, 'User profile fetched successfully'));
});

export const editUserProfile = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const userId = req.userId;
  const updates = req.body;

  if (!userId) {
    throw new AppError(400, 'User ID is missing in the request');
  }

  const updatedUser = await updateUserProfile(userId, updates);
  res.status(200).json(new ApiResponse(200, updatedUser, 'User profile updated successfully'));
});

export const uploadImage = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const userId = req.userId;

  if (!req.file) {
    throw new AppError(400, 'No file uploaded');
  }
  const imageUrl = (req.file as any).path;

  if (!userId) {
    throw new AppError(400, 'User ID is missing');
  }

  const updatedUser = await uploadUserImage(userId, imageUrl);
  res.status(200).json(new ApiResponse(200, { imageUrl, user: updatedUser }, 'Image uploaded successfully'));
});

export const toggleTutorStatus = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { tutorId } = req.params;
  const { isBlocked } = req.body;

  if (!tutorId) {
    throw new AppError(400, 'Tutor ID is required');
  }

  const updatedUser = await toggleTutorStatusService(tutorId, isBlocked);
  if (isBlocked) await endAllSessions(tutorId);
  res.status(200).json(new ApiResponse(200, updatedUser, 'Tutor status updated successfully'));
});

export const addTutors = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const tutor = await addTutorService(req.body, req.file);
  res.status(201).json(new ApiResponse(201, tutor, 'Tutor added successfully!'));
});

const orderService = new OrderService();

export const getMyTutors = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const studentId = req.userId;
  if (!studentId) {
    throw new AppError(400, 'User ID is missing');
  }
  const tutors = await orderService.getMyTutorsService(studentId);
  res.status(200).json(new ApiResponse(200, tutors, 'Tutors fetched successfully'));
});

export const getTopTutors = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const instructors = await getTopTutorsService();
  res.status(200).json(new ApiResponse(200, instructors, 'Top tutors fetched successfully'));
});

/**
 * TutorG cannot send money to a bank account. The previous version opened a Stripe Checkout
 * session here, which charged the instructor's card instead of paying them.
 */
export const getStripePayment = asyncHandler(async (_req: AuthenticatedRequest, _res: Response): Promise<void> => {
  throw new AppError(503, 'Real payouts are not supported');
});

const rateInstructorService = new RateInstructorService();

export const addInstructorRating = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const { rating, comment } = req.body;
  const { instructorId } = req.params;
  const userId = req.userId;

  if (!userId) {
    throw new AppError(400, 'User ID is missing');
  }
  if (!instructorId) {
    throw new AppError(400, 'Instructor ID is missing');
  }
  if (!rating) {
    throw new AppError(400, 'Rating is required');
  }

  const response = await rateInstructorService.addInstructorRatingService(userId, instructorId, rating, comment);
  res.status(201).json(new ApiResponse(201, null, response.message));
});

export const getInstructorById = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const { instructorId } = req.params;
  if (!instructorId) {
    throw new AppError(400, 'Instructor ID is missing');
  }
  const instructorData = await getInstructorByIdService(instructorId);
  res.status(200).json(new ApiResponse(200, instructorData, 'Instructor data fetched successfully'));
});

const feedbackService = new FeedbackService();

export const getInstructorFeedback = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { instructorId } = req.params;
  if (!instructorId) {
    throw new AppError(400, 'Instructor ID is missing');
  }
  const feedback = await feedbackService.getInstructorFeedback(instructorId);
  res.status(200).json(new ApiResponse(200, feedback, 'Instructor feedback fetched successfully'));
});
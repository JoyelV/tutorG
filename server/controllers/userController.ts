import { Request, Response } from 'express';
import { isValidObjectId } from 'mongoose';
import { AuthenticatedRequest } from '../utils/VerifyToken';
import { updateUserProfile, uploadUserImage, getUserProfileService } from '../services/userService';
import { endAllSessions } from '../services/sessionService';
import { toggleUserStatusService, getStudentsByInstructorService, getStudentsChatService, getMyMessagesService, getStatsCountsService } from '../services/userService';
import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../utils/AppError';
import { ApiResponse } from '../utils/ApiResponse';

export const fetchImage = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const userId = req.userId;
  if (!userId) {
    throw new AppError(400, 'User ID is missing');
  }
  const user = await getUserProfileService(userId);
  if (!user) {
    throw new AppError(404, 'User not found');
  }
  res.status(200).json(new ApiResponse(200, { imageUrl: user.image }));
});

export const fetchUserProfile = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const userId = req.userId;
  if (!userId) {
    throw new AppError(400, 'User ID is missing');
  }
  const user = await getUserProfileService(userId);
  if (!user) {
    throw new AppError(404, 'User not found');
  }
  res.status(200).json(new ApiResponse(200, user));
});

export const editUserProfile = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const userId = req.userId;
  const updates = req.body;
  if (!userId) {
    throw new AppError(400, 'User ID is missing');
  }
  const updatedUser = await updateUserProfile(userId, updates);
  res.status(200).json(new ApiResponse(200, updatedUser, 'Profile updated successfully'));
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

export const toggleUserStatus = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { userId } = req.params;
  const { isBlocked } = req.body;

  if (!userId) {
    throw new AppError(400, 'Missing userId in request parameters');
  }

  if (typeof isBlocked !== 'boolean') {
    throw new AppError(400, 'Invalid or missing isBlocked value');
  }

  const updatedUser = await toggleUserStatusService(userId, isBlocked);
  if (isBlocked) await endAllSessions(userId);
  res.status(200).json(new ApiResponse(200, updatedUser, 'User status updated successfully'));
});

export const getStudentsByInstructor = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const instructorId = req.userId || '';
  const { page = 1, limit = 4 } = req.query;
  const result = await getStudentsByInstructorService(instructorId, page.toString(), limit.toString());
  res.status(200).json(new ApiResponse(200, result));
});

export const getStudentsChat = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const instructorId = req.userId || '';
  const orders = await getStudentsChatService(instructorId);
  res.status(200).json(new ApiResponse(200, orders));
});

export const getMyMessages = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const me = req.userId!;
  const { senderId, receiverId } = req.query;

  if (!isValidObjectId(senderId) || !isValidObjectId(receiverId)) {
    throw new AppError(400, 'Invalid or missing senderId or receiverId');
  }
  if (senderId !== me && receiverId !== me) {
    throw new AppError(403, 'You are not part of this conversation');
  }

  const other = senderId === me ? receiverId : senderId;
  const messages = await getMyMessagesService(me, other as string);
  res.status(200).json(new ApiResponse(200, messages));
});

export const getStatsCounts = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const stats = await getStatsCountsService();
  res.status(200).json(new ApiResponse(200, stats));
});

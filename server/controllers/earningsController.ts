import { Response } from 'express';
import { getEarnings, getHistory, simulatePayout } from '../services/earningsService';
import { ApiResponse } from '../utils/ApiResponse';
import { asyncHandler } from '../utils/asyncHandler';
import { toRupees } from '../utils/money';
import { AuthenticatedRequest } from '../utils/VerifyToken';

// The instructor is always the one who is logged in. Nothing in a request can name another.

export const getMyEarnings = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const { netEarningsPaise } = await getEarnings(req.userId!);
  res.status(200).json(new ApiResponse(200, { totalEarnings: toRupees(netEarningsPaise) }));
});

export const getEarningDetails = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  res.status(200).json(new ApiResponse(200, await getEarnings(req.userId!)));
});

export const getEarningHistory = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const page = Number(req.query.page);
  res.status(200).json(new ApiResponse(200, await getHistory(req.userId!, Number.isSafeInteger(page) && page > 0 ? page : 1)));
});

export const createSimulatedPayout = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const { amount, requestId } = req.body;
  const { _id, amountPaise, createdAt } = await simulatePayout(req.userId!, amount, requestId);
  res.status(201).json(new ApiResponse(201, { _id, amountPaise, createdAt, simulated: true }, 'Simulated payout recorded. No money was sent.'));
});

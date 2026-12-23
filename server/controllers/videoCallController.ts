import { Response } from 'express';
import { asyncHandler } from '../utils/asyncHandler';
import { ApiResponse } from '../utils/ApiResponse';
import { generateZegoToken } from '../utils/zegoToken';
import { AppError } from '../utils/AppError';
import { AuthenticatedRequest } from '../utils/VerifyToken';

export const getZegoToken = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { roomId } = req.query;
    const userId = req.userId!;

    if (typeof roomId !== 'string' || !roomId) {
        throw new AppError(400, 'roomId is required');
    }
    // A room is named after the two people in it (see conversationRoom).
    if (!roomId.split('-').includes(userId)) {
        throw new AppError(403, 'You are not part of this call');
    }

    const appId = Number(process.env.ZEGO_APP_ID);
    const serverSecret = process.env.ZEGO_SERVER_SECRET;

    if (!appId || !serverSecret) {
        throw new AppError(500, 'ZegoCloud configuration missing on server');
    }

    const payload = JSON.stringify({
        room_id: roomId,
        privilege: {
            1: 1, // login
            2: 1  // publish
        }
    });

    // Token valid for 1 hour
    const token = generateZegoToken(appId, userId, serverSecret, 3600, payload);

    res.status(200).json(new ApiResponse(200, { token }, 'Token generated successfully'));
});

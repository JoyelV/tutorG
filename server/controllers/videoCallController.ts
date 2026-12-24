import { Response } from 'express';
import { assertMayJoin } from '../services/callService';
import { ApiResponse } from '../utils/ApiResponse';
import { AppError } from '../utils/AppError';
import { asyncHandler } from '../utils/asyncHandler';
import { AuthenticatedRequest } from '../utils/VerifyToken';
import { generateZegoToken } from '../utils/zegoToken';

const TOKEN_LASTS = 60 * 60; // seconds

/** The browser gets a token for one person and one room. The server secret that signs it stays here. */
export const getZegoToken = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { roomId } = req.query;
    if (typeof roomId !== 'string' || !roomId) {
        throw new AppError(400, 'roomId is required');
    }
    const me = req.account!;
    await assertMayJoin(me, roomId);

    const appId = Number(process.env.ZEGO_APP_ID);
    const serverSecret = process.env.ZEGO_SERVER_SECRET;
    if (!appId || !serverSecret) {
        throw new AppError(503, 'Video calls are not available');
    }

    const payload = JSON.stringify({
        room_id: roomId,
        privilege: { 1: 1, 2: 1 }, // 1: join the room, 2: publish audio and video
        stream_id_list: null,
    });
    const token = generateZegoToken(appId, me.id, serverSecret, TOKEN_LASTS, payload);
    res.status(200).json(new ApiResponse(200, { token, appId, userId: me.id, username: me.username }, 'Token generated successfully'));
});

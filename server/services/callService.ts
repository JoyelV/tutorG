import { isValidObjectId } from 'mongoose';
import Orders, { PAID } from '../models/Orders';
import { AppError } from '../utils/AppError';
import { conversationRoom } from '../utils/conversation';
import { Account, accountModel } from './accountService';

/** Calls are between a student and an instructor whose course that student has paid for. */
export const mayCall = async (me: Account, otherId: string): Promise<boolean> => {
  if (me.role === 'admin' || !isValidObjectId(otherId)) return false;
  const other = await accountModel(me.role === 'user' ? 'instructor' : 'user').findById(otherId);
  if (!other || other.isBlocked) return false;
  const [studentId, tutorId] = me.role === 'user' ? [me.id, otherId] : [otherId, me.id];
  return Boolean(await Orders.exists({ studentId, tutorId, ...PAID }));
};

/** A room is named after the two people in it. Any other name is refused, even if it contains the caller's id. */
export const assertMayJoin = async (me: Account, roomId: string): Promise<void> => {
  const other = roomId.split('-').find((id) => id !== me.id);
  if (!other || roomId !== conversationRoom(me.id, other) || !await mayCall(me, other)) {
    throw new AppError(403, 'You are not part of this call');
  }
};

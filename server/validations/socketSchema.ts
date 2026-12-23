import { isValidObjectId } from 'mongoose';
import { z } from 'zod';

const accountId = z.string().refine((id) => isValidObjectId(id));

// Browsers also send `sender`, `senderId`, `senderModel` and `roomId`. They are not read:
// who is speaking comes from the authenticated connection.
export const conversationSchema = z.object({ receiver: accountId });

export const sendMessageSchema = conversationSchema.extend({
  content: z.string().optional(),
  mediaUrl: z.object({ url: z.string(), type: z.enum(['image', 'video', 'audio']) }).optional(),
  messageId: z.string().min(1),
});

export const messageReadSchema = z.string().min(1);

export const startCallSchema = z.object({ receiverId: accountId });

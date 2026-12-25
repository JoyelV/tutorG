import { isValidObjectId } from 'mongoose';
import { z } from 'zod';
import { isHttpUrl } from '../utils/url';

const accountId = z.string().refine((id) => isValidObjectId(id));

// Chat media is rendered in the recipient's client, so its URL must be an absolute http(s) link;
// a javascript:/data:/file: or protocol-relative value is rejected before the message is stored (M-12).
const mediaUrlValue = z.string().trim().refine((value) => isHttpUrl(value), { message: 'Media URL must be a valid http(s) URL' });

// Browsers also send `sender`, `senderId`, `senderModel` and `roomId`. They are not read:
// who is speaking comes from the authenticated connection.
export const conversationSchema = z.object({ receiver: accountId });

export const sendMessageSchema = conversationSchema.extend({
  content: z.string().optional(),
  mediaUrl: z.object({ url: mediaUrlValue, type: z.enum(['image', 'video', 'audio']) }).optional(),
  messageId: z.string().min(1),
});

export const messageReadSchema = z.string().min(1);

export const startCallSchema = z.object({ receiverId: accountId });

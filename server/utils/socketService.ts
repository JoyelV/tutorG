import { Server, Socket } from 'socket.io';
import { z } from 'zod';
import { logger } from './logger';
import { conversationRoom } from './conversation';
import Message from '../models/Message';
import { Account, accountFromAccessToken, accountFromRefreshToken } from '../services/accountService';
import { mayCall } from '../services/callService';
import { conversationSchema, messageReadSchema, sendMessageSchema, startCallSchema } from '../validations/socketSchema';

/** Every connection of one account. Only the server puts a socket in it. */
const personalRoom = (accountId: string) => `notifications-${accountId}`;
/** Every connection of one login. */
const sessionRoom = (sessionId: string) => `session-${sessionId}`;

/**
 * Pages that already hold an access token send it. The chat pages send only the httpOnly login
 * cookie, which is also what a page has left once its access token has expired.
 */
const authenticate = async ({ handshake }: Socket): Promise<Account> => {
    const accessToken = handshake.auth?.token;
    const refreshToken = /(?:^|;\s*)refreshToken=([^;]+)/.exec(handshake.headers.cookie ?? '')?.[1];

    if (typeof accessToken === 'string') {
        try {
            return await accountFromAccessToken(accessToken);
        } catch (error) {
            if (!refreshToken) throw error;
        }
    }
    if (!refreshToken) throw new Error('No login was sent');
    return accountFromRefreshToken(refreshToken);
};

class SocketService {
    private io: Server | null = null;

    public init(ioInstance: Server): void {
        this.io = ioInstance;
        ioInstance.use((socket, next) => {
            authenticate(socket)
                .then((account) => {
                    socket.data.account = account;
                    next();
                })
                .catch((error) => {
                    logger.warn(`Socket refused: ${error.message}`);
                    next(new Error('Authentication is required'));
                });
        });
        ioInstance.on('connection', (socket) => this.setupEventHandlers(ioInstance, socket));
        logger.info('SocketService initialized');
    }

    private setupEventHandlers(io: Server, socket: Socket): void {
        const me: Account = socket.data.account;
        socket.join([personalRoom(me.id), sessionRoom(me.sessionId)]);
        logger.info(`Socket connected: ${socket.id}`);
        socket.on('disconnect', () => logger.info('Socket disconnected'));

        /**
         * Payloads come from the browser, so each is checked before use. A bad payload or a failed
         * handler must not escape: an unhandled rejection would stop the whole server.
         */
        const on = <T>(event: string, schema: z.ZodType<T>, handle: (data: T) => void | Promise<void>) => {
            socket.on(event, async (payload: unknown) => {
                const parsed = schema.safeParse(payload);
                if (!parsed.success) {
                    socket.emit('error', 'Invalid data');
                    return;
                }
                try {
                    await handle(parsed.data);
                } catch (error) {
                    logger.error(`Error handling ${event}:`, error);
                    socket.emit('error', 'Something went wrong. Please try again.');
                }
            });
        };

        // Admins receive notifications but have no part in student and instructor conversations.
        if (me.role === 'admin') return;

        on('joinChatRoom', conversationSchema, async ({ receiver }) => {
            await socket.join(conversationRoom(me.id, receiver));
        });

        on('start_call', startCallSchema, async ({ receiverId }) => {
            if (!await mayCall(me, receiverId)) {
                socket.emit('error', 'You cannot call this person.');
                return;
            }
            io.to(personalRoom(receiverId)).emit('incoming_call', {
                senderId: me.id,
                senderName: me.username,
                receiverId,
                roomId: conversationRoom(me.id, receiverId),
            });
        });

        on('typing', conversationSchema, ({ receiver }) => {
            socket.to(conversationRoom(me.id, receiver)).emit('user_typing', { sender: me.id });
        });

        on('stop_typing', conversationSchema, ({ receiver }) => {
            socket.to(conversationRoom(me.id, receiver)).emit('user_stop_typing', { sender: me.id });
        });

        on('send_message', sendMessageSchema, async ({ receiver, content, mediaUrl, messageId }) => {
            // Conversations are always between a student and an instructor.
            const [senderModel, receiverModel] = me.role === 'instructor' ? ['Instructor', 'User'] : ['User', 'Instructor'];
            const message = new Message({
                sender: me.id,
                receiver,
                content,
                senderModel,
                receiverModel,
                mediaUrl,
                status: 'sent',
                messageId,
            });
            await message.save();

            io.to(conversationRoom(me.id, receiver)).emit('receive_message', {
                id: message._id,
                sender: message.sender,
                content: message.content,
                time: message.createdAt,
                status: message.status,
                mediaUrl: message.mediaUrl,
                messageId,
            });
        });

        on('message_read', messageReadSchema, async (messageId) => {
            const message = await Message.findOneAndUpdate({ messageId, receiver: me.id }, { status: 'read' });
            if (!message) return;
            io.to([personalRoom(String(message.sender)), personalRoom(me.id)])
                .emit('message_read_update', { id: messageId, status: 'read' });
        });
    }

    /** Closes every open connection of an account, except those of one session if it is given. */
    public disconnectAccount(accountId: string, exceptSession?: string): void {
        this.io?.in(personalRoom(accountId)).except(exceptSession ? sessionRoom(exceptSession) : []).disconnectSockets(true);
    }

    public disconnectSession(sessionId: string): void {
        this.io?.in(sessionRoom(sessionId)).disconnectSockets(true);
    }

    public emitNotification(userId: string, data: { title: string; message: string; type: string }): void {
        if (this.io) {
            this.io.to(personalRoom(userId)).emit('notification', data);
            logger.info(`Real-time notification sent to user ${userId}`);
        } else {
            logger.warn('SocketService not initialized, notification could not be sent');
        }
    }

    public emitToAll(event: string, data: any): void {
        this.io?.emit(event, data);
    }
}

export const socketService = new SocketService();

import http from 'http';
import { AddressInfo } from 'net';
import { Server } from 'socket.io';
import { io, Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Message from '../models/Message';
import Orders from '../models/Orders';
import { socketService } from '../utils/socketService';
import { accessToken, ids, mockAccounts, query, refreshToken } from './helpers/accounts';

let server: http.Server;
let ioServer: Server;
let accounts: ReturnType<typeof mockAccounts>;
const clients: Socket[] = [];

beforeEach(async () => {
  accounts = mockAccounts();
  server = http.createServer();
  ioServer = new Server(server);
  socketService.init(ioServer);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
});

afterEach(async () => {
  clients.splice(0).forEach((client) => client.disconnect());
  await new Promise<void>((done) => ioServer.close(() => done()));
});

const open = (options: { token?: string; cookie?: string }) => {
  const client = io(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, {
    transports: ['websocket'], reconnection: false, forceNew: true,
    auth: { token: options.token },
    extraHeaders: options.cookie ? { Cookie: options.cookie } : {},
  });
  clients.push(client);
  return client;
};
const connect = (options: { token?: string; cookie?: string }) =>
  new Promise<Socket>((resolve, reject) => {
    const client = open(options);
    client.on('connect', () => resolve(client));
    client.on('connect_error', reject);
  });
const next = (client: Socket, event: string) => new Promise<any>((resolve) => client.once(event, resolve));
/** Long enough for a local round trip; used only to show that nothing arrives. */
const settle = () => new Promise((done) => setTimeout(done, 80));

const student = () => connect({ token: accessToken(ids.student) });
const otherStudent = () => connect({ token: accessToken(ids.otherStudent) });
const tutor = () => connect({ token: accessToken(ids.tutor) });

describe('connecting', () => {
  it('refuses a socket without a valid login', async () => {
    await expect(connect({})).rejects.toThrow();
    await expect(connect({ token: 'forged' })).rejects.toThrow();
    await expect(connect({ token: accessToken('9'.repeat(24)) })).rejects.toThrow();
    await expect(connect({ cookie: 'refreshToken=forged' })).rejects.toThrow();
    await expect(connect({ cookie: `refreshToken=session-${ids.student}.guess` })).rejects.toThrow();
  });

  it('refuses a blocked account', async () => {
    accounts.users.get(ids.student).isBlocked = true;
    await expect(student()).rejects.toThrow();
  });

  it('accepts the login cookie, which is all the chat pages send', async () => {
    const client = await connect({ cookie: `theme=dark; refreshToken=${refreshToken(ids.student)}` });
    expect(client.connected).toBe(true);
  });

  it('falls back to the cookie when the access token has expired', async () => {
    const client = await connect({ token: 'expired', cookie: `refreshToken=${refreshToken(ids.student)}` });
    expect(client.connected).toBe(true);
  });
});

describe('messages', () => {
  const saved: any[] = [];
  beforeEach(() => {
    saved.length = 0;
    vi.spyOn(Message.prototype, 'save').mockImplementation(async function (this: any) { saved.push(this); return this; } as any);
  });

  it('records the logged-in account as the sender whatever the browser claims', async () => {
    const [from, to] = [await student(), await tutor()];
    to.emit('joinChatRoom', { sender: ids.tutor, receiver: ids.student });
    await settle();
    const received = next(to, 'receive_message');
    from.emit('send_message', {
      sender: ids.otherStudent, senderModel: 'Instructor', receiverModel: 'User',
      receiver: ids.tutor, content: 'hi', messageId: 'm1',
    });
    expect(await received).toMatchObject({ sender: ids.student, content: 'hi', messageId: 'm1' });
    expect(saved[0].toObject()).toMatchObject({ senderModel: 'User', receiverModel: 'Instructor' });
    expect(String(saved[0].sender)).toBe(ids.student);
  });

  it('does not let an outsider listen to a conversation', async () => {
    const [from, spy] = [await student(), await otherStudent()];
    const overheard = vi.fn();
    spy.on('receive_message', overheard);
    spy.emit('joinChatRoom', { sender: ids.student, receiver: ids.tutor });
    await settle();
    from.emit('send_message', { receiver: ids.tutor, content: 'private', messageId: 'm1' });
    await settle();
    expect(saved).toHaveLength(1);
    expect(overheard).not.toHaveBeenCalled();
  });

  it('marks as read only messages addressed to the caller, and tells only the two people', async () => {
    const update = vi.spyOn(Message, 'findOneAndUpdate').mockReturnValue(query({ sender: ids.student, receiver: ids.tutor }));
    const [reader, sender, outsider] = [await tutor(), await student(), await otherStudent()];
    const overheard = vi.fn();
    outsider.on('message_read_update', overheard);
    const notified = next(sender, 'message_read_update');
    reader.emit('message_read', 'm1');
    expect(await notified).toEqual({ id: 'm1', status: 'read' });
    expect(update).toHaveBeenCalledWith({ messageId: 'm1', receiver: ids.tutor }, { status: 'read' });
    await settle();
    expect(overheard).not.toHaveBeenCalled();
  });

  it('keeps admins out of student and instructor conversations', async () => {
    const client = await connect({ token: accessToken(ids.admin) });
    client.emit('send_message', { receiver: ids.tutor, content: 'hi', messageId: 'm1' });
    await settle();
    expect(saved).toHaveLength(0);
  });

  it('ignores malformed and operator payloads without crashing', async () => {
    const update = vi.spyOn(Message, 'findOneAndUpdate').mockReturnValue(query(null));
    const client = await student();
    for (const event of ['joinChatRoom', 'send_message', 'message_read', 'typing', 'stop_typing', 'start_call']) {
      client.emit(event);
      client.emit(event, { $ne: null });
      client.emit(event, { receiver: { $ne: null }, receiverId: { $ne: null }, messageId: { $ne: null } });
    }
    await settle();
    expect(client.connected).toBe(true);
    expect(update).not.toHaveBeenCalled();
    expect(saved).toHaveLength(0);
  });
});

describe('calls and notifications', () => {
  it('does not ring an instructor whose course the student has not paid for', async () => {
    vi.spyOn(Orders, 'exists').mockReturnValue(query(null));
    const [caller, callee] = [await student(), await tutor()];
    const rang = vi.fn();
    callee.on('incoming_call', rang);
    const refused = next(caller, 'error');
    caller.emit('start_call', { receiverId: ids.tutor });
    expect(await refused).toMatch(/cannot call/);
    await settle();
    expect(rang).not.toHaveBeenCalled();
  });

  it('shows the real caller and the real room', async () => {
    vi.spyOn(Orders, 'exists').mockReturnValue(query({ _id: 'order' }));
    const [caller, callee] = [await otherStudent(), await tutor()];
    const incoming = next(callee, 'incoming_call');
    caller.emit('start_call', { senderId: ids.student, senderName: 'student', receiverId: ids.tutor, roomId: 'evil' });
    expect(await incoming).toEqual({
      senderId: ids.otherStudent, senderName: 'other-student', receiverId: ids.tutor,
      roomId: [ids.otherStudent, ids.tutor].sort().join('-'),
    });
  });

  it('delivers a notification only to its owner', async () => {
    const [owner, outsider] = [await tutor(), await student()];
    const overheard = vi.fn();
    outsider.on('notification', overheard);
    outsider.emit('joinNotifications', ids.tutor);
    await settle();
    const received = next(owner, 'notification');
    socketService.emitNotification(ids.tutor, { title: 'T', message: 'M', type: 'info' });
    expect(await received).toMatchObject({ title: 'T' });
    await settle();
    expect(overheard).not.toHaveBeenCalled();
  });

  it('drops the open connections of an account that is blocked', async () => {
    const client = await student();
    const closed = next(client, 'disconnect');
    socketService.disconnectAccount(ids.student);
    await closed;
    expect(client.connected).toBe(false);
  });
});

import { Writable } from 'stream';
import { v2 as cloudinary } from 'cloudinary';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../app';
import { connect, disconnect, newStudent } from './helpers/database';

vi.mock('../../middlewares/rateLimiter', () => {
  const pass = (_req: any, _res: any, next: any) => next();
  return { generalRateLimiter: pass, limitByIp: () => pass, clientIp: () => '127.0.0.1' };
});

// A tiny valid PNG (signature + minimal IHDR-ish bytes); content does not matter, only the MIME.
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

let capturedOptions: any;

beforeAll(async () => { await connect(); });
afterAll(disconnect);
beforeEach(() => {
  capturedOptions = undefined;
  // Stand in for Cloudinary: consume the stream and report a stored image, capturing the options
  // so the resource type can be asserted. No real upload happens.
  vi.spyOn(cloudinary.uploader, 'upload_stream').mockImplementation(((options: any, cb: any) => {
    if (typeof options === 'function') { cb = options; options = {}; }
    capturedOptions = options;
    return new Writable({
      write(_chunk, _enc, next) { next(); },
      final(done) { done(); cb(null, { secure_url: 'https://cloud.test/x', url: 'https://cloud.test/x', public_id: 'x', bytes: 1, resource_type: 'image' }); },
    });
  }) as any);
});

const putImage = async (buffer: Buffer, filename: string, contentType: string, field = 'image') => {
  const student = await newStudent();
  return request(app).put('/api/user/profile/image').set(student.auth).attach(field, buffer, { filename, contentType });
};

describe('profile image upload', () => {
  it('accepts a small PNG and stores it as a managed image (resource_type image, not raw)', async () => {
    const res = await putImage(PNG, 'me.png', 'image/png');
    expect(res.status).toBe(200);
    expect(capturedOptions?.resource_type).toBe('image');
  });

  it('rejects a non-image file by MIME type', async () => {
    const res = await putImage(Buffer.from('hello world'), 'notes.txt', 'text/plain');
    expect(res.status).toBe(400);
  });

  it('rejects a PDF disguised as a profile image', async () => {
    const res = await putImage(Buffer.from('%PDF-1.4 ...'), 'doc.pdf', 'application/pdf');
    expect(res.status).toBe(400);
  });

  it('rejects a file over the 5 MB limit', async () => {
    const res = await putImage(Buffer.alloc(6 * 1024 * 1024, 1), 'big.png', 'image/png');
    expect(res.status).toBe(400);
  });

  it('rejects an unexpected field name without crashing', async () => {
    const res = await putImage(PNG, 'me.png', 'image/png', 'avatar');
    expect(res.status).toBe(400);
  });

  it('returns 400 for a malformed multipart body instead of crashing', async () => {
    const student = await newStudent();
    const res = await request(app)
      .put('/api/user/profile/image')
      .set(student.auth)
      .set('Content-Type', 'multipart/form-data; boundary=zzz')
      .send('--zzz\r\nContent-Disposition: form-data; name="image"; filename="x.png"\r\n\r\ntruncated, no closing boundary');
    expect(res.status).toBe(400);
    // The server is still alive: a normal request still succeeds.
    expect((await putImage(PNG, 'me.png', 'image/png')).status).toBe(200);
  });
});

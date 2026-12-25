import { Writable } from 'stream';
import { v2 as cloudinary } from 'cloudinary';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../../app';
import User from '../../models/User';
import { connect, disconnect, newStudent } from './helpers/database';

vi.mock('../../middlewares/rateLimiter', () => {
  const pass = (_req: any, _res: any, next: any) => next();
  return { generalRateLimiter: pass, limitByIp: () => pass, clientIp: () => '127.0.0.1' };
});

// A complete, valid 1x1 PNG: 8-byte signature, IHDR, IDAT and the mandatory IEND trailer. The
// signature validator requires the trailer, so a header-only stub would (correctly) be rejected.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
// A minimal valid JPEG: SOI (FF D8 FF ...) at the start and EOI (FF D9) at the end.
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]),
  Buffer.alloc(32, 0),
  Buffer.from([0xff, 0xd9]),
]);
// A PNG header with no IEND trailer: what a truncated or corrupt upload looks like.
const TRUNCATED_PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
// A Windows executable ("MZ") and a PDF, each carrying image bytes a client could lie about.
const EXE_BYTES = Buffer.concat([Buffer.from([0x4d, 0x5a]), Buffer.alloc(64, 0x90)]);
const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n', 'ascii');

let capturedOptions: any;

/** Make Cloudinary succeed, capturing the options and returning a fake stored image. */
const mockCloudinarySuccess = () =>
  vi.spyOn(cloudinary.uploader, 'upload_stream').mockImplementation(((options: any, cb: any) => {
    if (typeof options === 'function') { cb = options; options = {}; }
    capturedOptions = options;
    return new Writable({
      write(_chunk, _enc, next) { next(); },
      final(done) { done(); cb(null, { secure_url: 'https://cloud.test/x', url: 'https://cloud.test/x', public_id: 'x', bytes: 1, resource_type: 'image' }); },
    });
  }) as any);

let uploadSpy: ReturnType<typeof mockCloudinarySuccess>;

beforeAll(async () => { await connect(); });
afterAll(disconnect);
beforeEach(() => {
  capturedOptions = undefined;
  uploadSpy = mockCloudinarySuccess();
});

const putImage = async (buffer: Buffer, filename: string, contentType: string, field = 'image') => {
  const student = await newStudent();
  return request(app).put('/api/user/profile/image').set(student.auth).attach(field, buffer, { filename, contentType });
};

describe('profile image upload', () => {
  it('accepts a valid PNG and stores it as a managed image (resource_type image, not raw)', async () => {
    const res = await putImage(PNG, 'me.png', 'image/png');
    expect(res.status).toBe(200);
    expect(capturedOptions?.resource_type).toBe('image');
  });

  it('accepts a valid JPEG', async () => {
    const res = await putImage(JPEG, 'me.jpg', 'image/jpeg');
    expect(res.status).toBe(200);
    expect(capturedOptions?.resource_type).toBe('image');
  });

  it('persists the uploaded image URL on the user', async () => {
    const student = await newStudent();
    const res = await request(app).put('/api/user/profile/image').set(student.auth).attach('image', PNG, { filename: 'me.png', contentType: 'image/png' });
    expect(res.status).toBe(200);
    const user = await User.findById(student._id).lean();
    expect(user?.image).toBe('https://cloud.test/x');
  });

  it('rejects a non-image file by MIME type', async () => {
    const res = await putImage(Buffer.from('hello world'), 'notes.txt', 'text/plain');
    expect(res.status).toBe(400);
    expect(uploadSpy).not.toHaveBeenCalled();
  });

  it('rejects a PDF declared as application/pdf', async () => {
    const res = await putImage(PDF_BYTES, 'doc.pdf', 'application/pdf');
    expect(res.status).toBe(400);
    expect(uploadSpy).not.toHaveBeenCalled();
  });

  it('rejects a PDF disguised with an image/png MIME type (signature check, not MIME)', async () => {
    const res = await putImage(PDF_BYTES, 'doc.png', 'image/png');
    expect(res.status).toBe(400);
    // It passed the MIME gate but failed the byte-signature check: Cloudinary is never touched.
    expect(uploadSpy).not.toHaveBeenCalled();
  });

  it('rejects an executable disguised as image/png', async () => {
    const res = await putImage(EXE_BYTES, 'malware.png', 'image/png');
    expect(res.status).toBe(400);
    expect(uploadSpy).not.toHaveBeenCalled();
  });

  it('rejects a truncated / corrupt PNG missing its IEND trailer', async () => {
    const res = await putImage(TRUNCATED_PNG, 'broken.png', 'image/png');
    expect(res.status).toBe(400);
    expect(uploadSpy).not.toHaveBeenCalled();
  });

  it('rejects a file over the 5 MB limit', async () => {
    const res = await putImage(Buffer.alloc(6 * 1024 * 1024, 1), 'big.png', 'image/png');
    expect(res.status).toBe(400);
    expect(uploadSpy).not.toHaveBeenCalled();
  });

  it('rejects more than one file', async () => {
    const student = await newStudent();
    const res = await request(app)
      .put('/api/user/profile/image')
      .set(student.auth)
      .attach('image', PNG, { filename: 'a.png', contentType: 'image/png' })
      .attach('image', PNG, { filename: 'b.png', contentType: 'image/png' });
    expect(res.status).toBe(400);
  });

  it('rejects an unexpected field name without crashing', async () => {
    const res = await putImage(PNG, 'me.png', 'image/png', 'avatar');
    expect(res.status).toBe(400);
  });

  it('returns a 400, not a 500, when no file is attached', async () => {
    const student = await newStudent();
    const res = await request(app).put('/api/user/profile/image').set(student.auth);
    expect(res.status).toBe(400);
    expect(uploadSpy).not.toHaveBeenCalled();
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

  it('fails cleanly with no orphaned record or temp file when Cloudinary errors', async () => {
    uploadSpy.mockImplementation(((options: any, cb: any) => {
      if (typeof options === 'function') { cb = options; options = {}; }
      return new Writable({
        write(_chunk, _enc, next) { next(); },
        final(done) { done(); cb(new Error('cloudinary down'), undefined); },
      });
    }) as any);
    const student = await newStudent();
    const res = await request(app).put('/api/user/profile/image').set(student.auth).attach('image', PNG, { filename: 'me.png', contentType: 'image/png' });
    expect(res.status).toBe(400);
    // The user's image was never written: nothing is persisted when the upload fails.
    const user = await User.findById(student._id).lean();
    expect(user?.image).toBeFalsy();
  });

  it('does not reach upload processing for an unauthenticated request', async () => {
    const res = await request(app).put('/api/user/profile/image').attach('image', PNG, { filename: 'me.png', contentType: 'image/png' });
    expect(res.status).toBeGreaterThanOrEqual(401);
    expect(res.status).toBeLessThan(500);
    // Auth runs before the upload middleware, so the expensive Cloudinary call is never made.
    expect(uploadSpy).not.toHaveBeenCalled();
  });
});

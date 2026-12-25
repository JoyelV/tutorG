import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import app from '../../app';
import { sendMessageSchema } from '../../validations/socketSchema';
import { asTutor, connect, disconnect, newId, newTutor } from './helpers/database';

// M-15 / M-12: user-supplied URLs (profile/social links, chat media) must be validated to
// absolute http(s) on write, so a javascript:/data:/file:/protocol-relative value is never stored
// and later rendered as a working link.

beforeAll(async () => { await connect(); });
afterAll(disconnect);

const updateProfile = async (tutor: string, body: Record<string, unknown>) =>
  request(app).put('/api/instructor/profile').set(asTutor(tutor)).send(body);

const BAD_URLS = ['javascript:alert(1)', 'data:text/html,<script>1</script>', 'file:///etc/passwd', '//evil.example.com', 'not a url'];
const GOOD_URLS = ['https://example.com', 'http://sub.example.org/path?q=1'];

describe('profile and social URLs are validated on write (M-15)', () => {
  it('rejects non-http(s) and malformed website URLs with 400', async () => {
    const tutor = await newTutor();
    for (const url of BAD_URLS) {
      const res = await updateProfile(tutor, { website: url });
      expect(res.status, url).toBe(400);
    }
  });

  it('accepts valid http(s) website URLs', async () => {
    const tutor = await newTutor();
    for (const url of GOOD_URLS) {
      const res = await updateProfile(tutor, { website: url });
      expect(res.status, url).toBe(200);
    }
  });

  it('allows clearing a social link with an empty string', async () => {
    const tutor = await newTutor();
    expect((await updateProfile(tutor, { github: '' })).status).toBe(200);
  });

  it('rejects a javascript: or data: value in any social field and in the image', async () => {
    const tutor = await newTutor();
    expect((await updateProfile(tutor, { linkedin: 'javascript:alert(1)' })).status).toBe(400);
    expect((await updateProfile(tutor, { image: 'data:image/png;base64,AAAA' })).status).toBe(400);
    // A real (https) image URL is still accepted.
    expect((await updateProfile(tutor, { image: 'https://res.cloudinary.com/x/image/upload/a.png' })).status).toBe(200);
  });
});

describe('chat media URLs are validated before a message is stored (M-12)', () => {
  const receiver = newId();

  it('rejects a non-http(s) media URL', () => {
    for (const url of BAD_URLS) {
      const parsed = sendMessageSchema.safeParse({ receiver, messageId: 'm1', mediaUrl: { url, type: 'image' } });
      expect(parsed.success, url).toBe(false);
    }
  });

  it('accepts an http(s) media URL', () => {
    const parsed = sendMessageSchema.safeParse({ receiver, messageId: 'm1', mediaUrl: { url: 'https://cloud.test/a.png', type: 'image' } });
    expect(parsed.success).toBe(true);
  });
});

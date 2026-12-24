import { createHash, randomBytes, randomInt } from 'crypto';

/** 256 random bits, safe in a URL or a cookie. Too long to guess, so a plain hash of it is enough. */
export const newSecret = (): string => randomBytes(32).toString('base64url');

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

/** Eight digits, for a person to type. Short enough to guess, so whoever checks it must count attempts. */
export const newCode = (): string => randomInt(100_000_000).toString().padStart(8, '0');

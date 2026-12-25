/**
 * True only for an absolute http(s) URL.
 *
 * Rejects everything a stored, later-rendered URL could abuse: `javascript:` (script execution),
 * `data:`/`file:`/`blob:` and any other scheme, protocol-relative `//host` values, and malformed
 * strings. Used to validate user-supplied URLs (profile/social links, chat media) on write, so a
 * URL is never trusted merely because it was stored in the database.
 */
export const isHttpUrl = (value: unknown): boolean => {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
};

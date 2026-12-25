/**
 * Returns the value only when it is an absolute http(s) URL, otherwise undefined.
 *
 * Defence-in-depth for rendering: even though the server now validates URLs on write, a legacy or
 * otherwise unsafe stored value (javascript:, data:, file:, protocol-relative, malformed) must
 * never be rendered as a working link or image source. Use it for any href/src built from
 * user-supplied data (profile and social links, chat media).
 */
export const safeHttpHref = (value?: string | null): string | undefined => {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? value : undefined;
  } catch {
    return undefined;
  }
};

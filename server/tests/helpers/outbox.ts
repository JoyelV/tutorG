import { vi } from 'vitest';

export interface Email { to: string; subject: string; text: string }

const sent: Email[] = [];
export const createTransport = () => ({ sendMail: async (email: Email) => { sent.push(email); } });

export const clearOutbox = () => { sent.length = 0; };
export const emailsTo = (address: string) => sent.filter(({ to }) => to === address);

/** Emails are sent in the background, so a test has to wait for one. */
export const nextEmail = (to: string, subject: RegExp, count = 1): Promise<Email> =>
  vi.waitFor(() => {
    const matching = emailsTo(to).filter((email) => subject.test(email.subject));
    if (matching.length < count) throw new Error(`No email to ${to} about ${subject}`);
    return matching[matching.length - 1];
  }, { timeout: 5000, interval: 20 });

export const linkToken = ({ text }: Email): string => /#token=([\w-]+)/.exec(text)![1];
export const codeIn = ({ text }: Email): string => /\b(\d{8})\b/.exec(text)![1];

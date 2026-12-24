import nodemailer from 'nodemailer';
import { logger } from './logger';

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
});

/**
 * Sends in the background, so how long an answer takes does not show whether an email was sent.
 * A failure is logged without the address or the text, because the text can contain a secret.
 * Nothing that a user typed belongs in a text: anyone can have these sent to any address.
 */
const send = (to: string, subject: string, text: string): void => {
  transporter
    .sendMail({ from: process.env.EMAIL_USER, to, subject, text: `${text}\n\nThe TutorG Team` })
    .catch((error) => logger.error(`An email could not be sent: ${error?.code ?? 'unknown error'}`));
};

export const sendRegistrationCode = (to: string, code: string): void =>
  send(to, 'Your TutorG verification code',
    `Your TutorG verification code is ${code}. It is valid for 10 minutes.

If you did not sign up for TutorG, you can ignore this message.`);

export const sendAlreadyRegistered = (to: string): void =>
  send(to, 'You already have a TutorG account',
    `Someone tried to register at TutorG with this email address, which already has an account.

If it was you, log in, or choose "Forgot password". Otherwise you can ignore this message.`);

export const sendPasswordResetLink = (to: string, link: string): void =>
  send(to, 'Reset your TutorG password',
    `Open this link to choose a new password. It works once, for 30 minutes:

${link}

If you did not ask for this, you can ignore this message. Your password has not changed.`);

export const sendPasswordChanged = (to: string): void =>
  send(to, 'Your TutorG password was changed',
    `The password of your TutorG account was changed, and other devices were logged out.

If this was not you, choose "Forgot password" on the login page now.`);

export const sendEmailChangeLink = (to: string, link: string): void =>
  send(to, 'Confirm your new TutorG email address',
    `Open this link while you are logged in to TutorG to use this address for your account. It works once, for 30 minutes:

${link}

If you did not ask for this, you can ignore this message.`);

export const sendEmailChangeRequested = (to: string, newEmail: string): void =>
  send(to, 'Your TutorG email address is about to change',
    `Someone who knows your password asked to change the email address of your TutorG account to ${hideAddress(newEmail)}. Until that address is confirmed, nothing changes.

If this was not you, change your password now. That also cancels the request.`);

export const sendEmailChanged = (to: string, newEmail: string): void =>
  send(to, 'Your TutorG email address was changed',
    `Your TutorG account now uses ${hideAddress(newEmail)}. This address no longer works for logging in.

If this was not you, contact TutorG support.`);

/** "someone@example.com" becomes "s***@example.com". */
const hideAddress = (email: string): string => email.replace(/^(.)[^@]*/, '$1***');

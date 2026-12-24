import { z } from 'zod';

/** One spelling per address. Otherwise "A@x.test" would get attempts of its own. */
export const emailAddress = z.string().trim().toLowerCase().email('Invalid email address').max(254);

export const newPassword = z.string().min(8, 'Password must be at least 8 characters long').max(72, 'Password is too long').regex(
    /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&#])[A-Za-z\d@$!%*?&#]{8,}$/,
    'Password must contain at least one uppercase letter, one lowercase letter, one number, and one special character'
);

export const registerSchema = z.object({
    body: z.object({
        username: z.string().min(3, 'Username must be at least 3 characters long').max(30, 'Username cannot exceed 30 characters'),
        email: emailAddress,
        password: newPassword,
    }),
});

export const verifyRegistrationSchema = z.object({
    body: z.object({
        registrationId: z.string().min(1).max(100),
        otp: z.string().trim().regex(/^\d{8}$/, 'The code has 8 digits'),
    }),
});

export const loginSchema = z.object({
    body: z.object({
        email: emailAddress,
        password: z.string().min(1, 'Password is required').max(200),
    }),
});

export const googleLoginSchema = z.object({
    body: z.object({ token: z.string().min(1, 'Google token is required') }),
});

export const forgotPasswordSchema = z.object({
    body: z.object({ email: emailAddress }),
});

export const resetPasswordSchema = z.object({
    body: z.object({
        token: z.string().min(1, 'Token is required').max(100),
        newPassword,
    }),
});

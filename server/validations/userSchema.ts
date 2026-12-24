import { z } from 'zod';
import { emailAddress, newPassword } from './authSchema';

// What people may change about themselves. Role, account status, password, balances and ratings
// are absent on purpose: `validate` drops every field that is not listed here. So is the email
// address, which has to be confirmed first: see changeEmailSchema.
const profileFields = z.object({
    username: z.string().min(3).max(30).optional(),
    phone: z.string().regex(/^\d{10}$/, 'Phone number must be 10 digits').optional(),
    gender: z.string().optional(),
    dob: z.string().optional(),
    address: z.object({
        line1: z.string().optional(),
        line2: z.string().optional(),
    }).optional(),
});

const adminProfileFields = profileFields.extend({
    image: z.string().nullish(),
});

const instructorProfileFields = adminProfileFields.extend({
    about: z.string().optional(),
    website: z.string().optional(),
    facebook: z.string().optional(),
    twitter: z.string().optional(),
    linkedin: z.string().optional(),
    instagram: z.string().optional(),
    github: z.string().optional(),
});

export const updateProfileSchema = z.object({ body: profileFields });
export const updateAdminProfileSchema = z.object({ body: adminProfileFields });
export const updateInstructorProfileSchema = z.object({ body: instructorProfileFields });

export const updatePasswordSchema = z.object({
    body: z.object({
        currentPassword: z.string().min(1, 'Current password is required').max(200),
        newPassword,
    }),
});

export const changeEmailSchema = z.object({
    body: z.object({
        currentPassword: z.string().min(1, 'Current password is required').max(200),
        newEmail: emailAddress,
    }),
});

export const confirmEmailSchema = z.object({
    body: z.object({ token: z.string().min(1).max(100) }),
});

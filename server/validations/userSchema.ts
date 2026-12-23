import { z } from 'zod';

// What people may change about themselves. Role, account status, password, balances and ratings
// are absent on purpose: `validate` drops every field that is not listed here.
const profileFields = z.object({
    username: z.string().min(3).max(30).optional(),
    email: z.string().email().optional(),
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
        currentPassword: z.string().min(1, 'Current password is required'),
        newPassword: z.string().min(8, 'New password must be at least 8 characters long').regex(
            /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&#])[A-Za-z\d@$!%*?&#]{8,}$/,
            'Password must contain at least one uppercase letter, one lowercase letter, one number, and one special character'
        ),
    }),
});

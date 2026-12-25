import { z } from 'zod';
import { emailAddress, newPassword } from './authSchema';
import { isHttpUrl } from '../utils/url';

// A stored URL that will later be rendered as a link or image src: only absolute http(s) is
// allowed (an empty string clears the field). This rejects javascript:, data:, file: and
// protocol-relative values, which would otherwise be a stored-XSS / phishing vector (M-15).
const httpUrl = z
  .string()
  .trim()
  .refine((value) => value === '' || isHttpUrl(value), { message: 'Must be a valid http(s) URL' });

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
    image: httpUrl.nullish(),
});

const instructorProfileFields = adminProfileFields.extend({
    about: z.string().optional(),
    website: httpUrl.optional(),
    facebook: httpUrl.optional(),
    twitter: httpUrl.optional(),
    linkedin: httpUrl.optional(),
    instagram: httpUrl.optional(),
    github: httpUrl.optional(),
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

// An admin creating a tutor account must meet the same input rules as self-registration: a valid
// email and a strong password, a real username and phone, and http(s)-only links (M-14). `validate`
// also drops any field not listed here, so an admin cannot set role, balances or ratings.
export const addTutorSchema = z.object({
    body: z.object({
        username: z.string().min(3).max(30),
        email: emailAddress,
        phone: z.string().regex(/^\d{10}$/, 'Phone number must be 10 digits'),
        password: newPassword,
        headline: z.string().max(200).optional(),
        areasOfExpertise: z.string().max(500).optional(),
        bio: z.string().max(2000).optional(),
        highestQualification: z.string().max(200).optional(),
        website: httpUrl.optional(),
        facebook: httpUrl.optional(),
        linkedin: httpUrl.optional(),
        twitter: httpUrl.optional(),
        instagram: httpUrl.optional(),
        github: httpUrl.optional(),
        // Accepted as sent (string from multipart, or boolean) without coercion.
        isBlocked: z.union([z.boolean(), z.string()]).optional(),
        tutorRequest: z.union([z.boolean(), z.string()]).optional(),
    }),
});

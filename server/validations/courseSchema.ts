import { z } from 'zod';
import { STRIPE_LIMITS } from '../config/stripe';
import { toPaise, toRupees } from '../utils/money';

/** The form sends the fee as text. It is stored in rupees, with at most two decimals. */
const courseFee = z.union([z.number(), z.string()]).transform((fee, ctx) => {
    try {
        const paise = toPaise(typeof fee === 'string' ? fee.trim() : fee);
        if (paise === 0 || (paise >= STRIPE_LIMITS.minPaise && paise <= STRIPE_LIMITS.maxPaise)) return toRupees(paise);
    } catch {
        // Reported below.
    }
    ctx.addIssue({
        code: 'custom',
        message: `Course fee must be 0, or between ₹${toRupees(STRIPE_LIMITS.minPaise)} and ₹${toRupees(STRIPE_LIMITS.maxPaise)} with at most two decimals`,
    });
    return z.NEVER;
});

// `validate` keeps only the fields listed here. The owner, approval, status, students and rating of
// a course are never taken from a request.
export const createCourseSchema = z.object({
    body: z.object({
        title: z.string().min(5, 'Title must be at least 5 characters long').max(100),
        subtitle: z.string().min(10, 'Subtitle must be at least 10 characters long').max(200),
        description: z.string().min(20, 'Description must be at least 20 characters long'),
        category: z.string().min(1, 'Category is required'),
        level: z.enum(['Beginner', 'Intermediate', 'Advanced']),
        courseFee,
        language: z.string().min(1, 'Language is required'),
        duration: z.coerce.number().positive('Duration is required'),
        requirements: z.string().min(1, 'Requirements are required'),
        learningPoints: z.string().min(1, 'Learning points are required'),
        targetAudience: z.string().min(1, 'Target audience is required'),
        thumbnail: z.string().optional(),
        trailer: z.string().optional(),
    }),
});

export const updateCourseSchema = z.object({
    params: z.object({
        courseId: z.string().min(1, 'Course ID is required'),
    }),
    body: z.object({
        title: z.string().min(5).max(100).optional(),
        subtitle: z.string().min(10).max(200).optional(),
        description: z.string().min(20).optional(),
        category: z.string().optional(),
        level: z.enum(['Beginner', 'Intermediate', 'Advanced']).optional(),
        courseFee: courseFee.optional(),
        language: z.string().optional(),
        duration: z.coerce.number().positive().optional(),
        requirements: z.string().optional(),
        learningPoints: z.string().optional(),
        targetAudience: z.string().optional(),
        thumbnail: z.string().optional(),
        trailer: z.string().optional(),
    }),
});

/** A course review: a whole-number rating of 1–5 (reject missing, out-of-range and non-numeric),
 * with optional feedback text. Prevents the inflated/negative averages of M-1. */
export const courseRatingSchema = z.object({
    body: z.object({
        rating: z.coerce
            .number()
            .int('Rating must be a whole number')
            .min(1, 'Rating must be between 1 and 5')
            .max(5, 'Rating must be between 1 and 5'),
        feedback: z.string().trim().max(1000).optional(),
    }),
});

export const addLessonSchema = z.object({
    body: z.object({
        courseId: z.string().min(1, 'Course ID is required'),
        lessonTitle: z.string().min(3, 'Lesson title must be at least 3 characters long'),
        lessonDescription: z.string().min(10, 'Lesson description must be at least 10 characters long'),
        lessonVideo: z.string().optional(),
        lessonPdf: z.string().optional(),
    }),
});

import { z } from 'zod';
import dotenv from 'dotenv';
import { logger } from '../utils/logger';

dotenv.config();

const envSchema = z.object({
    PORT: z.string().transform(Number),
    // Not `.url()`, which refuses the address of a replica set: it lists several hosts.
    MONGO_URI: z.string().regex(/^mongodb(\+srv)?:\/\/.+/),
    // Whoever can guess it can log in as anyone.
    JWT_SECRET: z.string().min(32),
    CLIENT_URL: z.string().url().default('http://localhost:3000'),
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    CLOUDINARY_CLOUD_NAME: z.string().min(1),
    CLOUDINARY_API_KEY: z.string().min(1),
    CLOUDINARY_API_SECRET: z.string().min(1),
    STRIPE_SECRET_KEY: z.string().min(1),
    STRIPE_WEBHOOK_SECRET: z.string().regex(/^whsec_.+/),
    EMAIL_USER: z.string().email(),
    EMAIL_PASS: z.string().min(1),
    // How many proxies stand in front of the server. Too few and all visitors share one login limit;
    // too many and a visitor can invent the address that is limited.
    TRUST_PROXY_HOPS: z.string().regex(/^\d$/).default('0').transform(Number),
    ZEGO_APP_ID: z.string().regex(/^\d*$/).optional(),
    ZEGO_SERVER_SECRET: z.union([z.literal(''), z.string().length(32)]).optional(),
});

export const validateEnv = () => {
    try {
        const env = envSchema.parse(process.env);
        logger.info('Environment variables validated successfully.');
        return env;
    } catch (error) {
        if (error instanceof z.ZodError) {
            const missingVars = error.issues.map((issue) => issue.path.join('.')).join(', ');
            logger.error(`❌ Invalid or missing environment variables: ${missingVars}`);
            process.exit(1);
        }
        throw error;
    }
};

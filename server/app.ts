import express from 'express';
import cors from 'cors';
import path from 'path';
import cookieParser from 'cookie-parser';
import compression from 'compression';
import swaggerUi from 'swagger-ui-express';
import userRoutes from './routes/userRoutes';
import adminRoutes from './routes/adminRoutes';
import instructorRoutes from './routes/instructorRoutes';
import { handleStripeWebhook } from './controllers/paymentController';
import { refreshAccessToken } from './controllers/authController';
import { generalRateLimiter } from './middlewares/rateLimiter';
import { rejectMongoOperators } from './middlewares/rejectMongoOperators';
import { errorHandler } from './middlewares/errorHandler';
import { swaggerSpec } from './config/swagger';

/**
 * The Express application, without any side effects (no database connection, no
 * listening socket), so that tests exercise the real middleware order.
 */
const app = express();
app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS ?? 0));

// Must stay above express.json(): Stripe signs the exact bytes it sends, and a parsed body
// can no longer be verified. It is also above the rate limiter, whose per-IP budget could
// otherwise reject genuine payment events; the signature check is what protects this route.
app.post('/stripe-webhook', express.raw({ type: 'application/json' }), handleStripeWebhook);

app.use(cors({
  origin: process.env.CLIENT_URL || 'http://localhost:3000',
  methods: "GET,HEAD,PUT,PATCH,POST,DELETE",
  credentials: true,
}));

app.use(compression());
app.use(cookieParser());
app.use(generalRateLimiter);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(rejectMongoOperators);
app.use('/public', express.static(path.join(__dirname, 'public')));

// API Documentation
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));

app.use('/api/user', userRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/instructor', instructorRoutes);
app.post('/api/refresh-token', refreshAccessToken);
app.use(errorHandler);

export default app;

import dotenv from 'dotenv';
import http from 'http';
import { Server } from 'socket.io';
import connectCloudinary from './config/cloudinary';
import { connectDatabase } from './config/database';
import { validateEnv } from './config/env';
import { logger } from './utils/logger';
import { socketService } from './utils/socketService';

// Validate environment variables at startup before any other imports that might depend on them
validateEnv();

import app from './app';

dotenv.config();

const server = http.createServer(app);

export const io = new Server(server, {
  cors: {
    origin: process.env.CLIENT_URL || 'http://localhost:3000',
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    credentials: true,
  },
});

socketService.init(io);

connectCloudinary();

const PORT = process.env.PORT;
connectDatabase(process.env.MONGO_URI || '')
  .then(() => {
    logger.info('MongoDB connected successfully');
    // Not before: without its indexes, the database could accept a double purchase.
    server.listen(PORT, () => logger.info(`Server running on http://localhost:${PORT}`));
  })
  .catch((err) => {
    logger.error(`MongoDB connection error: ${err}`);
    process.exit(1);
  });

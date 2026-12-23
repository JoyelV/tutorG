import { vi } from 'vitest';
import { testEnv } from './helpers/testEnv';

// Set before any application module loads. dotenv never overrides variables that are
// already set, so a developer's real .env cannot reach the tests.
Object.assign(process.env, testEnv);

// The real logger writes to files under logs/, which tests must not touch.
vi.mock('../utils/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

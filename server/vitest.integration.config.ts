import { defineConfig } from 'vitest/config';

/** Tests that need a real MongoDB replica set. The first run downloads MongoDB (about 600 MB). */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/integration/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
    globalSetup: ['tests/integration/helpers/replicaSet.ts'],
    restoreMocks: true,
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // The failover and fault-injection tests affect the whole replica set.
    fileParallelism: false,
  },
});

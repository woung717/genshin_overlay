import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      'node:sqlite': path.resolve(__dirname, 'tests', 'shims', 'sqlite.cjs'),
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 45000,
    environment: 'node',
  },
});

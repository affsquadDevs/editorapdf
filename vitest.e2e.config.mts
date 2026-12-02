import { defineConfig } from 'vitest/config';
import path from 'node:path';

// Browser-level tests: drive the real tool pages in headless Chrome.
// Needs a running server: E2E_BASE_URL (default http://localhost:3100).
export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/e2e/**/*.e2e.test.ts'],
    testTimeout: 180_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    // The dev server hot-reloads while files are being edited; E2E_RETRY=2 rides that out.
    retry: Number(process.env.E2E_RETRY ?? 0),
  },
});

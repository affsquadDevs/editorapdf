import { defineConfig } from 'vitest/config';
import path from 'node:path';

// Unit tests for the browser-side PDF libraries in app/lib/pdf.
// They run in plain Node (File/Blob are global since Node 20); anything that needs a
// real <canvas> is covered by the headless-Chrome scripts in tests/e2e instead.
export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});

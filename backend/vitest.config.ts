import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    fileParallelism: false,
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
    testTimeout: 30000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      reportsDirectory: '../docs/evidence/coverage',
      include: [
        'src/ccep/**',
        'src/orchestrator/**',
        'src/routes/auth.routes.ts',
        'src/middleware/auth.ts',
        'src/orchestrator/queue/**',
      ],
      // Thresholds measured 2026-12-01 — docs/evidence/coverage/coverage-summary.json
      // Never lower these values.
      thresholds: {
        statements: 85,
        branches: 80,
        functions: 94,
        lines: 85,
      },
    },
  },
});

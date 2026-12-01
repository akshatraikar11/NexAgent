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
  },
});

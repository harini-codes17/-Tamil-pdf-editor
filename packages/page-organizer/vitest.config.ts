import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@chuvadi/document-model': path.resolve(root, '../document-model/src/index.ts'),
      '@chuvadi/commands': path.resolve(root, '../commands/src/index.ts'),
      '@chuvadi/pdf-engine-adapters': path.resolve(root, '../pdf-engine-adapters/src/index.ts'),
      '@chuvadi/viewer': path.resolve(root, '../viewer/src/index.ts'),
      '@chuvadi/test-fixtures': path.resolve(root, '../test-fixtures/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    testTimeout: 30000,
  },
});

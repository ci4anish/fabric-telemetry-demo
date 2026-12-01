import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Workspace packages from source, so tests never depend on a previous build.
export default defineConfig({
  resolve: {
    alias: {
      '@steelview/shared': fileURLToPath(new URL('../shared/src/index.ts', import.meta.url)),
    },
  },
  test: { include: ['src/**/*.test.ts'] },
});

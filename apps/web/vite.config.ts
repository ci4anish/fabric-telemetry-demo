import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

// Workspace packages are consumed from source, so the browser bundle never touches their CommonJS build.
const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@steelview/shared': src('../../packages/shared/src/index.ts'),
      '@steelview/simulator': src('../../packages/simulator/src/index.ts'),
    },
  },
  server: {
    proxy: {
      '/v1': 'http://localhost:3000',
      '/healthz': 'http://localhost:3000',
    },
  },
});

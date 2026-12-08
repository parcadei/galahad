import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const here = (p: string) => decodeURIComponent(new URL(p, import.meta.url).pathname);

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@galahad/shared-types': here('../../packages/shared-types/index.ts'),
      '@galahad/math-core': here('../../packages/math-core/src/index.ts'),
    },
  },
  // Both package aliases resolve to workspace TypeScript sources.
  server: { fs: { allow: [here('../..')] } },
});

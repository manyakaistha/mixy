import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Mixy is 100% client-side: no runtime network requests, every asset is bundled.
export default defineConfig({
  plugins: [react()],
  base: './',
  worker: { format: 'es' },
  build: { target: 'es2022', sourcemap: true },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// `npm run dev` serves the UI with hot reload and forwards API, SSE and video
// to the cluster's frontend (http://localhost:8080, started by scripts/start.ps1).
const backend = process.env.BACKEND_URL ?? 'http://localhost:8080';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'node',
    include: ['src/__tests__/**/*.test.ts'],
  },
  server: {
    port: 5173,
    proxy: {
      '/api':   { target: backend, changeOrigin: true },
      '/media': { target: backend, changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    // hls.js (~500 kB) gets its own long-cached chunk so UI updates stay small
    chunkSizeWarningLimit: 600,
    rollupOptions: { output: { manualChunks: { hls: ['hls.js'] } } },
  },
});

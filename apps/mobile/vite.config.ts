import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [tailwindcss()],
  envDir: false,
  publicDir: 'public',
  server: { host: '127.0.0.1', port: 1430, strictPort: true },
  build: { assetsInlineLimit: 0, target: 'chrome105', sourcemap: false },
});

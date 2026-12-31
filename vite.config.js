import { defineConfig } from 'vite';

// base './' so the built app works from any folder or URL path.
export default defineConfig({
  base: './',
  // /api goes to the Rust server (see README); HOME3D_API_PORT changes the port it is expected on.
  server: { port: 8761, strictPort: true, proxy: { '/api': `http://127.0.0.1:${process.env.HOME3D_API_PORT || 8780}` } },
  preview: { port: 8762, strictPort: true },
  build: { chunkSizeWarningLimit: 800 }, // three.js alone is ~550 kB
});

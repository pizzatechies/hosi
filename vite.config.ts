import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Fonts, icons and scripts are all bundled: the running system never contacts another site.
export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true, chunkSizeWarningLimit: 700 },
  server: { port: 5173, proxy: { '/api': process.env.API ?? 'http://localhost:3000' } },
})

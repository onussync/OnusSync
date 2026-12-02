import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    fs: {
      // Allow importing shared framework-free widget client/controller modules from ../chat-widget.
      allow: ['.', '../chat-widget', '../packages/branding'],
    },
  },
})

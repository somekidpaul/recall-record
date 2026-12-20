import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5176 },
  /* Some tests recompute the whole feed. The default five seconds was reached on
     a busy laptop, and a timeout on a slow runner would stop the weekly update. */
  test: { testTimeout: 60_000 },
})

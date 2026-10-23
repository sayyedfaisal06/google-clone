import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// https://vite.dev/config/
export default defineConfig({
  // The router plugin must come before the React plugin.
  plugins: [tanstackRouter({ target: 'react', autoCodeSplitting: true }), react()],
  // The suite is the way in, on the usual port; the apps it links to are next to it (doc 5174,
  // spreadsheet 5175).
  server: { port: 5173 },
});

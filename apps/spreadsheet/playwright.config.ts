import { defineConfig, devices } from '@playwright/test';

import { API_PORT } from './e2e/grid.ts';

const PORT = 4174;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'on-first-retry',
  },
  projects: [
    // Desktop Chrome's user agent is Windows, so shortcuts use Ctrl whatever machine runs the tests.
    { name: 'desktop', use: { ...devices['Desktop Chrome'] }, testIgnore: /touch\.spec\.ts/ },
    { name: 'touch', use: { ...devices['Pixel 7'] }, testMatch: /touch\.spec\.ts/ },
  ],
  webServer: [
    {
      // The API server, keeping spreadsheets in memory.
      command: 'pnpm exec tsx src/index.ts',
      cwd: '../server',
      url: `http://localhost:${API_PORT}/health`,
      env: {
        PORT: String(API_PORT),
        DATABASE_PATH: ':memory:',
        CORS_ORIGINS: `http://localhost:${PORT}`,
        API_RATE_LIMIT_MAX: '100000',
        AUTH_RATE_LIMIT_MAX: '100000',
        // Links' cards don't send the server off to read web pages.
        LINK_PREVIEWS: 'false',
        LOG_LEVEL: 'warn',
      },
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `pnpm exec vite --port ${PORT} --strictPort`,
      url: `http://localhost:${PORT}`,
      env: { VITE_API_URL: `http://localhost:${API_PORT}` },
      reuseExistingServer: !process.env.CI,
    },
  ],
});

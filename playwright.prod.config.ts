import { defineConfig, devices } from '@playwright/test';

/**
 * Production check: the real-app spec against the BUILT site (dist/ via `vite preview`), which is
 * what users get. The print/scan simulator page only exists on the dev server, so that runs on a
 * second origin (HELPER_ORIGIN). Off-origin requests from the app page fail the test.
 */
const APP = Number(process.env.MIXY_PROD_PORT ?? 5182);
const HELPER = Number(process.env.MIXY_HELPER_PORT ?? 5183);
process.env.HELPER_ORIGIN = `http://localhost:${HELPER}`;

export default defineConfig({
  testDir: './e2e',
  testMatch: ['app.spec.ts'],
  timeout: 240_000,
  reporter: [['list']],
  use: { baseURL: `http://localhost:${APP}`, acceptDownloads: true, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: `npm run build && npx vite preview --port ${APP} --strictPort`,
      url: `http://localhost:${APP}`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: `npx vite --port ${HELPER} --strictPort`,
      url: `http://localhost:${HELPER}`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});

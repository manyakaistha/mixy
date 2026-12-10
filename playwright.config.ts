import { defineConfig, devices } from '@playwright/test';

// Each worktree may run its own suite at once: pick a port per checkout with MIXY_E2E_PORT, and never
// silently reuse a server that might belong to a different checkout (set MIXY_E2E_REUSE=1 to opt in).
const PORT = Number(process.env.MIXY_E2E_PORT ?? 5179);

/**
 * End-to-end tests run against the Vite dev server in real Chromium.
 * Harness pages for module-level browser tests live in e2e/harness/*.html (served by Vite).
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 120_000,
  fullyParallel: false,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    acceptDownloads: true,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    // Opt-in cross-browser run: MIXY_ALL_BROWSERS=1 npx playwright test e2e/app.spec.ts
    ...(process.env.MIXY_ALL_BROWSERS
      ? [
          { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
          { name: 'webkit', use: { ...devices['Desktop Safari'] } },
        ]
      : []),
  ],
  webServer: {
    command: `npx vite --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: process.env.MIXY_E2E_REUSE === '1',
    timeout: 60_000,
  },
});

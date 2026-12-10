/**
 * Scan-only Playwright config: same as the root config but on a private port that never reuses
 * an existing server. Sibling worktrees run their own Vite on the shared port 5179, and
 * `reuseExistingServer: true` would otherwise test *their* checkout (or die when they stop).
 *   npx playwright test -c e2e/harness/scan.playwright.config.ts
 */
import { defineConfig } from '@playwright/test';
import base from '../../playwright.config';

const PORT = Number(process.env.SCAN_E2E_PORT ?? 5281);

export default defineConfig({
  ...base,
  testDir: '..',
  testMatch: 'scan.spec.ts',
  outputDir: '../../test-results/scan-e2e',
  use: { ...base.use, baseURL: `http://localhost:${PORT}` },
  webServer: {
    command: `npx vite --port ${PORT} --strictPort`,
    cwd: '../..',
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});

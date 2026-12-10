import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * UI walkthrough in real Chromium with the dev mocks (?mock=1):
 * footage → frames → sheets (PDF download) → scan (ok / no-code / no-sheet + manual corners)
 * → timeline (hold edit) → export (zip download) → reload → project persisted.
 *
 * `SHOTS=1 npx playwright test e2e/ui.spec.ts` also writes design screenshots to docs/screenshots/.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const VIDEO = path.join(here, 'fixtures/sample-16x9.mp4');
const SHOT_DIR = path.join(here, '../docs/screenshots');
// 1×1 PNG: the mock scanner ignores pixels and returns its three canned pages.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');

// Several worktrees share this machine and port 5179; set UI_BASE_URL to target a specific dev server.
if (process.env.UI_BASE_URL) test.use({ baseURL: process.env.UI_BASE_URL });

const STEPS = ['footage', 'frames', 'sheets', 'scan', 'timeline', 'export'] as const;

async function gotoStep(page: Page, step: (typeof STEPS)[number]) {
  await page.locator(`[data-step="${step}"]`).click();
  await expect(page.locator(`[data-step="${step}"]`)).toHaveAttribute('aria-current', 'step');
}

/** Cheap a11y lint: every control has an accessible name and focusable things are reachable. */
async function unlabeledControls(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const bad: string[] = [];
    const name = (el: Element) => {
      const aria = el.getAttribute('aria-label') || el.getAttribute('title');
      if (aria) return aria;
      const by = el.getAttribute('aria-labelledby');
      if (by) return by.split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
      if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
        if (el.labels && el.labels.length) return Array.from(el.labels).map((l) => l.textContent).join(' ');
        return '';
      }
      return (el as HTMLElement).innerText || el.textContent || '';
    };
    const sel = 'button, [role="button"], [role="radio"], [role="option"], [role="slider"], [role="switch"], input:not([type="file"]):not([hidden]), select, a[href]';
    for (const el of Array.from(document.querySelectorAll(sel))) {
      if ((el as HTMLElement).closest('[aria-hidden="true"]')) continue;
      if (!name(el).trim()) bad.push(el.outerHTML.slice(0, 120));
    }
    return bad;
  });
}

async function waitSaved(page: Page) {
  await expect(page.getByTestId('save-state')).toHaveAttribute('data-state', 'saved', { timeout: 10_000 });
}

test('walks all six steps and persists the project', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Vite's dev-only dependency re-optimisation (504 "Outdated Optimize Dep") is server noise, not an app error.
  page.on('console', (m) => m.type() === 'error' && !m.text().includes('Outdated Optimize Dep') && errors.push(m.text()));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?mock=1');
  // first load can be slow while Vite optimises deps
  await expect(page.locator('.app')).toHaveAttribute('data-ready', '1', { timeout: 30_000 });

  // 1 · Footage
  await expect(page.getByRole('heading', { name: 'Footage' })).toBeVisible();
  await page.getByTestId('video-input').first().setInputFiles(VIDEO);
  await expect(page.getByText('Resolution')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('project-name')).toHaveText('sample-16x9');
  await page.getByRole('button', { name: 'Choose frames' }).click();

  // 2 · Frames (12 fps × 4 s = 48)
  await expect(page.getByTestId('planned-frames')).toHaveText('48');
  await page.getByTestId('extract').click();
  await expect(page.getByTestId('frame-grid').locator('.thumb')).toHaveCount(48, { timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Lay out sheets' })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Lay out sheets' }).click();

  // 3 · Sheets
  await expect(page.getByTestId('sheet-preview')).toBeVisible();
  await expect(page.getByTestId('stat-per-sheet')).toHaveText('8');
  await expect(page.getByTestId('stat-sheets')).toHaveText('6');
  await expect(page.getByTestId('sheet-preview').locator('image')).toHaveCount(8);
  // planSheets RangeError → error state, dashes, no PDF
  await page.getByRole('switch', { name: 'Custom grid' }).click();
  await page.getByLabel('Columns').fill('12');
  await page.getByLabel('Columns').press('Enter');
  await page.getByLabel('Rows').fill('16');
  await page.getByLabel('Rows').press('Enter');
  await expect(page.getByTestId('sheet-error')).toBeVisible();
  await expect(page.getByTestId('stat-per-sheet')).toHaveText('—');
  await expect(page.getByTestId('download-pdf')).toBeDisabled();
  await page.getByRole('switch', { name: 'Custom grid' }).click();
  await expect(page.getByTestId('stat-per-sheet')).toHaveText('8');
  // requested frame width too large → clamped flag
  await page.getByRole('radio', { name: 'Set width' }).click();
  await page.getByRole('spinbutton', { name: 'Frame width' }).fill('200');
  await page.getByRole('spinbutton', { name: 'Frame width' }).press('Enter');
  await expect(page.getByText('Too big for this grid')).toBeVisible();
  await page.getByRole('radio', { name: 'Auto (largest)' }).click();
  await expect(page.getByText('Too big for this grid')).toHaveCount(0);

  const pdfDownload = page.waitForEvent('download');
  await page.getByTestId('download-pdf').click();
  const pdf = await pdfDownload;
  expect(pdf.suggestedFilename()).toBe('sample-16x9-sheets.pdf');

  // 4 · Scan
  await gotoStep(page, 'scan');
  await page.getByTestId('scan-input').setInputFiles({ name: 'scan-batch.png', mimeType: 'image/png', buffer: PNG });
  const cards = page.getByTestId('scan-page');
  await expect(cards).toHaveCount(3, { timeout: 30_000 });
  await expect(page.locator('[data-kind="ok"] [data-testid="page-status"]')).toHaveText('Sheet 1 of 6 ✓');
  await expect(page.locator('[data-kind="no-code"] [data-testid="page-status"]')).toHaveText('Couldn’t read the code. Which sheet is this?');
  await expect(page.locator('[data-kind="no-sheet"] [data-testid="page-status"]')).toContainText('No sheet found');
  await expect(page.getByTestId('coverage')).toContainText('8');

  // no-code → pick sheet 2
  await page.locator('[data-kind="no-code"]').getByTestId('sheet-picker').selectOption('1');
  await page.locator('[data-kind="no-code"]').getByTestId('apply-sheet').click();
  await expect(page.locator('[data-kind="no-code"] [data-testid="page-status"]')).toHaveText('Sheet 2 of 6 ✓');

  // no-sheet → manual corner editor
  await page.locator('[data-kind="no-sheet"]').getByTestId('place-corners').click();
  const editor = page.getByTestId('corner-editor');
  await expect(editor).toBeVisible();
  const handle = editor.locator('[data-corner="tl"]');
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 12, box.y + box.height / 2 + 9, { steps: 4 });
  await page.mouse.up();
  await handle.focus();
  await page.keyboard.press('ArrowRight');
  await page.getByTestId('corner-panel').getByTestId('sheet-picker').selectOption('2');
  await page.getByTestId('apply-corners').click();
  await expect(page.locator('[data-kind="no-sheet"] [data-testid="page-status"]')).toHaveText('Sheet 3 of 6 ✓');
  await expect(page.getByTestId('stat-drawings')).toHaveText('24');
  await expect(page.getByTestId('coverage')).toContainText('24');

  // 5 · Timeline: hold edit
  await page.getByRole('button', { name: 'Open timeline' }).click();
  const films = page.getByTestId('filmstrip').getByRole('option');
  await expect(films).toHaveCount(24);
  await expect(page.getByTestId('stat-output-frames')).toHaveText('48');
  await films.first().click();
  await page.getByRole('radiogroup', { name: 'Hold' }).getByRole('radio', { name: '×3' }).click();
  await expect(films.first()).toContainText('×3');
  await expect(page.getByTestId('stat-output-frames')).toHaveText('49');
  // shift-range select + keyboard hold
  await films.nth(2).click({ modifiers: ['Shift'] });
  await expect(page.getByTestId('filmstrip').locator('[aria-selected="true"]')).toHaveCount(3);
  // keyboard-only: arrow to the next drawing, '4' sets its hold, Alt+→ moves it
  await films.first().click();
  await page.keyboard.press('ArrowRight');
  await expect(films.nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('4');
  await expect(films.nth(1)).toContainText('×4');
  await page.keyboard.press('Alt+ArrowRight');
  await expect(films.nth(2)).toContainText('×4');
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(films.nth(1)).toContainText('×4');
  await page.keyboard.press('2');
  await expect(page.getByTestId('stat-output-frames')).toHaveText('49');
  await page.getByTestId('play').click();
  await page.waitForTimeout(300);
  await page.getByTestId('play').click();

  // 6 · Export: frames as zip
  await gotoStep(page, 'export');
  await expect(page.getByTestId('frames-card')).toBeVisible();
  const zipDownload = page.waitForEvent('download');
  await page.getByTestId('download-zip').click();
  const zip = await zipDownload;
  expect(zip.suggestedFilename()).toBe('sample-16x9-frames.zip');

  // Persistence
  await waitSaved(page);
  await page.reload();
  await expect(page.locator('.app')).toHaveAttribute('data-ready', '1');
  await expect(page.getByTestId('project-name')).toHaveText('sample-16x9');
  await expect(page.locator('[data-step="export"]')).toHaveAttribute('aria-current', 'step');
  await gotoStep(page, 'timeline');
  await expect(page.getByTestId('filmstrip').getByRole('option')).toHaveCount(24);
  await expect(page.getByTestId('filmstrip').getByRole('option').first()).toContainText('×3');
  await gotoStep(page, 'scan');
  await expect(page.getByTestId('scan-page')).toHaveCount(3);
  await expect(page.getByTestId('stat-drawings')).toHaveText('24');
  await gotoStep(page, 'frames');
  await expect(page.getByTestId('frame-grid').locator('.thumb img')).toHaveCount(48);

  for (const step of STEPS) {
    await gotoStep(page, step);
    expect(await unlabeledControls(page), `unlabelled controls on ${step}`).toEqual([]);
  }

  expect(errors).toEqual([]);

  if (process.env.SHOTS) await captureScreens(page);
});

test('boots without mocks and every step renders with partial data', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await expect(page.locator('.app')).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  // A fresh project with no footage: every step must still render (empty states, no crash).
  for (const step of STEPS) {
    await gotoStep(page, step);
    await expect(page.locator('#step-title')).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test('creates, renames and deletes projects with a confirm', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Vite's dev-only dependency re-optimisation (504 "Outdated Optimize Dep") is server noise, not an app error.
  page.on('console', (m) => m.type() === 'error' && !m.text().includes('Outdated Optimize Dep') && errors.push(m.text()));
  await page.goto('/?mock=1');
  await expect(page.locator('.app')).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  const rename = async (name: string) => {
    await page.getByTestId('project-switcher').click();
    await page.getByTestId('project-rename').fill(name);
    await page.getByTestId('project-rename').press('Enter');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('project-name')).toHaveText(name);
  };
  await rename('Keep me');
  await page.getByTestId('project-switcher').click();
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page.getByTestId('project-name')).toHaveText('Untitled project');
  await rename('Delete me');
  await page.getByTestId('project-switcher').click();
  await page.getByRole('button', { name: 'Delete project: Delete me' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete “Delete me”?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Delete project' }).click();
  await expect(page.getByTestId('project-name')).toHaveText('Keep me');
  await expect(page.getByText('This step hit a snag')).toHaveCount(0);
  await page.getByTestId('project-switcher').click();
  await expect(page.locator('.switcher__row')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await waitSaved(page);
  await page.reload();
  await expect(page.locator('.app')).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(page.getByTestId('project-name')).toHaveText('Keep me');
  await page.getByTestId('project-switcher').click();
  await expect(page.locator('.switcher__row')).toHaveCount(1);
  expect(errors).toEqual([]);
});

async function captureScreens(page: Page) {
  const shoot = async (name: string) => {
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) });
  };
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
      localStorage.setItem('mixy:theme', t);
    }, theme);
    for (const [i, step] of STEPS.entries()) {
      await gotoStep(page, step);
      if (step === 'timeline') await page.getByTestId('filmstrip').getByRole('option').nth(4).click();
      await shoot(`${i + 1}-${step}-${theme}`);
    }
    // the manual corner editor
    await gotoStep(page, 'scan');
    await page.locator('[data-kind="no-sheet"]').getByRole('button', { name: 'Adjust corners' }).click();
    await shoot(`4b-scan-corners-${theme}`);
    await page.getByRole('button', { name: 'Close corner editor' }).click();
  }
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
    localStorage.setItem('mixy:theme', 'light');
  });
  await page.setViewportSize({ width: 760, height: 1100 });
  await gotoStep(page, 'sheets');
  await shoot('narrow-760-sheets-light');
  await gotoStep(page, 'timeline');
  await shoot('narrow-760-timeline-light');
  // Empty state of a fresh project
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByTestId('project-switcher').click();
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page.getByTestId('project-name')).toHaveText('Untitled project');
  await shoot('0-empty-light');
}

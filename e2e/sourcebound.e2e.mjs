import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const WEB_URL = process.env.E2E_WEB_URL ?? 'http://localhost:3100';
const SCREENSHOTS_DIR = path.resolve('docs/screenshots');
const FIXTURES_DIR = path.resolve('fixtures');

async function shot(page, name) {
  const target = path.join(SCREENSHOTS_DIR, name);
  await page.screenshot({ path: target, fullPage: true });
  console.log(`Captured ${name}`);
}

async function main() {
  await fs.mkdir(SCREENSHOTS_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const page = await context.newPage();
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error('[browser console.error]', msg.text());
  });
  page.on('response', (res) => {
    if (res.status() >= 400) console.error('[browser http error]', res.status(), res.url());
  });

  const ts = Date.now();
  const user1Email = `alice-${ts}@example.com`;
  const user2Email = `bob-${ts}@example.com`;
  const password = 'Password123!';

  // 1. Signup
  await page.goto(`${WEB_URL}/signup`, { waitUntil: 'networkidle' });
  await page.fill('input[type="email"]', user1Email);
  await page.fill('input[type="password"]', password);
  await shot(page, '01-signup.png');
  await page.click('button[type="submit"]');
  await page.waitForURL(`${WEB_URL}/`);

  // 2. Empty library
  await page.getByText('No documents yet. Upload a PDF above to get started.').waitFor();
  await shot(page, '02-empty-library.png');

  // 3. Upload processing (capture before 1.5s poll switches to Ready)
  const fileInputs = page.locator('input[type="file"]');
  await fileInputs.first().setInputFiles(path.join(FIXTURES_DIR, 'sample-tables.pdf'));
  await page.getByText('Processing').first().waitFor({ timeout: 5000 });
  await shot(page, '03-upload-processing.png');

  // 4. Document ready
  await page.getByText('Ready').first().waitFor({ timeout: 15000 });
  await shot(page, '04-document-ready.png');

  // 5. Cited answer
  const questionInput = page.getByPlaceholder('Ask a question about your documents…');
  await questionInput.fill('Who is the Director for North America?');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.getByText('Elena Vance').first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(300);
  await shot(page, '05-cited-answer.png');

  // 6. Citation panel open
  const citationChip = page.locator('button', { hasText: 'sample-tables.pdf' }).first();
  await citationChip.click();
  await page.getByLabel('Close citation panel').waitFor();
  await shot(page, '06-citation-panel-open.png');
  await page.getByLabel('Close citation panel').click();

  // 7. "Not found" refusal
  await questionInput.fill('What is the capital of France?');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.getByText("I couldn't find this in your documents.").first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(300);
  await shot(page, '07-not-found-refusal.png');

  // 8. Replace-version prompt (upload same filename sample-tables.pdf)
  await fileInputs.first().setInputFiles(path.join(FIXTURES_DIR, 'sample-tables.pdf'));
  await page.getByRole('button', { name: 'Replace existing' }).waitFor({ timeout: 5000 });
  await shot(page, '08-replace-version-prompt.png');

  // 9. Updating state -> replace with sample-tables-v2.pdf via "Upload new version"
  await page.getByRole('button', { name: 'Cancel' }).click();
  const [fileChooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Upload new version' }).first().click(),
  ]);
  await fileChooser.setFiles(path.join(FIXTURES_DIR, 'sample-tables-v2.pdf'));
  await page.getByText('Updating').first().waitFor({ timeout: 5000 });
  await shot(page, '09-updating-state.png');

  // 10. New version answering correctly
  await page.getByText('v2').first().waitFor({ timeout: 15000 });
  await questionInput.fill('What is the updated travel meal per diem?');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.getByText('$80').first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(300);
  await shot(page, '10-new-version-answering.png');

  // 11. Failed upload with reason (corrupt.pdf)
  await fileInputs.first().setInputFiles(path.join(FIXTURES_DIR, 'corrupt.pdf'));
  await page.getByText('Failed').first().waitFor({ timeout: 15000 });
  await shot(page, '11-failed-upload-with-reason.png');

  // 12. Delete confirmation
  await page.getByRole('button', { name: 'Delete', exact: true }).first().click();
  await page.getByRole('button', { name: 'Delete permanently' }).waitFor();
  await shot(page, '12-delete-confirmation.png');

  // 13. Deleted document gone
  await page.getByRole('button', { name: 'Delete permanently' }).click();
  await page.waitForTimeout(500);
  // Delete the remaining document too so library is empty
  const remainingDelete = page.getByRole('button', { name: 'Delete', exact: true });
  if ((await remainingDelete.count()) > 0) {
    await remainingDelete.first().click();
    await page.getByRole('button', { name: 'Delete permanently' }).click();
    await page.getByText('No documents yet. Upload a PDF above to get started.').waitFor({ timeout: 5000 });
  }
  await shot(page, '13-deleted-document-gone.png');

  // 14. Second account seeing an empty library
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.goto(`${WEB_URL}/signup`, { waitUntil: 'networkidle' });
  await page.fill('input[type="email"]', user2Email);
  await page.fill('input[type="password"]', password);
  await page.click('button[type="submit"]');
  await page.waitForURL(`${WEB_URL}/`);
  await page.getByText('No documents yet. Upload a PDF above to get started.').waitFor();
  await shot(page, '14-second-account-empty-library.png');

  await browser.close();
  console.log('E2E Playwright run completed: all 14 screenshots captured.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});


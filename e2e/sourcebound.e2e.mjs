import fs from 'node:fs/promises';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { chromium } from 'playwright';

const WEB_URL = process.env.E2E_WEB_URL ?? 'http://localhost:3100';
const SCREENSHOTS_DIR = path.resolve('docs/screenshots/ui-v2');
const FIXTURES_DIR = path.resolve('fixtures');
const AXE_REPORT_PATH = path.resolve('docs/reports/axe-report.txt');

async function shot(page, name) {
  await fs.mkdir(SCREENSHOTS_DIR, { recursive: true });
  const target = path.join(SCREENSHOTS_DIR, name);
  await page.screenshot({ path: target, fullPage: true });
  console.log(`Captured ${name}`);
}

async function runAxeAudit(page, label, auditLog) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  const severe = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  auditLog.push(
    `[AXE] ${label}: total_violations=${results.violations.length}, serious_or_critical=${severe.length}`,
  );
  for (const v of severe) {
    auditLog.push(`  - [${v.impact}] ${v.id}: ${v.help} (${v.nodes.length} nodes)`);
  }
  return severe.length;
}

async function main() {
  await fs.mkdir(SCREENSHOTS_DIR, { recursive: true });
  await fs.mkdir(path.dirname(AXE_REPORT_PATH), { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const page = await context.newPage();
  const auditLog = [
    'Sourcebound UI v2 Accessibility Audit (@axe-core/playwright)',
    'Note: Embeddings use live Voyage AI (voyage-4); chat LLM uses FakeLlmProvider.',
    '--------------------------------------------------------------------------------',
  ];

  let severeViolations = 0;

  const ts = Date.now();
  const user1Email = `alice-v2-${ts}@example.com`;
  const user2Email = `bob-v2-${ts}@example.com`;
  const password = 'Password123!';

  // 0. Landing page (light)
  await page.goto(`${WEB_URL}/`, { waitUntil: 'networkidle' });
  await page.getByText('Private document intelligence you can').waitFor();
  severeViolations += await runAxeAudit(page, 'landing-light', auditLog);
  await shot(page, '00-landing-light.png');

  // 1. Auth split (Signup + Login light)
  await page.goto(`${WEB_URL}/login`, { waitUntil: 'networkidle' });
  severeViolations += await runAxeAudit(page, 'login-light', auditLog);
  await shot(page, '01-login-light.png');

  await page.goto(`${WEB_URL}/signup`, { waitUntil: 'networkidle' });
  await page.fill('input[type="email"]', user1Email);
  await page.fill('input[type="password"]', password);
  severeViolations += await runAxeAudit(page, 'signup-light', auditLog);
  await shot(page, '02-signup-light.png');
  await page.click('button[type="submit"]');
  await page.waitForURL(`${WEB_URL}/`);

  // 2. Empty library (light)
  await page.getByText('No documents yet. Upload a PDF, TXT, Markdown, or DOCX file above to get started.').waitFor();
  severeViolations += await runAxeAudit(page, 'empty-library-light', auditLog);
  await shot(page, '03-empty-library-light.png');

  // 3. Upload & Document Ready
  const fileInputs = page.locator('input[type="file"]');
  await fileInputs.first().setInputFiles(path.join(FIXTURES_DIR, 'sample-tables.pdf'));
  await page.getByText('Ready').first().waitFor({ timeout: 60000 });
  await shot(page, '04-document-ready-light.png');

  // 4. Cited answer + Citation panel open (light)
  const questionInput = page.getByPlaceholder('Ask a question about your documents…');
  await questionInput.fill('Who is the Director for North America?');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.getByText('Elena Vance').first().waitFor({ timeout: 50000 });
  await page.waitForTimeout(300);

  const citationChip = page.locator('button', { hasText: 'sample-tables.pdf' }).first();
  await citationChip.click();
  await page.locator('button[aria-label="Close citation panel"]:visible').waitFor();
  severeViolations += await runAxeAudit(page, 'cited-chat-and-panel-light', auditLog);
  await shot(page, '05-cited-answer-and-panel-light.png');

  // 5. Switch to Dark theme and capture
  await page.getByLabel('Switch theme to Dark').click();
  await page.waitForTimeout(250);
  severeViolations += await runAxeAudit(page, 'cited-chat-and-panel-dark', auditLog);
  await shot(page, '06-cited-answer-and-panel-dark.png');
  await page.locator('button[aria-label="Close citation panel"]:visible').click();

  // 6. Refusal state (dark) - pace 21s for Voyage free tier (3 RPM)
  await page.waitForTimeout(21000);
  await questionInput.fill('What is the capital of France?');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.getByText("I couldn't find this in your documents.").first().waitFor({ timeout: 50000 });
  await page.waitForTimeout(300);
  await shot(page, '07-not-found-refusal-dark.png');

  // Switch back to Light for remaining flows
  await page.getByLabel('Switch theme to Light').click();
  await page.waitForTimeout(200);

  // 7. Duplicate-name Replace prompt
  await fileInputs.first().setInputFiles(path.join(FIXTURES_DIR, 'sample-tables.pdf'));
  await page.getByRole('button', { name: 'Replace existing' }).waitFor({ timeout: 5000 });
  await shot(page, '08-replace-version-prompt-light.png');
  await page.getByRole('button', { name: 'Cancel' }).click();

  // 8. Kebab menu -> Upload new version -> Updating -> v2 Ready
  await page.waitForTimeout(21000);
  await page.getByLabel('Actions for sample-tables.pdf').click();
  const [fileChooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('menuitem', { name: 'Upload new version' }).click(),
  ]);
  await fileChooser.setFiles(path.join(FIXTURES_DIR, 'sample-tables-v2.pdf'));
  await page.getByText('Updating').first().waitFor({ timeout: 5000 });
  await shot(page, '09-updating-state-light.png');
  await page.getByText('v2').first().waitFor({ timeout: 50000 });

  // 9. Failed upload with readable reason
  await fileInputs.first().setInputFiles(path.join(FIXTURES_DIR, 'corrupt.pdf'));
  await page.getByText('Failed').first().waitFor({ timeout: 60000 });
  await shot(page, '10-failed-upload-light.png');

  // 10. Delete confirmation dialog
  await page.getByLabel('Actions for corrupt.pdf').click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'Delete permanently' }).waitFor();
  severeViolations += await runAxeAudit(page, 'delete-dialog-light', auditLog);
  await shot(page, '11-delete-confirmation-light.png');
  await page.getByRole('button', { name: 'Delete permanently' }).click();
  await page.waitForTimeout(400);

  // 11. Mobile 390px viewport (chat + citation bottom sheet + library drawer)
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);
  severeViolations += await runAxeAudit(page, 'mobile-390-chat-light', auditLog);
  await shot(page, '12-mobile-390-chat.png');

  await page.locator('button', { hasText: 'sample-tables.pdf' }).first().click();
  await page.locator('button[aria-label="Close citation panel"]:visible').waitFor();
  await shot(page, '13-mobile-390-citation-sheet.png');
  await page.locator('button[aria-label="Close citation panel"]:visible').click();

  await page.getByLabel('Open document library').click();
  await page.waitForTimeout(200);
  await shot(page, '14-mobile-390-library-drawer.png');
  await page.getByLabel('Close document library').click();

  // 12. Second account isolated empty library
  const ctx2 = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const page2 = await ctx2.newPage();
  await page2.goto(`${WEB_URL}/signup`, { waitUntil: 'networkidle' });
  await page2.fill('input[type="email"]', user2Email);
  await page2.fill('input[type="password"]', password);
  await page2.click('button[type="submit"]');
  await page2.waitForURL(`${WEB_URL}/`);
  await page2.getByText('No documents yet. Upload a PDF, TXT, Markdown, or DOCX file above to get started.').waitFor();
  await shot(page2, '15-second-account-empty-library.png');

  await ctx2.close();
  await browser.close();

  auditLog.push('--------------------------------------------------------------------------------');
  auditLog.push(`TOTAL serious/critical violations: ${severeViolations}`);
  await fs.writeFile(AXE_REPORT_PATH, auditLog.join('\n') + '\n', 'utf8');
  console.log(auditLog.join('\n'));

  if (severeViolations > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

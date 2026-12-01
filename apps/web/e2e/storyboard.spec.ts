import { expect, test } from '@playwright/test';

const BEATS = [
  'job-arrives',
  'job-splits',
  'operator-carries',
  'machine-runs',
  'link-cut',
  'restore-drains',
  'event-drops',
  'server-flash',
  'machine-goes-stale',
  'operation-done',
  'run-starts-stops',
];

// The end state of each beat; `still=1` skips Motion's animations, so the frame does not depend on
// where a spring happens to be when the screenshot is taken.
for (const beat of BEATS) {
  test(`end state: ${beat}`, async ({ page }) => {
    await page.goto(`http://localhost:5175/dev/storyboard?beat=${beat}&autoplay=1&still=1`);
    await page.waitForFunction(
      () =>
        (window as unknown as { __storyboard?: { status: string } }).__storyboard?.status ===
        'done',
      null,
      {
        timeout: 100_000,
      },
    );
    await page.waitForTimeout(300);
    await expect(page.locator('[data-stage]')).toHaveScreenshot(`${beat}.png`);
  });
}

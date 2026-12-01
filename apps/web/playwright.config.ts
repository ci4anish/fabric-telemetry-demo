import { defineConfig, devices } from '@playwright/test';

/**
 * Key-frame baselines of the motion storyboard (plan 10.1): `npm run motion:baselines`
 * (add `-- --update-snapshots` after an intended change). The storyboard is dev-only, so the
 * config starts the Vite dev server; no api is needed (the storyboard plays against a fake server).
 */
export default defineConfig({
  testDir: './e2e',
  snapshotPathTemplate: '{testDir}/baselines/{arg}{ext}',
  timeout: 120_000,
  use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, trace: 'off' },
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.02, animations: 'disabled' } },
  webServer: {
    command: 'npx vite --port 5175 --strictPort',
    url: 'http://localhost:5175/dev/storyboard',
    reuseExistingServer: true,
  },
});

#!/usr/bin/env node
// Motion review harness (plan 10.1): `npm run motion:capture`.
//
// For every storyboard beat: a screenshot every 100 ms composed into a contact sheet (one image,
// frames labelled with beat time) and a video. Then a 2-minute normal shift with disturbances,
// recorded, with a frame-time probe (requestAnimationFrame deltas, long tasks over 50 ms).
// The shift runs in the real app when an api answers at MOTION_API (default
// http://localhost:3000), otherwise as the storyboard's self-contained shift.
//
// Output: artifacts/motion/ (git-ignored): <beat>.contact.png, <beat>.webm, shift.webm, report.md.
// Needs Chromium for Playwright: `npx playwright install --with-deps chromium`.
import { spawn } from 'node:child_process';
import { mkdir, readFile, rm, writeFile, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const OUT = path.resolve('artifacts/motion');
const PORT = Number(process.env.MOTION_PORT ?? 5174);
const BASE = process.env.MOTION_URL ?? `http://localhost:${PORT}`;
const API = process.env.MOTION_API ?? 'http://localhost:3000';
const VIEW = { width: 1440, height: 900 };
const FRAME_MS = 100;
const only = process.argv.slice(2);

/** The web dev server (the storyboard exists only in development builds). */
async function startVite() {
  if (process.env.MOTION_URL) return null;
  const vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], {
    cwd: 'apps/web',
    stdio: 'ignore',
  });
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(BASE)).ok) return vite;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  vite.kill();
  throw new Error(`vite did not start on ${BASE}`);
}

const probeScript = () => {
  const deltas = [];
  const longTasks = [];
  let last = performance.now();
  let t0 = performance.now();
  const loop = (t) => {
    deltas.push(t - last);
    last = t;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  try {
    new PerformanceObserver((list) =>
      list
        .getEntries()
        .forEach((e) => longTasks.push({ duration: e.duration, at: e.startTime - t0 })),
    ).observe({ type: 'longtask', buffered: true });
  } catch {
    /* no long-task API */
  }
  window.__probe = {
    reset() {
      deltas.length = 0;
      longTasks.length = 0;
      last = performance.now();
      t0 = last;
    },
    read: () => ({ deltas: [...deltas], longTasks: [...longTasks] }),
  };
};

async function contactSheet(browser, beat, frames) {
  const cells = frames
    .map(
      (f) =>
        `<figure><img src="data:image/jpeg;base64,${f.jpeg.toString('base64')}"><figcaption>t = ${(f.t / 1000).toFixed(1)} s</figcaption></figure>`,
    )
    .join('');
  const html = `<!doctype html><style>
    body{margin:0;padding:16px;font:13px 'IBM Plex Mono',monospace;background:#fff}
    h1{font:600 18px system-ui;margin:0 0 12px}
    .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
    figure{margin:0;border:1px solid #dde1e6}img{display:block;width:100%}
    figcaption{padding:2px 6px;background:#f4f5f7}</style>
    <h1>${beat.title} · ${frames.length} frames every ${FRAME_MS} ms</h1><div class="grid">${cells}</div>`;
  const page = await browser.newPage({ viewport: { width: 2400, height: 800 } });
  await page.setContent(html);
  const file = path.join(OUT, `${beat.id}.contact.png`);
  await page.screenshot({ path: file, fullPage: true });
  await page.close();
  return file;
}

async function captureBeat(browser, beat) {
  const dir = path.join(OUT, '.video', beat.id);
  const context = await browser.newContext({ viewport: VIEW, recordVideo: { dir, size: VIEW } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${BASE}/dev/storyboard?beat=${beat.id}`);
  await page.waitForFunction(() => window.__storyboard?.status === 'ready', null, {
    timeout: 120_000,
  });
  const stage = page.locator('[data-stage]');
  await page.evaluate(() =>
    document.querySelectorAll('[data-capture-hide]').forEach((e) => (e.style.display = 'none')),
  );
  // the band where the motion happens: floor rows, API strip and table rows (panels below excluded)
  const box = await stage.boundingBox();
  const floor = await page.locator('aside[aria-label="Simulated shop floor"]').boundingBox();
  // floor + strip + the machine, state and job columns; header and the four machine rows
  const band = {
    x: box.x,
    y: box.y,
    width: Math.min(box.width, floor.width + 64 + 480),
    height: 330,
  };
  await page.screenshot({ type: 'jpeg', clip: band }); // the first screenshot is slow; not part of the beat
  // the controls are hidden; start playing through the page
  await page.evaluate(() =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'Play')?.click(),
  );
  const frames = [];
  const start = Date.now();
  for (let i = 0; ; i++) {
    const s = await page.evaluate(() => window.__storyboard);
    frames.push({ t: s.t, jpeg: await page.screenshot({ type: 'jpeg', quality: 80, clip: band }) });
    if (s.status === 'done') break;
    const wait = start + (i + 1) * FRAME_MS - Date.now();
    if (wait > 0) await page.waitForTimeout(wait);
  }
  await page.waitForTimeout(800); // the end state settles in the video
  await context.close();
  const video = path.join(OUT, `${beat.id}.webm`);
  await copyFile(await page.video().path(), video);
  const sheet = await contactSheet(browser, beat, frames);
  // the single frames too, for a closer look at one moment
  await mkdir(path.join(OUT, beat.id), { recursive: true });
  await Promise.all(
    frames.map((f, i) =>
      writeFile(
        path.join(OUT, beat.id, `${String(i).padStart(3, '0')}-t${(f.t / 1000).toFixed(1)}s.jpg`),
        f.jpeg,
      ),
    ),
  );
  return { beat, frames: frames.length, sheet, video, errors };
}

function stats(deltas, longTasks) {
  const d = deltas.slice(10).sort((a, b) => a - b);
  const q = (p) => d[Math.min(d.length - 1, Math.floor(p * d.length))] ?? 0;
  return {
    frames: d.length,
    p50: q(0.5),
    p95: q(0.95),
    p99: q(0.99),
    max: d[d.length - 1] ?? 0,
    longTasksOver50: longTasks.filter((x) => x.duration > 50).length,
    longestTask: Math.max(0, ...longTasks.map((x) => x.duration).filter(Number.isFinite)),
    longTasks: longTasks
      .filter((x) => x.duration > 50)
      .map((x) => `${(x.at / 1000).toFixed(1)} s: ${x.duration.toFixed(0)} ms`),
  };
}

async function captureShift(browser, { record }) {
  let real = false;
  try {
    // the production bundle the api serves (docker compose up, or npm run build && npm start)
    real = (await fetch(`${API}/healthz`)).ok && (await fetch(`${API}/`)).ok;
  } catch {
    real = false;
  }
  // the probe run is not recorded (a screencast steals frame time); the video is a second run
  const dir = path.join(OUT, '.video', 'shift');
  const context = await browser.newContext({
    viewport: VIEW,
    ...(record ? { recordVideo: { dir, size: VIEW } } : {}),
  });
  await context.addInitScript(probeScript);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const disturb = async (machine, label) => {
    await page.getByLabel('Machine to disturb').selectOption(machine);
    await page.getByRole('button', { name: label, exact: true }).click();
  };
  if (real) {
    await page.goto(`${API}/`);
    await page.getByRole('button', { name: 'Start' }).click();
    await page.waitForURL(/\/sites\//);
    await page.evaluate(() => window.__probe.reset());
    const plan = [
      [20, () => disturb('cutter-02', 'Cut network')],
      [40, () => disturb('cutter-02', 'Restore + replay')],
      [55, () => disturb('cutter-01', 'Duplicates')],
      [70, () => disturb('welder-01', 'Unknown signal')],
      [80, () => disturb('paint-01', 'Malformed')],
      [95, () => disturb('cutter-01', 'Restart machine')],
    ];
    const t0 = Date.now();
    for (const [at, fn] of plan) {
      await page.waitForTimeout(Math.max(0, t0 + at * 1000 - Date.now()));
      await fn();
    }
    await page.waitForTimeout(Math.max(0, t0 + 120_000 - Date.now()));
  } else {
    await page.goto(`${BASE}/dev/storyboard?beat=shift-2min&autoplay=1`);
    await page.waitForFunction(() => window.__storyboard?.status === 'playing', null, {
      timeout: 120_000,
    });
    await page.evaluate(() => window.__probe.reset());
    await page.waitForFunction(() => window.__storyboard?.status === 'done', null, {
      timeout: 200_000,
      polling: 1000,
    });
  }
  const probe = await page.evaluate(() => window.__probe.read());
  await context.close();
  let video = null;
  if (record) {
    video = path.join(OUT, 'shift.webm');
    await copyFile(await page.video().path(), video);
  }
  return {
    source: real
      ? `the real app, production build served by the api (${API})`
      : 'the storyboard shift (no api answered; development build)',
    video,
    errors,
    ...stats(probe.deltas, probe.longTasks),
  };
}

async function main() {
  // a full run starts clean; a partial run (beat ids given) only replaces its own files
  if (only.length === 0) await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  const vite = await startVite();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${BASE}/dev/storyboard`);
    await page.waitForFunction(() => Array.isArray(window.__beats));
    const beats = (await page.evaluate(() => window.__beats)).filter(
      (b) => only.length === 0 || only.includes(b.id),
    );
    await page.close();
    const results = [];
    for (const beat of beats) {
      process.stdout.write(`beat ${beat.id} … `);
      const r = await captureBeat(browser, beat);
      results.push(r);
      console.log(`${r.frames} frames${r.errors.length ? `, ${r.errors.length} errors` : ''}`);
    }
    let shift = null;
    if (only.length === 0 || only.includes('shift')) {
      process.stdout.write('2-minute shift with the frame-time probe … ');
      shift = await captureShift(browser, { record: false });
      console.log(`p95 ${shift.p95.toFixed(1)} ms, ${shift.longTasksOver50} long tasks > 50 ms`);
      process.stdout.write('2-minute shift, recorded … ');
      const recorded = await captureShift(browser, { record: true });
      shift.video = recorded.video;
      shift.errors = [...shift.errors, ...recorded.errors];
      console.log('done');
    }
    const md = [
      '# Motion capture report',
      '',
      `Generated ${new Date().toISOString()} from ${BASE}. Viewport ${VIEW.width}×${VIEW.height}, headless Chromium.`,
      '',
      '| Beat | Frames | Contact sheet | Video | Page errors |',
      '|---|---|---|---|---|',
      ...results.map(
        (r) =>
          `| ${r.beat.title} | ${r.frames} | ${path.basename(r.sheet)} | ${path.basename(r.video)} | ${r.errors.length} |`,
      ),
      '',
      ...(shift
        ? [
            '## Frame-time probe (2-minute shift with disturbances)',
            '',
            `Source: ${shift.source}. Measured in a run without recording; shift.webm is a second, recorded run. Page errors: ${shift.errors.length}.`,
            '',
            `- frames: ${shift.frames}`,
            `- frame time p50 ${shift.p50.toFixed(1)} ms · p95 ${shift.p95.toFixed(1)} ms · p99 ${shift.p99.toFixed(1)} ms · max ${shift.max.toFixed(1)} ms`,
            `- long tasks over 50 ms: ${shift.longTasksOver50} (longest ${shift.longestTask.toFixed(0)} ms)${shift.longTasks.length ? ` at ${shift.longTasks.join(', ')}` : ''}`,
            `- rubric 7 (p95 ≤ 20 ms, no long task > 50 ms): ${shift.p95 <= 20 && shift.longTasksOver50 === 0 ? 'pass' : 'FAIL'}`,
          ]
        : []),
    ].join('\n');
    await writeFile(path.join(OUT, 'report.md'), md + '\n');
    await writeFile(
      path.join(OUT, 'report.json'),
      JSON.stringify(
        {
          results: results.map(({ beat, frames, errors }) => ({ id: beat.id, frames, errors })),
          shift,
        },
        null,
        2,
      ),
    );
    await rm(path.join(OUT, '.video'), { recursive: true, force: true });
    console.log(`\n${await readFile(path.join(OUT, 'report.md'), 'utf8')}`);
  } finally {
    await browser.close();
    vite?.kill();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

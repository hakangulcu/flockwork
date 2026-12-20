// Captures all README pictures in parallel from three hidden offscreen Electron windows:
//   1. docs/many-at-once.png, docs/what-it-does.png, docs/chat-or-subagent.png from scripts/readme-pictures.html (2x, transparent corners)
//   2. docs/triage-queue.png from dist/window/index.html (2x, cropped to .pop.triage with transparent rounded corners)
//   3. /tmp/orchestrator-readme-frames/frame-*.png + args.txt for docs/map-live.webp (AI agent, dark, sidebar hidden, Messages shut)
//
// Run from the repository root:
//   node_modules/.bin/electron scripts/readme-pictures.cjs
//   img2webp /tmp/orchestrator-readme-frames/args.txt
//
// Uses 2x-sized offscreen windows with setZoomFactor(2) so captures are 2x sharp even when offscreen
// ignores deviceScaleFactor. Writes nothing until all three windows succeed; stops after 60 s.

const { app, BrowserWindow, nativeImage } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const INDEX = path.join(ROOT, 'dist', 'window', 'index.html');
const PICTURES = path.join(ROOT, 'scripts', 'readme-pictures.html');
const DOCS = path.join(ROOT, 'docs');
const FRAMES_DIR = '/tmp/orchestrator-readme-frames';
const WEBP_REL = 'docs/map-live.webp';
const MAX_BYTES = 1.5 * 1024 * 1024;
const TIMEOUT_MS = 60_000;
const SCALE = 2;

// Busy AI agent project: fits both tasks + both shared chats (Trace guide & Code guide) in two compact rows
// with sidebar hidden and Messages shut (~0.84x scale, 1660 px wide output frames).
const HERO_W = 1380;
const HERO_H = 740;
const HERO_OUT_W = 1660;
const TRIAGE_W = 1100;
const TRIAGE_H = 800;
const STILLS_W = 1600;
const STILLS_H = 1400;

for (const req of [INDEX, PICTURES]) {
  if (!fs.existsSync(req)) {
    console.error(`Missing ${req}.${req === INDEX ? ' Run "npm run build:window" first.' : ''}`);
    process.exit(1);
  }
}

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-readme-ud-'));
app.setPath('userData', userDataDir);
app.dock?.hide();

const cleanup = () => fs.rmSync(userDataDir, { recursive: true, force: true });

function clampRect(r, maxW, maxH) {
  const x = Math.max(0, Math.floor(r.x));
  const y = Math.max(0, Math.floor(r.y));
  const right = Math.min(maxW, Math.ceil(r.x + r.width));
  const bottom = Math.min(maxH, Math.ceil(r.y + r.height));
  const width = right - x;
  const height = bottom - y;
  if (width <= 0 || height <= 0) {
    throw new Error(`Invalid crop rect ${JSON.stringify(r)} clamped to ${width}x${height}`);
  }
  return { x, y, width, height };
}

function makeWindow(cssW, cssH, extraOpts, partition) {
  const w = new BrowserWindow({
    show: false,
    width: cssW * SCALE,
    height: cssH * SCALE,
    useContentSize: true,
    enableLargerThanScreen: true,
    ...extraOpts,
    webPreferences: {
      offscreen: true,
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
      partition,
    },
  });
  w.webContents.setFrameRate(30);
  const errors = [];
  w.webContents.on('console-message', (_e, level, msg) => {
    if (level >= 3) errors.push(msg);
  });
  w.webContents.on('render-process-gone', (_e, details) => {
    errors.push(`Renderer gone: ${details.reason}`);
  });

  const js = (code) => w.webContents.executeJavaScript(code, true);

  const nextPaint = () =>
    js(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);

  const waitFor = async (label, expr, timeoutMs = 15_000) =>
    js(`new Promise((resolve, reject) => {
      const deadline = performance.now() + ${timeoutMs};
      const check = () => {
        try {
          const val = (${expr});
          if (val) return resolve(val);
        } catch (err) {
          return reject(err);
        }
        if (performance.now() >= deadline) return reject(new Error(${JSON.stringify(`Timed out waiting for: ${label}`)}));
        requestAnimationFrame(check);
      };
      check();
    })`);

  const loadAt2x = async (file, expectedCssW) => {
    await w.loadFile(file);
    w.webContents.setZoomFactor(SCALE);
    await waitFor('2x zoom applied', `Math.abs(window.innerWidth - ${expectedCssW}) <= 2`, 5_000);
    await nextPaint();
  };

  const waitSettled = async (label, measureExpr, timeoutMs = 4_000) => {
    await js(`new Promise((resolve, reject) => {
      const deadline = performance.now() + ${timeoutMs};
      let prev = '';
      let same = 0;
      const check = () => {
        const anims = document.querySelector('.world')?.getAnimations?.() ?? [];
        const busy = anims.some((a) => a.playState === 'running');
        const cur = JSON.stringify(${measureExpr});
        if (!busy && cur && cur === prev) {
          if (++same >= 4) return resolve(true);
        } else {
          prev = cur;
          same = 0;
        }
        if (performance.now() >= deadline) return reject(new Error(${JSON.stringify(`Layout did not settle: ${label}`)}));
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    })`);
  };

  const clickButton = async (label, { scope = 'document', exact = false, regex = null } = {}) => {
    const ok = await js(`(() => {
      const root = ${scope};
      if (!root) return false;
      const re = ${regex ? `new RegExp(${JSON.stringify(regex)})` : 'null'};
      const wanted = ${JSON.stringify(label)};
      const el = [...root.querySelectorAll('button')].find((b) => {
        if (b.offsetParent === null || b.disabled) return false;
        const txt = b.textContent.replace(/\\s+/g, ' ').trim();
        if (re) return re.test(txt);
        return ${exact ? 'true' : 'false'} ? txt === wanted : txt.startsWith(wanted);
      });
      if (!el) return false;
      el.click();
      return true;
    })()`);
    if (!ok) {
      throw new Error(`Button not found or disabled: ${regex ? `/${regex}/` : JSON.stringify(label)} in ${scope}`);
    }
  };

  // Captures a CSS-pixel rect at 2x by mapping CSS coordinates to the 2x zoomed offscreen DIP surface.
  const captureCssRect = async (cssRect, { resizeWidth = null, roundRadius = 0 } = {}) => {
    const [winW, winH] = w.getContentSize();
    const dipRect = clampRect(
      {
        x: cssRect.x * SCALE,
        y: cssRect.y * SCALE,
        width: cssRect.width * SCALE,
        height: cssRect.height * SCALE,
      },
      winW,
      winH,
    );
    let img = await w.webContents.capturePage(dipRect);
    const sz = img.getSize();
    if (sz.width < dipRect.width || sz.height < dipRect.height) {
      throw new Error(`capturePage returned ${sz.width}x${sz.height}, smaller than 2x target ${dipRect.width}x${dipRect.height}`);
    }
    const targetW = resizeWidth ?? (sz.width > dipRect.width ? dipRect.width : null);
    if (targetW && targetW !== sz.width) {
      img = img.resize({ width: targetW, quality: 'best' });
    }
    const finalSz = img.getSize();
    if (roundRadius > 0) img = roundTransparentCorners(img, roundRadius);
    return { buf: img.toPNG(), width: finalSz.width, height: finalSz.height };
  };

  const assertNoErrors = (tag) => {
    if (errors.length) throw new Error(`${tag} errors:\n- ${errors.join('\n- ')}`);
  };

  return { w, js, nextPaint, loadAt2x, waitFor, waitSettled, clickButton, captureCssRect, assertNoErrors };
}

function roundTransparentCorners(img, radius) {
  const { width, height } = img.getSize();
  const bmp = Buffer.from(img.toBitmap());
  const r = Math.min(radius, Math.floor(Math.min(width, height) / 2));
  for (let y = 0; y < height; y++) {
    const dy = y < r ? r - 0.5 - y : y >= height - r ? y - (height - r) + 0.5 : 0;
    if (!dy) continue;
    for (let x = 0; x < width; x++) {
      const dx = x < r ? r - 0.5 - x : x >= width - r ? x - (width - r) + 0.5 : 0;
      if (!dx) continue;
      const dist = Math.hypot(dx, dy);
      if (dist <= r - 0.5) continue;
      const off = (y * width + x) * 4;
      if (dist >= r + 0.5) {
        bmp[off] = bmp[off + 1] = bmp[off + 2] = bmp[off + 3] = 0;
      } else {
        const f = r + 0.5 - dist;
        bmp[off] = Math.round(bmp[off] * f);
        bmp[off + 1] = Math.round(bmp[off + 1] * f);
        bmp[off + 2] = Math.round(bmp[off + 2] * f);
        bmp[off + 3] = Math.round(bmp[off + 3] * f);
      }
    }
  }
  return nativeImage.createFromBitmap(bmp, { width, height });
}

function writeAtomic(filePath, buf) {
  const tmp = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, filePath);
}

function logShot(file, width, height, bytes) {
  const kb = (bytes / 1024).toFixed(1);
  const warn = bytes > MAX_BYTES ? ' [WARNING: > 1.5 MB]' : '';
  console.log(`Saved ${path.relative(ROOT, file)} (${width}x${height}px, ${kb} KB)${warn}`);
}

// ---------------------------------------------------------------------------
// Window 1: static stills from scripts/readme-pictures.html (2x, transparent corners, both sizes read from page)
// ---------------------------------------------------------------------------
async function captureDesignStills() {
  const win = makeWindow(STILLS_W, STILLS_H, { transparent: true, frame: false, hasShadow: false }, 'stills');
  try {
    await win.loadAt2x(PICTURES, STILLS_W);
    await win.waitFor('readme-pictures.html scene helper', `typeof window.scene === 'function'`);

    const scenes = [
      { name: 'many-at-once', out: path.join(DOCS, 'many-at-once.png') },
      { name: 'what-it-does', out: path.join(DOCS, 'what-it-does.png') },
      { name: 'chat-or-subagent', out: path.join(DOCS, 'chat-or-subagent.png') },
    ];
    const outputs = [];
    for (const s of scenes) {
      const rect = await win.js(`(async () => {
        const el = window.scene(${JSON.stringify(s.name)});
        if (!el) return null;
        await document.fonts.ready;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const r = el.getBoundingClientRect();
        return { x: r.left, y: r.top, width: r.width, height: r.height };
      })()`);
      if (!rect || rect.width < 200 || rect.height < 100) {
        throw new Error(`Scene ${s.name} missing or invalid size: ${JSON.stringify(rect)}`);
      }
      let curRect = rect;
      const needCssW = Math.ceil(curRect.x + curRect.width);
      const needCssH = Math.ceil(curRect.y + curRect.height);
      const [curW, curH] = win.w.getContentSize();
      if (needCssW * SCALE > curW || needCssH * SCALE > curH) {
        win.w.setContentSize(Math.max(curW, needCssW * SCALE), Math.max(curH, needCssH * SCALE));
        win.w.webContents.setZoomFactor(SCALE);
        await win.waitFor(`stills window fit ${s.name}`, `window.innerWidth >= ${needCssW} && window.innerHeight >= ${needCssH}`);
        await win.nextPaint();
        curRect = await win.js(`(() => {
          const el = window.scene(${JSON.stringify(s.name)});
          const r = el.getBoundingClientRect();
          return { x: r.left, y: r.top, width: r.width, height: r.height };
        })()`);
      }
      const shot = await win.captureCssRect(curRect);
      const expectedW = Math.round(curRect.width) * SCALE;
      const expectedH = Math.round(curRect.height) * SCALE;
      if (shot.width !== expectedW || shot.height !== expectedH) {
        throw new Error(`Expected 2x output ${expectedW}x${expectedH} for ${s.name}, got ${shot.width}x${shot.height}`);
      }
      outputs.push({ out: s.out, ...shot });
    }
    win.assertNoErrors('readme-pictures.html');
    return outputs;
  } finally {
    if (!win.w.isDestroyed()) win.w.destroy();
  }
}

// ---------------------------------------------------------------------------
// Window 2: triage queue popover (2x, cropped to .pop.triage with transparent rounded corners)
// ---------------------------------------------------------------------------
async function captureTriage() {
  const win = makeWindow(TRIAGE_W, TRIAGE_H, { backgroundColor: '#1f1f1f' }, 'triage');
  try {
    await win.loadAt2x(INDEX, TRIAGE_W);
    await win.waitFor('triage demo ready', `!!document.querySelector('.node') && !!document.querySelector('.proto button')`);
    await win.clickButton('Dark', { scope: "document.querySelector('.proto')", exact: true });
    await win.waitFor('triage dark theme', `document.documentElement.dataset.theme === 'dark'`);

    await win.clickButton('', { scope: "document.querySelector('.bar .acts')", regex: '^\\d+\\s+needs?\\s+you' });
    await win.waitFor(
      'triage popover with Allow/Deny',
      `(() => {
        const pop = document.querySelector('.pop.triage');
        if (!pop || !pop.querySelector('.tri-row')) return false;
        const txts = [...pop.querySelectorAll('button')].map((b) => b.textContent.trim());
        return txts.includes('Allow') && txts.includes('Deny');
      })()`,
    );
    await win.js(`document.fonts.ready`);
    await win.nextPaint();

    const rect = await win.js(`(() => {
      const pop = document.querySelector('.pop.triage')?.getBoundingClientRect();
      if (!pop || pop.width < 200 || pop.height < 200) return null;
      return { x: pop.left, y: pop.top, width: pop.width, height: pop.height };
    })()`);
    if (!rect) throw new Error('Could not measure .pop.triage bounds.');
    // .pop.triage has border-radius: 8px (16px at 2x); round corners transparent so no map pixels peek behind them.
    const shot = await win.captureCssRect(rect, { roundRadius: 8 * SCALE });
    if (shot.width < Math.round(rect.width) * SCALE - 4) {
      throw new Error(`Expected 2x triage width >= ${Math.round(rect.width) * SCALE}, got ${shot.width}`);
    }
    win.assertNoErrors('triage');
    return { out: path.join(DOCS, 'triage-queue.png'), ...shot };
  } finally {
    if (!win.w.isDestroyed()) win.w.destroy();
  }
}

// ---------------------------------------------------------------------------
// Window 3: live map motion frames for docs/map-live.webp (AI agent, dark, sidebar hidden, Messages shut)
// ---------------------------------------------------------------------------
async function captureLiveMapFrames() {
  const win = makeWindow(HERO_W, HERO_H, { backgroundColor: '#1f1f1f' }, 'map');
  try {
    const prepare = async () => {
      await win.loadAt2x(INDEX, HERO_W);
      await win.w.webContents.insertCSS('.tree{display:none!important}');
      await win.waitFor('demo ready', `!!document.querySelector('.node') && !!document.querySelector('.proto button')`);
      if (await win.js(`document.hidden`)) {
        throw new Error('Offscreen map window reports document.hidden === true; demo loop would pause.');
      }
      await win.clickButton('Dark', { scope: "document.querySelector('.proto')", exact: true });
      await win.waitFor('map dark theme', `document.documentElement.dataset.theme === 'dark'`);

      // Switch to the busy AI agent project (two parallel tasks, nested subagents, two shared chats, pending permission).
      await win.clickButton('AI agent', { scope: "document.querySelector('.tabs')" });
      await win.waitFor(
        'AI agent active with both shared chats',
        `document.querySelector('button.tab[aria-selected="true"]')?.textContent?.trim().startsWith('AI agent') &&
         [...document.querySelectorAll('.node .nb strong')].some((el) => el.textContent.trim() === 'Trace guide') &&
         [...document.querySelectorAll('.node .nb strong')].some((el) => el.textContent.trim() === 'Code guide')`,
      );

      if (await win.js(`!!document.querySelector('.log:not(.shut) header')`)) {
        await win.js(`document.querySelector('.log header').click()`);
        await win.waitFor('Messages shut', `!!document.querySelector('.log.shut')`);
      }

      // Wait for ResizeObserver + React to apply hidden sidebar and shut Messages BEFORE clicking Fit.
      await win.waitFor(
        'map resized to full width and shut height',
        `(() => {
          const r = document.querySelector('.map')?.getBoundingClientRect();
          return !!r && r.width >= ${HERO_W - 4} && r.height >= ${HERO_H - 140};
        })()`,
      );
      await win.nextPaint();
      await win.nextPaint();

      const fitAndSettle = async () => {
        await win.clickButton('Fit', { scope: "document.querySelector('.tools')", exact: true });
        await win.waitSettled(
          'map Fit animation',
          `[...document.querySelectorAll('section.region, .node')].map((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]; })`,
        );
      };
      await fitAndSettle();
      const minCardW = await win.js(`Math.min(...[...document.querySelectorAll('.node')].map((n) => n.getBoundingClientRect().width))`);
      if (minCardW < 190) {
        await win.nextPaint();
        await fitAndSettle();
      }
      await win.js(`document.fonts.ready`);
      await win.nextPaint();
    };

    const hasPill = (needle) =>
      `[...document.querySelectorAll('.pill')].some((p) => ((p.getAttribute('title') || '') + ' ' + p.textContent).includes(${JSON.stringify(needle)}))`;

    await prepare();
    // If live[2] already ran during a slow boot, reload once (log:shut persists in this partition).
    if (await win.js(hasPill('Do tool timeouts'))) {
      await prepare();
    }

    // Verify all tasks, cards, shared chats and status-bar limits fit unclipped with minimal wasted space.
    const heroCheck = await win.js(`(() => {
      const map = document.querySelector('.map')?.getBoundingClientRect();
      const st = document.querySelector('.status')?.getBoundingClientRect();
      const tools = document.querySelector('.tools')?.getBoundingClientRect();
      if (!map || !st || !tools) return { ok: false, why: 'Missing .map, .status, or .tools' };
      const nodes = [...document.querySelectorAll('.node')];
      if (nodes.length < 9) return { ok: false, why: 'Expected 9 cards in AI agent, got ' + nodes.length };
      for (const n of nodes) {
        const name = n.querySelector('.nb strong')?.textContent?.trim() ?? '?';
        const r = n.getBoundingClientRect();
        if (r.width < 190) return { ok: false, why: 'Card too small (' + Math.round(r.width) + 'px < 190px): ' + name };
        if (r.left < map.left - 1 || r.right > map.right + 1 || r.top < map.top - 1 || r.bottom > map.bottom + 1) {
          return { ok: false, why: 'Card clipped: ' + name + ' ' + JSON.stringify(r) };
        }
      }
      const regs = [...document.querySelectorAll('section.region')];
      if (regs.length < 2) return { ok: false, why: 'Expected 2 task regions in AI agent' };
      const minTop = Math.min(...regs.map((el) => el.getBoundingClientRect().top));
      if (minTop - map.top > 40) return { ok: false, why: 'Too much empty map at top (' + Math.round(minTop - map.top) + 'px)' };
      for (const el of regs) {
        const r = el.getBoundingClientRect();
        if (r.left < map.left - 1 || r.right > map.right + 1) return { ok: false, why: 'Task region clipped: ' + JSON.stringify(r) };
      }
      const pills = [...document.querySelectorAll('.pill')];
      const paths = [...document.querySelectorAll('.world svg.lines path')];
      const maxBot = Math.max(
        ...nodes.map((el) => el.getBoundingClientRect().bottom),
        ...pills.map((el) => el.getBoundingClientRect().bottom),
        ...paths.map((el) => el.getBoundingClientRect().bottom),
      );
      if (tools.top - maxBot > 60) return { ok: false, why: 'Too much empty map at bottom (' + Math.round(tools.top - maxBot) + 'px)' };
      const lims = [...document.querySelectorAll('.status .lim')].map((el) => el.getBoundingClientRect());
      if (lims.length < 3 || lims.some((r) => r.top >= st.bottom - 2 || r.right > window.innerWidth + 1)) {
        return { ok: false, why: 'Account limits wrapped or clipped on status bar' };
      }
      return { ok: true, rect: { x: 0, y: 0, width: window.innerWidth, height: st.bottom } };
    })()`);
    if (!heroCheck?.ok) throw new Error(`Hero framing check failed: ${heroCheck?.why ?? 'unknown'}`);
    const heroRect = heroCheck.rect;

    const frames = [];
    let frameIdx = 0;
    const snapFrame = async (durationMs) => {
      const name = `frame-${String(frameIdx++).padStart(3, '0')}.png`;
      const shot = await win.captureCssRect(heroRect, { resizeWidth: HERO_OUT_W });
      frames.push({ name, durationMs, ...shot });
    };

    const reducedMotion = await win.js(`matchMedia('(prefers-reduced-motion:reduce)').matches`);
    if (reducedMotion) {
      console.warn('Note: macOS Reduce Motion is active; message flight dot is disabled, capturing state changes only.');
    }

    const captureFlight = async (label) => {
      let lastPos = '';
      for (let i = 0; i < 14; i++) {
        const pos = await win.js(`(() => {
          const c = document.querySelector('.world svg.lines circle');
          if (!c) return null;
          if (!c.hasAttribute('cx') || !c.hasAttribute('cy')) return 'pending';
          return Math.round(Number(c.getAttribute('cx'))) + ',' + Math.round(Number(c.getAttribute('cy')));
        })()`);
        if (pos === null) break;
        if (pos === 'pending') {
          await win.js(`new Promise((r) => requestAnimationFrame(() => r(true)))`);
          continue;
        }
        if (pos !== lastPos) {
          lastPos = pos;
          await snapFrame(110);
        }
        await win.js(`new Promise((resolve) => {
          const start = performance.now();
          const tick = () => {
            const c = document.querySelector('.world svg.lines circle');
            if (!c) return resolve(true);
            const cur = c.hasAttribute('cx') ? Math.round(Number(c.getAttribute('cx'))) + ',' + Math.round(Number(c.getAttribute('cy'))) : 'pending';
            if ((cur !== 'pending' && cur !== ${JSON.stringify(pos)} && performance.now() - start >= 105) || performance.now() - start >= 200) return resolve(true);
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        })`);
      }
      await win.waitFor(`${label} dot finished`, `!document.querySelector('.world svg.lines circle')`, 5_000);
    };

    const steps = [
      { label: 'Eval lead -> Trace guide', needle: 'Do tool timeouts', holdMs: 700, waitMs: 20_000 },
      { label: 'Trace guide -> Eval lead', needle: 'Mostly on web fetches', holdMs: 800, waitMs: 12_000 },
      { label: 'Lead -> Code guide', needle: 'Does any tool mutate', holdMs: 700, waitMs: 12_000 },
      { label: 'Code guide -> Lead', needle: 'Only registerPluginTools', holdMs: 800, waitMs: 12_000 },
      { label: 'Lead -> Eval lead', needle: 'Does sorting tool names', holdMs: 1500, waitMs: 12_000 },
    ];

    // Capture resting frame right before the first AI agent live message fires, then record ~10 s across all 5 flights.
    await snapFrame(650);
    for (const s of steps) {
      await win.waitFor(
        `AI agent live step (${s.label})`,
        `!!document.querySelector('.world svg.lines circle') || ${hasPill(s.needle)}`,
        s.waitMs,
      );
      if (!reducedMotion) await captureFlight(s.label);
      await win.waitFor(`pill updated (${s.label})`, hasPill(s.needle), 5_000);
      await win.nextPaint();
      await snapFrame(s.holdMs);
    }

    win.assertNoErrors('live map');
    return { frames, heroRect };
  } finally {
    if (!win.w.isDestroyed()) win.w.destroy();
  }
}

app.whenReady().then(async () => {
  const watchdog = setTimeout(() => {
    console.error(`FAILED: Timed out after ${TIMEOUT_MS / 1000}s`);
    cleanup();
    app.exit(1);
  }, TIMEOUT_MS);

  try {
    // Capture everything into memory first; write nothing on disk until all three windows succeed.
    const [stills, triage, liveMap] = await Promise.all([
      captureDesignStills(),
      captureTriage(),
      captureLiveMapFrames(),
    ]);

    fs.mkdirSync(DOCS, { recursive: true });
    for (const s of [...stills, triage]) {
      writeAtomic(s.out, s.buf);
      logShot(s.out, s.width, s.height, s.buf.length);
    }

    fs.rmSync(FRAMES_DIR, { recursive: true, force: true });
    fs.mkdirSync(FRAMES_DIR, { recursive: true });
    const argsLines = ['-min_size', '-mixed', '-q', '80', '-loop', '0'];
    for (const f of liveMap.frames) {
      const file = path.join(FRAMES_DIR, f.name);
      fs.writeFileSync(file, f.buf);
      argsLines.push('-d', String(f.durationMs), file);
    }
    argsLines.push('-o', WEBP_REL);
    const argsPath = path.join(FRAMES_DIR, 'args.txt');
    fs.writeFileSync(argsPath, argsLines.join('\n') + '\n');
    const f0 = liveMap.frames[0];
    const totalSec = (liveMap.frames.reduce((s, f) => s + f.durationMs, 0) / 1000).toFixed(1);
    console.log(`Captured ${liveMap.frames.length} motion frames (${f0.width}x${f0.height}px, ${totalSec}s) in ${FRAMES_DIR}`);

    clearTimeout(watchdog);
    cleanup();
    console.log('\nDone. Next run:\n  img2webp ' + argsPath);
    app.exit(0);
  } catch (err) {
    clearTimeout(watchdog);
    console.error('FAILED (no files written):', err instanceof Error ? err.stack || err.message : String(err));
    cleanup();
    app.exit(1);
  }
});

// Captures all README pictures in parallel from three hidden offscreen Electron windows:
//   1. docs/what-it-does.png, docs/many-at-once.png, docs/chat-or-subagent.png from scripts/readme-pictures.html (2x, transparent corners)
//   2. docs/triage-queue.png from dist/window/index.html (2x, cropped to .pop.triage)
//   3. /tmp/orchestrator-readme-frames/frame-*.png + args.txt for docs/map-live.webp (Web app, dark, Messages shut)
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

// Narrowest CSS viewport where Web app fits unclipped with >=200 px cards and <=40 px gap above the zoom bar.
const HERO_W = 830;
const HERO_H = 556;
const TRIAGE_W = 1100;
const TRIAGE_H = 800;
const STILLS_W = 1280;
const STILLS_H = 960;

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

  const loadAt2x = async (file, expectedCssW) => {
    await w.loadFile(file);
    w.webContents.setZoomFactor(SCALE);
    await waitFor('2x zoom applied', `Math.abs(window.innerWidth - ${expectedCssW}) <= 2`, 5_000);
    await nextPaint();
  };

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
// Window 1: static stills from scripts/readme-pictures.html (2x, transparent corners)
// ---------------------------------------------------------------------------
async function captureDesignStills() {
  const win = makeWindow(STILLS_W, STILLS_H, { transparent: true, frame: false, hasShadow: false }, 'stills');
  try {
    await win.loadAt2x(PICTURES, STILLS_W);
    await win.waitFor('readme-pictures.html scene helper', `typeof window.scene === 'function'`);

    const scenes = [
      { name: 'what-it-does', width: 1280, height: 640, out: path.join(DOCS, 'what-it-does.png') },
      { name: 'many-at-once', width: 1280, height: null, out: path.join(DOCS, 'many-at-once.png') },
      { name: 'chat-or-subagent', width: 1280, height: 560, out: path.join(DOCS, 'chat-or-subagent.png') },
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
      if (!rect || Math.round(rect.width) !== s.width || (s.height !== null ? Math.round(rect.height) !== s.height : rect.height < 100)) {
        throw new Error(`Scene ${s.name} measured ${JSON.stringify(rect)}, expected ${s.width}x${s.height ?? 'auto'}`);
      }
      const needW = Math.ceil(rect.x + rect.width) * SCALE;
      const needH = Math.ceil(rect.y + rect.height) * SCALE;
      const [curW, curH] = win.w.getContentSize();
      if (needW > curW || needH > curH) {
        win.w.setContentSize(Math.max(curW, needW), Math.max(curH, needH));
        win.w.webContents.setZoomFactor(SCALE);
        await win.waitFor(`stills window fit ${s.name}`, `window.innerWidth >= ${Math.ceil(rect.x + rect.width)} && window.innerHeight >= ${Math.ceil(rect.y + rect.height)}`);
        await win.nextPaint();
      }
      // .pop.triage has border-radius: 8px (16px at 2x); round corners transparent so no map pixels peek behind them.
    const shot = await win.captureCssRect(rect, { roundRadius: 8 * SCALE });
      const expectedW = Math.round(rect.width) * SCALE;
      const expectedH = Math.round(rect.height) * SCALE;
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
// Window 2: triage queue popover (2x, cropped to .pop.triage)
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
// Window 3: live map motion frames for docs/map-live.webp (Web app, dark, Messages shut)
// ---------------------------------------------------------------------------
async function captureLiveMapFrames() {
  const win = makeWindow(HERO_W, HERO_H, { backgroundColor: '#1f1f1f' }, 'map');
  try {
    const prepare = async () => {
      await win.loadAt2x(INDEX, HERO_W);
      await win.waitFor('Web app ready', `!!document.querySelector('.node') && !!document.querySelector('.proto button')`);
      if (await win.js(`document.hidden`)) {
        throw new Error('Offscreen map window reports document.hidden === true; demo loop would pause.');
      }
      await win.clickButton('Dark', { scope: "document.querySelector('.proto')", exact: true });
      await win.waitFor('map dark theme', `document.documentElement.dataset.theme === 'dark'`);

      const tab = await win.js(`document.querySelector('button.tab[aria-selected="true"]')?.textContent?.trim() ?? ''`);
      if (!tab.startsWith('Web app')) {
        throw new Error(`Expected Web app to open first in demo mode, got ${JSON.stringify(tab)}`);
      }

      if (await win.js(`!!document.querySelector('.log:not(.shut) header')`)) {
        await win.js(`document.querySelector('.log header').click()`);
        await win.waitFor('Messages shut', `!!document.querySelector('.log.shut')`);
      }

      // Wait for ResizeObserver + React to absorb the zoomed viewport and shut Messages height BEFORE clicking Fit.
      const minMapH = HERO_H - 140;
      await win.waitFor('map resized after Messages shut', `(document.querySelector('.map')?.getBoundingClientRect().height ?? 0) >= ${minMapH}`);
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
      // If ResizeObserver updated right as Fit ran, press Fit once more after paint settles.
      const minCardW = await win.js(`Math.min(...[...document.querySelectorAll('.node')].map((n) => n.getBoundingClientRect().width))`);
      if (minCardW < 200) {
        await win.nextPaint();
        await fitAndSettle();
      }
      await win.js(`document.fonts.ready`);
      await win.nextPaint();
    };

    await prepare();
    // If step 0 already fired during cold boot, reload once (log:shut persists in this partition).
    if (await win.js(`[...document.querySelectorAll('.pill')].some((p) => p.textContent.includes('Looks good'))`)) {
      await prepare();
    }

    // Strict framing checks: >=200 CSS px cards, <=40 CSS px empty map under the task, natural top margin, nothing clipped.
    const heroCheck = await win.js(`(() => {
      const map = document.querySelector('.map')?.getBoundingClientRect();
      const st = document.querySelector('.status')?.getBoundingClientRect();
      const tools = document.querySelector('.tools')?.getBoundingClientRect();
      if (!map || !st || !tools) return { ok: false, why: 'Missing .map, .status, or .tools' };
      const names = ['Lead', 'Coder', 'Reviewer', 'Codebase guide'];
      for (const name of names) {
        const el = [...document.querySelectorAll('.node')].find((n) => n.querySelector('.nb strong')?.textContent?.trim() === name);
        if (!el) return { ok: false, why: 'Missing card: ' + name };
        const r = el.getBoundingClientRect();
        if (r.width < 200) return { ok: false, why: 'Card too small (' + Math.round(r.width) + 'px < 200px): ' + name };
        if (r.left < map.left - 1 || r.right > map.right + 1 || r.top < map.top - 1 || r.bottom > map.bottom + 1) {
          return { ok: false, why: 'Card clipped: ' + name + ' ' + JSON.stringify(r) };
        }
      }
      const reg = document.querySelector('section.region')?.getBoundingClientRect();
      if (!reg || reg.left < map.left - 1 || reg.right > map.right + 1) {
        return { ok: false, why: 'Task region clipped: ' + JSON.stringify(reg) };
      }
      const topGap = reg.top - map.top;
      if (topGap > 32) return { ok: false, why: 'Too much empty map above task (' + Math.round(topGap) + 'px > 32px)' };
      const underTask = tools.top - reg.bottom;
      if (underTask > 40) return { ok: false, why: 'Too much empty map under task (' + Math.round(underTask) + 'px > 40px)' };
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
      // Keep full 2x (1660 px wide) so cards stay Retina-sharp at 830 px; WebP delta frames stay well under 1.5 MB.
      const shot = await win.captureCssRect(heroRect, { resizeWidth: HERO_W * SCALE });
      frames.push({ name, durationMs, ...shot });
    };

    const reducedMotion = await win.js(`matchMedia('(prefers-reduced-motion:reduce)').matches`);
    if (reducedMotion) {
      console.warn('Note: macOS Reduce Motion is active; message flight dot is disabled, capturing state changes only.');
    }

    const captureFlight = async (label) => {
      let lastPos = '';
      for (let i = 0; i < 16; i++) {
        const pos = await win.js(`(() => {
          const c = document.querySelector('.world svg.lines circle');
          if (!c) return null;
          return Math.round(Number(c.getAttribute('cx'))) + ',' + Math.round(Number(c.getAttribute('cy')));
        })()`);
        if (!pos) break;
        if (pos !== lastPos) {
          lastPos = pos;
          await snapFrame(95);
        }
        await win.js(`new Promise((resolve) => {
          const start = performance.now();
          const tick = () => {
            const c = document.querySelector('.world svg.lines circle');
            if (!c) return resolve(true);
            const cur = Math.round(Number(c.getAttribute('cx'))) + ',' + Math.round(Number(c.getAttribute('cy')));
            if ((cur !== ${JSON.stringify(pos)} && performance.now() - start >= 75) || performance.now() - start >= 180) return resolve(true);
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        })`);
      }
      await win.waitFor(`${label} dot finished`, `!document.querySelector('.world svg.lines circle')`, 5_000);
    };

    // Frame 0: initial resting state on Web app before step 0 fires.
    await snapFrame(900);

    // Step 0: Reviewer answers Coder ("Looks good. Disabled buttons pass contrast now.").
    await win.waitFor(
      'Web app step 0 (Reviewer answers Coder)',
      `!!document.querySelector('.world svg.lines circle') || [...document.querySelectorAll('.pill')].some((p) => p.textContent.includes('Looks good'))`,
      12_000,
    );
    if (!reducedMotion) await captureFlight('step 0');
    await win.waitFor('step 0 pill updated', `[...document.querySelectorAll('.pill')].some((p) => p.textContent.includes('Looks good'))`, 5_000);
    await win.nextPaint();
    await snapFrame(1100);

    // Step 1: Coder tells Lead ("Reviewer signed off. Dark mode is ready to merge.").
    await win.waitFor(
      'Web app step 1 (Coder tells Lead)',
      `!!document.querySelector('.world svg.lines circle') || [...document.querySelectorAll('.pill')].some((p) => p.textContent.includes('Reviewer signed off'))`,
      12_000,
    );
    if (!reducedMotion) await captureFlight('step 1');
    await win.waitFor('step 1 pill updated', `[...document.querySelectorAll('.pill')].some((p) => p.textContent.includes('Reviewer signed off'))`, 5_000);
    await win.nextPaint();
    await snapFrame(1800);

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
    const argsLines = ['-min_size', '-mixed', '-q', '82', '-loop', '0'];
    for (const f of liveMap.frames) {
      const file = path.join(FRAMES_DIR, f.name);
      fs.writeFileSync(file, f.buf);
      argsLines.push('-d', String(f.durationMs), file);
    }
    argsLines.push('-o', WEBP_REL);
    const argsPath = path.join(FRAMES_DIR, 'args.txt');
    fs.writeFileSync(argsPath, argsLines.join('\n') + '\n');
    const f0 = liveMap.frames[0];
    console.log(`Captured ${liveMap.frames.length} motion frames (${f0.width}x${f0.height}px) in ${FRAMES_DIR}`);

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

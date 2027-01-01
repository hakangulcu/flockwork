// Takes the pictures of README.md and docs/interface.md from the built window with its demo data, in a hidden Electron window
// (dark, 2x). Every name in them is made up. Run from the repository root, after "npm run build":
//   node_modules/.bin/electron scripts/readme-pictures.cjs [home.png look-map.png ...]     without a name: all
// look-terminal.webp is a loop: real presses of the mouse, filmed as they happen. It needs img2webp (on a Mac: brew install webp).
// The times on them are those of now: at night, put the TZ of a place where it is day in front.
// All are taken before any is written: if one fails, the old ones stay.

const { execFileSync } = require('node:child_process');
const { app, BrowserWindow, nativeImage } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const zlib = require('node:zlib');

const ROOT = path.resolve(__dirname, '..');
const INDEX = path.join(ROOT, 'dist', 'window', 'index.html');
const TIMEOUT_MS = 180_000;

const tab = (n) => ({ key: String(n), mod: ['meta'] });
const press = (name) => ({ js: `(() => { const b = [...document.querySelectorAll('.wings button')].find((x) => (x.ariaLabel || x.textContent).startsWith(${JSON.stringify(name)})); if (!b) throw new Error('Not on the map: ' + ${JSON.stringify(name)}); b.click(); })()` });
const type = (text) => ({ js: `(() => { const i = document.activeElement; if (i.tagName !== 'INPUT') throw new Error('The search did not open'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(text)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()` });
const click = (among, words) => ({ js: `(() => { const b = [...document.querySelectorAll(${JSON.stringify(among)})].find((x) => x.textContent.trim().startsWith(${JSON.stringify(words)})); if (!b) throw new Error('Not there: ' + ${JSON.stringify(words)}); b.click(); })()` });
// Marks words of the chat that is open at the right, and opens the menu on them.
const mark = (words) => ({ js: `(() => { const all = document.createTreeWalker(document.querySelector('.c-side'), NodeFilter.SHOW_TEXT); for (let n; (n = all.nextNode()); ) { const i = n.textContent.indexOf(${JSON.stringify(words)}); if (i < 0) continue; const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + ${words.length}); getSelection().removeAllRanges(); getSelection().addRange(r); const b = r.getBoundingClientRect(); n.parentElement.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.x + 4, clientY: b.y + 8, button: 2 })); return; } throw new Error('Not in the chat: ' + ${JSON.stringify(words)}); })()` });

// Scrolls what is open at the right until these words stand so many pixels below its top edge.
const scroll = (words, gap) => ({ js: `(() => { const h = [...document.querySelectorAll('.c-side *')].filter((x) => x.children.length < 3 && x.textContent.trim().startsWith(${JSON.stringify(words)})).pop(); if (!h) throw new Error('Not at the right: ' + ${JSON.stringify(words)}); let s = h.parentElement; while (!(s.scrollHeight > s.clientHeight + 4 && getComputedStyle(s).overflowY !== 'visible')) s = s.parentElement; s.scrollTop += h.getBoundingClientRect().top - s.getBoundingClientRect().top - ${gap}; })()` });
const whole = { js: `[...document.querySelectorAll('.c-side button')].find((x) => x.ariaLabel === 'Whole window').click()` };

// Opens what the next finding rests on: one that is open has another word on its button.
const rests = { js: `(() => { const b = [...document.querySelectorAll('.c-side button')].find((x) => x.textContent.trim() === 'What it rests on'); if (!b) throw new Error('No finding there'); b.click(); })()` };

const LANDER = 'afar=lander&tasks';
// day: the demo's day, as in the address of the window; see: words that must be on the page; browser: a window of the user's browser that
// lies over the free place below the product of Switches, with a page of src/window/demo. The app opens that address there, and never in itself.
const PICTURES = [
  { file: 'look-map.png', day: LANDER, size: [1440, 980], steps: [tab(3), click('.wings button', 'Fit')], see: 'Faults before launch' },
  {
    ...{ file: 'look-terminal.webp', day: LANDER, size: [1200, 780], steps: [tab(3), click('.wings-tabs > button', 'Softer landings')], see: 'Home' },
    // What the mouse presses, and how long it waits before it goes there. The last press comes first too, before the film: so the loop
    // closes, and its first picture shows the map and the terminal.
    film: [[1000, '.s-views button', 'Chat'], [2300, '.s-views button', 'Terminal'], [900, '.c-side button', 'Close'], [200, '.wings button', 'Half the fuel · Fuel implementer']],
  },
  { file: 'look-chat.png', day: LANDER, size: [1280, 800], steps: [tab(3), click('.wings-tabs > button', 'Rough ground'), press('Dodge a boulder · Boulder implementer')], see: 'Wants to run a command' },
  { file: 'look-move.png', day: LANDER, size: [1200, 780], steps: [tab(3), click('.wings-tabs > button', 'Softer landings'), press('One engine out · Engine implementer'), click('.c-side button[title^="Its account"]', ''), click('[role=menuitem]', 'Account')], see: 'to another account' },
  { file: 'home.png', day: LANDER, size: [1120, 830], steps: [], see: 'need you' },
  { file: 'look-projects.png', day: LANDER, size: [1120, 860], steps: [tab(2)], see: 'Night mechanic' },
  { file: 'look-small.png', day: LANDER, size: [320, 700], steps: [], see: 'Dodge a boulder' },
  { file: 'look-agents.png', day: 'projects=agents', size: [1360, 860], steps: [tab(3)], see: '85 agents' },
  { file: 'look-heard.png', day: 'heard=lander', size: [1200, 900], steps: [tab(3), press('Softer touchdown'), mark('5 m/s'), click('[role=menuitem]', 'Who heard this?')], see: '3 chats have it' },
  { file: 'look-unheard.png', day: 'task=ready&tasks', size: [1200, 810], steps: [tab(3), click('.wings-tabs > button', 'Softer landings'), rests, rests], see: 'if (dead.length > 1) return [];' },
  { file: 'look-github.png', day: 'task=answers', size: [1200, 780], steps: [], see: 'mira-k asked for changes' },
  { file: 'look-both.png', day: 'both=lander&on=pair', size: [1200, 840], steps: [tab(3), whole, scroll('Finished ', 36)], see: 'Side by side' },
  { file: 'look-switches.png', day: 'switches=usual', size: [1200, 780], steps: [click('[role=switch][aria-checked=false]', '')], browser: { page: 'lander.html', at: 'localhost:5173' }, see: 'Does not fit' },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const open = (width, height, partition) =>
  new BrowserWindow({
    show: false,
    width,
    height,
    useContentSize: true,
    enableLargerThanScreen: true,
    webPreferences: { offscreen: { deviceScaleFactor: 2 }, sandbox: true, backgroundThrottling: false, partition },
  });

const BAR = 38; // the top of the browser's window
async function putBrowser(app, { page, at }) {
  const place = await app.executeJavaScript(`(() => { const c = document.querySelector('.mx-run').getBoundingClientRect(); const end = document.querySelector('.mx').getBoundingClientRect().bottom; return { left: c.left, top: c.bottom + 20, width: Math.round(c.width), height: Math.round(end - c.bottom - 46) }; })()`);
  const w = open(place.width, place.height - BAR, page);
  try {
    await w.webContents.loadFile(path.join(ROOT, 'src', 'window', 'demo', page));
    await sleep(500);
    const shot = (await w.webContents.capturePage()).toDataURL();
    const dot = '<i style="width:10px;height:10px;border-radius:50%;background:#4b525b"></i>';
    const html = `<div style="height:${BAR}px;display:grid;grid-template-columns:1fr auto 1fr;align-items:center;padding:0 14px;background:#2a2f36"><span style="display:flex;gap:7px">${dot.repeat(3)}</span><span style="padding:3px 44px;border-radius:7px;background:#1a1e23;color:#d5dae0;font:13px/18px -apple-system,sans-serif">${at}</span></div><img src="${shot}" style="display:block;width:100%">`;
    await app.executeJavaScript(`(async () => { const b = document.createElement('div'); b.style.cssText = 'position:fixed;z-index:9;left:${place.left}px;top:${place.top}px;width:${place.width}px;height:${place.height}px;box-sizing:border-box;overflow:hidden;border-radius:10px;box-shadow:0 0 0 1px #434a54,0 14px 40px #000a'; b.innerHTML = ${JSON.stringify(html)}; document.body.append(b); await b.querySelector('img').decode(); })()`);
    await sleep(500);
  } finally {
    w.destroy();
  }
}

// One press after the other, as a film of [png, ms]. What nobody sees change is one picture.
const ARROW = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="28" viewBox="0 0 20 28"><path d="M2 2v20l4.6-4.4 3 7.1 3.4-1.4-3-7H16.5Z" fill="#000" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>');
const WAY_MS = 700; // from one button to the next
const OPEN_MS = 900; // until what the last press opened stands still
async function film(page, presses) {
  const find = async (among, name) => {
    const at = await page.executeJavaScript(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(among)})].find((x) => (x.ariaLabel || x.textContent).trim().startsWith(${JSON.stringify(name)}))?.getBoundingClientRect(); return b && [b.x + Math.min(b.width / 2, 60), b.y + b.height / 2]; })()`);
    if (!at) throw new Error(`Not there: ${name}`);
    return at.map(Math.round);
  };
  let at;
  const move = (to) => {
    at = to;
    page.sendInputEvent({ type: 'mouseMove', x: Math.round(at[0]), y: Math.round(at[1]) });
    return page.executeJavaScript(`document.getElementById('arrow').style.transform = 'translate(${at[0] - 2}px,${at[1] - 2}px)'`);
  };
  const down = () => ['mouseDown', 'mouseUp'].forEach((type) => page.sendInputEvent({ type, x: at[0], y: at[1], button: 'left', clickCount: 1 }));
  const shots = [];
  const shoot = async () => {
    const t = Date.now();
    const image = await page.capturePage();
    const bits = image.toBitmap();
    if (!shots.length || !shots.at(-1).bits?.equals(bits)) {
      if (shots.length) shots.at(-1).bits = null;
      shots.push({ t, bits, size: image.getSize(), packed: promisify(zlib.deflate)(bits, { level: 1 }) });
    }
    await sleep(Math.max(0, 80 - (Date.now() - t)));
  };
  const until = async (end, each) => {
    while (Date.now() < end) {
      await each?.();
      await shoot();
    }
  };

  await page.executeJavaScript(`(() => { const a = document.createElement('img'); a.id = 'arrow'; a.src = ${JSON.stringify(ARROW)}; a.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;pointer-events:none'; document.body.append(a); })()`);
  await move(await find(...presses.at(-1).slice(1)));
  down();
  await sleep(2500);
  for (const [wait, among, name] of presses) {
    await until(Date.now() + wait);
    const [from, to, t] = [at, await find(among, name), Date.now()];
    await until(t + WAY_MS, () => {
      const u = Math.min(1, (Date.now() - t) / (WAY_MS - 100));
      const q = u * u * (3 - 2 * u);
      return move([from[0] + (to[0] - from[0]) * q, from[1] + (to[1] - from[1]) * q]);
    });
    await move(to);
    down();
    await until(Date.now() + 400);
  }
  await until(Date.now() + OPEN_MS);
  const end = Date.now();
  const frames = [];
  for (const [i, { t, size, packed }] of shots.entries()) {
    const png = nativeImage.createFromBitmap(await promisify(zlib.inflate)(await packed), size).toPNG();
    frames.push([png, (shots[i + 1]?.t ?? end) - t]);
  }
  return frames;
}
function loopOf(frames) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flockwork-loop-'));
  try {
    const args = frames.flatMap(([png, ms], i) => {
      const name = path.join(dir, `${i}.png`);
      fs.writeFileSync(name, png);
      return ['-d', String(ms), '-lossy', '-q', '82', '-m', '6', name];
    });
    const out = path.join(dir, 'loop.webp');
    execFileSync('img2webp', ['-loop', '0', '-kmin', '40', '-kmax', '120', ...args, '-o', out], { stdio: 'ignore' });
    return fs.readFileSync(out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function take({ file, day, size: [width, height] = [1440, 900], steps, browser, film: presses, see }) {
  const w = open(width, height, file);
  try {
    const page = w.webContents;
    const load = () => page.loadFile(INDEX, { search: day });
    await load();
    await page.executeJavaScript(`localStorage.setItem('look:theme', JSON.stringify('dark'))`);
    await load();
    await sleep(1500);
    // Not of the app itself: the lights of the window, which macOS draws, and the word that this is demo data (README.md says so).
    await page.insertCSS('.tb-lights { visibility: hidden }');
    await page.executeJavaScript(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Demo data')?.remove()`);
    await sleep(500);
    for (const s of steps) {
      if (s.js) await page.executeJavaScript(s.js, true);
      else for (const kind of ['keyDown', 'keyUp']) page.sendInputEvent({ type: kind, keyCode: s.key, modifiers: s.mod ?? [] });
      await sleep(1500);
    }
    if (browser) await putBrowser(page, browser);
    const seen = await page.executeJavaScript(`document.body.innerText.includes(${JSON.stringify(see)})`);
    if (!seen) throw new Error(`"${see}" is not on the page`);
    return { file, png: presses ? loopOf(await film(page, presses)) : (await page.capturePage()).toPNG() };
  } catch (e) {
    throw new Error(`${file}: ${e.message}`);
  } finally {
    w.destroy();
  }
}

if (!fs.existsSync(INDEX)) {
  console.error('Run "npm run build" first.');
  process.exit(1);
}
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flockwork-pictures-'));
app.setPath('userData', userData);
app.commandLine.appendSwitch('lang', 'en-GB'); // one kind of clock in all of them, and in the film
app.dock?.hide();
app.on('window-all-closed', () => {});

const end = (code, why) => {
  if (why) console.error(why);
  try {
    fs.rmSync(userData, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Chromium still writes there: the system clears its temporary folder.
  }
  app.exit(code);
};
setTimeout(() => end(1, 'Timed out'), TIMEOUT_MS);

app.whenReady().then(async () => {
  const only = process.argv.slice(2);
  const taken = [];
  for (const p of PICTURES.filter((x) => !only.length || only.includes(x.file))) taken.push(await take(p));
  for (const { file, png } of taken) {
    fs.writeFileSync(path.join(ROOT, 'docs', file), png);
    console.log(`docs/${file}  ${Math.round(png.length / 1024)} KB`);
  }
  end(0);
}).catch((e) => end(1, e.message));

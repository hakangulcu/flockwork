// Takes the pictures of README.md and docs/interface.md from the built window with its demo data, in a hidden Electron window
// (dark, 2x). Every name in them is made up. Run from the repository root, after "npm run build":
//   node_modules/.bin/electron scripts/readme-pictures.cjs
// The times on them are those of now: at night, put the TZ of a place where it is day in front.
// All are taken before any is written: if one fails, the old ones stay.

const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const INDEX = path.join(ROOT, 'dist', 'window', 'index.html');
const TIMEOUT_MS = 120_000;

const tab = (n) => ({ key: String(n), mod: ['meta'] });
const press = (name) => ({ js: `(() => { const b = [...document.querySelectorAll('.wings button')].find((x) => (x.ariaLabel || x.textContent).startsWith(${JSON.stringify(name)})); if (!b) throw new Error('Not on the map: ' + ${JSON.stringify(name)}); b.click(); })()` });
const type = (text) => ({ js: `(() => { const i = document.activeElement; if (i.tagName !== 'INPUT') throw new Error('The search did not open'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(text)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()` });
const click = (among, words) => ({ js: `(() => { const b = [...document.querySelectorAll(${JSON.stringify(among)})].find((x) => x.textContent.trim().startsWith(${JSON.stringify(words)})); if (!b) throw new Error('Not there: ' + ${JSON.stringify(words)}); b.click(); })()` });
// Marks words of the chat that is open at the right, and opens the menu on them.
const mark = (words) => ({ js: `(() => { const all = document.createTreeWalker(document.querySelector('.c-side'), NodeFilter.SHOW_TEXT); for (let n; (n = all.nextNode()); ) { const i = n.textContent.indexOf(${JSON.stringify(words)}); if (i < 0) continue; const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + ${words.length}); getSelection().removeAllRanges(); getSelection().addRange(r); const b = r.getBoundingClientRect(); n.parentElement.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.x + 4, clientY: b.y + 8, button: 2 })); return; } throw new Error('Not in the chat: ' + ${JSON.stringify(words)}); })()` });

// Scrolls what is open at the right until these words stand so many pixels below its top edge.
const scroll = (words, gap) => ({ js: `(() => { const h = [...document.querySelectorAll('.c-side *')].filter((x) => x.children.length < 3 && x.textContent.trim().startsWith(${JSON.stringify(words)})).pop(); if (!h) throw new Error('Not at the right: ' + ${JSON.stringify(words)}); let s = h.parentElement; while (!(s.scrollHeight > s.clientHeight + 4 && getComputedStyle(s).overflowY !== 'visible')) s = s.parentElement; s.scrollTop += h.getBoundingClientRect().top - s.getBoundingClientRect().top - ${gap}; })()` });
const whole = { js: `[...document.querySelectorAll('.c-side button')].find((x) => x.ariaLabel === 'Whole window').click()` };

// day: the demo's day, as in the address of the window; see: words that must be on the page.
const PICTURES = [
  { file: 'look-map.png', day: '', size: [1728, 1440], steps: [tab(4)], see: 'chats and' },
  { file: 'home.png', day: '', steps: [], see: 'need you' },
  { file: 'look-chat.png', day: '', steps: [tab(4), press('Cut token cost · Implementer')], see: 'Add prompt caching' },
  { file: 'look-agents.png', day: 'projects=agents', steps: [tab(3)], see: '85 agents' },
  { file: 'look-projects.png', day: '', steps: [tab(2)], see: 'Update quickstart' },
  { file: 'look-task.png', day: '', steps: [{ key: 'k', mod: ['meta'] }, type('dark mode'), { key: 'Enter' }], see: 'Add dark mode' },
  { file: 'look-heard.png', day: 'heard=usual', steps: [tab(3), press('Order expiry · Lead'), mark('Cancel unpaid orders after 14 days'), click('[role=menuitem]', 'Who heard this?'), click('.c-side button', '14 days')], see: '8 chats have it' },
  { file: 'look-unheard.png', day: 'task=ready', steps: [tab(3), scroll('I did not look at orders', 14)], see: 'Left out, as Sonnet read it' },
  { file: 'look-github.png', day: 'task=answers', steps: [scroll('Meanwhile, in', 20)], see: '2 of 12 checks failed' },
  { file: 'look-both.png', day: 'both=rest&on=pair', steps: [tab(3), whole, scroll('Finished ', 36)], see: 'Side by side' },
  { file: 'look-switches.png', day: 'switches=usual', size: [1200, 780], steps: [click('[role=switch][aria-checked=false]', ''), click('button', 'Output')], see: 'Does not fit' },
  { file: 'look-small.png', day: 'small=usual', size: [320, 700], steps: [], see: 'Parcel rates' },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function take({ file, day, size: [width, height] = [1440, 900], steps, see }) {
  const w = new BrowserWindow({
    show: false,
    width,
    height,
    useContentSize: true,
    enableLargerThanScreen: true,
    webPreferences: { offscreen: { deviceScaleFactor: 2 }, sandbox: true, backgroundThrottling: false, partition: file },
  });
  try {
    const page = w.webContents;
    const load = () => page.loadFile(INDEX, { search: day });
    await load();
    await page.executeJavaScript(`localStorage.setItem('look:theme', JSON.stringify('dark'))`);
    await load();
    await sleep(1500);
    for (const s of steps) {
      if (s.js) await page.executeJavaScript(s.js, true);
      else for (const kind of ['keyDown', 'keyUp']) page.sendInputEvent({ type: kind, keyCode: s.key, modifiers: s.mod ?? [] });
      await sleep(1500);
    }
    const seen = await page.executeJavaScript(`document.body.innerText.includes(${JSON.stringify(see)})`);
    if (!seen) throw new Error(`"${see}" is not on the page`);
    return { file, png: (await page.capturePage()).toPNG() };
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
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-pictures-'));
app.setPath('userData', userData);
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
  const taken = [];
  for (const p of PICTURES) taken.push(await take(p));
  for (const { file, png } of taken) {
    fs.writeFileSync(path.join(ROOT, 'docs', file), png);
    console.log(`docs/${file}  ${Math.round(png.length / 1024)} KB`);
  }
  end(0);
}).catch((e) => end(1, e.message));

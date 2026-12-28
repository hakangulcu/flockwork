// Runs the built app (dist/main/main.js) as it is, but nobody sees it: its window is never shown, it has no Dock icon and it
// asks macOS for nothing. The window draws all the same, as if it were in front. The test tells it over a socket what to do.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { BrowserWindow, Notification, app } from 'electron';

const { LOAD_CONTROL, LOAD_ROOT, HOME } = process.env;
app.commandLine.appendSwitch('use-mock-keychain'); // no question about the keychain of this home
app.setActivationPolicy('accessory');
app.dock?.hide();
app.setPath('home', HOME);
Notification.isSupported = () => false;
let hidden = false; // the user closed the window
const throttle = () => BrowserWindow.getAllWindows().forEach((w) => w.webContents.setBackgroundThrottling(hidden));
BrowserWindow.prototype.show = () => ((hidden = false), throttle());
BrowserWindow.prototype.focus = () => {};
BrowserWindow.prototype.hide = () => ((hidden = true), throttle());

const page = fs.readFileSync(path.join(import.meta.dirname, 'page.js'), 'utf8');
const control = net.connect(LOAD_CONTROL);
const tell = (m) => control.write(`${JSON.stringify(m)}\n`);
control.on('error', () => {});
control.on('close', () => process.kill(process.pid, 'SIGTERM')); // the test is over
tell({ from: 'window', pid: process.pid });
app.on('browser-window-created', (_e, w) => {
  w.webContents.setBackgroundThrottling(false);
  w.webContents.on('dom-ready', () => {
    if (!w.webContents.getURL().startsWith('app:')) return;
    throttle(); // a page that loads again would draw once a second, as one that nobody sees
    w.webContents
      .executeJavaScript(page)
      .then(() => tell({ type: 'page' }))
      .catch(() => {});
  });
});
let rest = '';
control.on('data', (d) => {
  const lines = (rest + d).split('\n');
  rest = lines.pop();
  for (const l of lines) void got(JSON.parse(l));
});
async function got({ id, type, code, file, x, y }) {
  const [w] = BrowserWindow.getAllWindows();
  let value = null;
  try {
    if (type === 'run') value = await w.webContents.executeJavaScript(code);
    else if (type === 'click') {
      for (const e of ['mouseMove', 'mouseDown', 'mouseUp']) w.webContents.sendInputEvent({ type: e, x, y, button: 'left', clickCount: 1 });
      w.webContents.sendInputEvent({ type: 'mouseMove', x: 2, y: 2 }); // what the pointer stands on says more
    } else if (type === 'close') w.close();
    else if (type === 'open') app.emit('activate');
    else if (type === 'picture') fs.writeFileSync(file, (await w.webContents.capturePage()).toPNG());
  } catch (err) {
    value = { error: String(err) }; // the page was loading
  }
  tell({ type: 'reply', id, value });
}

// For the engine alone, which this app starts: probe.cjs measures inside it.
process.env.NODE_OPTIONS = `--require ${path.join(import.meta.dirname, 'probe.cjs')}`;
await import(path.join(LOAD_ROOT, 'dist/main/main.js'));

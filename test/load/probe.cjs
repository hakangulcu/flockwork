// Loaded into the app's engine before its own code. Says how long the engine's event loop stood still, what helpers it
// started (ps, lsof, git), and where it listens. It changes nothing in the engine.
const { LOAD_CONTROL, LOAD_BLOCK = 50 } = process.env;
delete process.env.NODE_OPTIONS; // not for what the engine starts
if (LOAD_CONTROL && process.argv[1]?.endsWith('main.js')) {
  const net = require('node:net');
  const path = require('node:path');
  const { ChildProcess } = require('node:child_process');
  const TICK = 20;
  const control = net.connect(LOAD_CONTROL);
  control.on('error', () => {});
  control.unref();
  const tell = (m) => control.writable && control.write(`${JSON.stringify(m)}\n`);
  tell({ from: 'engine', pid: process.pid, began: Math.round(performance.timeOrigin) });

  // Its first line is for the app: the port and the token of this run.
  const { write } = process.stdout;
  process.stdout.write = function (chunk, ...rest) {
    process.stdout.write = write;
    tell({ type: 'ready', ...JSON.parse(String(chunk)) });
    return write.call(this, chunk, ...rest);
  };

  let helpers = {};
  const { spawn } = ChildProcess.prototype;
  ChildProcess.prototype.spawn = function (options) {
    const name = path.basename(options.file);
    helpers[name] = (helpers[name] ?? 0) + 1;
    return spawn.call(this, options);
  };

  // A timer that should come every 20 ms: what comes later than that is time in which the engine did nothing else. The
  // processor time in it tells the engine's own work from a Mac that was too busy to run it.
  let timer = null;
  let last = 0;
  let cpu = null;
  const tick = () => {
    const now = performance.now();
    const used = process.cpuUsage(cpu);
    if (now - last - TICK >= LOAD_BLOCK) tell({ type: 'block', at: Date.now(), ms: Math.round(now - last - TICK), cpu: Math.round((used.user + used.system) / 1000) });
    last = now;
    cpu = process.cpuUsage();
  };
  const start = () => {
    last = performance.now();
    cpu = process.cpuUsage();
    timer ??= setInterval(tick, TICK);
    timer.unref();
  };
  start();
  control.on('data', (d) => {
    // While the test measures an app that does nothing, nothing of the test runs in it.
    if (String(d).includes('rest')) timer = clearInterval(timer) ?? null;
    if (String(d).includes('work')) start();
  });
  setInterval(() => {
    if (!timer) return;
    tell({ type: 'helpers', helpers });
    helpers = {};
  }, 5_000).unref();
}

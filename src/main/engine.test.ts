import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION } from '../shared/protocol.js';
import { launchEngine } from './engine.js';

const READY = JSON.stringify({ type: 'ready', port: 4567, token: 'secret', protocolVersion: PROTOCOL_VERSION });

// A stand-in engine. Like the real one, it exits when its stdin closes.
function fakeEngine(body: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'orch-engine-'));
  const file = path.join(dir, 'main.cjs');
  writeFileSync(
    file,
    `process.stdin.on('end', () => { console.log('stdin closed'); process.exit(3); }); process.stdin.resume();
     setInterval(() => {}, 1000);
     ${body}`,
  );
  return file;
}
const quiet = { allowedOrigins: ['app://orchestrator'], log: () => {} };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('launchEngine', () => {
  it('reads the ready line, keeps stdin open, passes the allowed origins, and stops the engine with SIGTERM', async () => {
    const lines: string[] = [];
    const engine = launchEngine({
      ...quiet,
      log: (l) => lines.push(l),
      enginePath: fakeEngine(`console.log(${JSON.stringify(READY)});
        console.log('origins ' + process.env.ORCHESTRATOR_ALLOWED_ORIGINS);
        process.on('SIGTERM', () => { console.log('bye'); process.exit(0); });`),
    });
    expect(await engine.ready).toEqual(JSON.parse(READY));
    await sleep(300);
    expect(engine.running).toBe(true); // stdin stays open while the app runs
    await engine.stop();
    expect(await engine.exited).toEqual({ code: 0, signal: null });
    expect(lines).toEqual(['origins app://orchestrator', 'bye']);
  });

  it('refuses an engine whose first line is not a ready line of this protocol', async () => {
    await expect(launchEngine({ ...quiet, enginePath: fakeEngine(`console.log('hello')`) }).ready).rejects.toThrow('not JSON');
    const old = JSON.stringify({ type: 'ready', port: 1, token: 't', protocolVersion: PROTOCOL_VERSION + 1 });
    await expect(launchEngine({ ...quiet, enginePath: fakeEngine(`console.log(${JSON.stringify(old)})`) }).ready).rejects.toThrow('Quit it and start it again');
  });

  it('stops an engine that is still starting', async () => {
    const engine = launchEngine({ ...quiet, enginePath: fakeEngine(`setTimeout(() => console.log(${JSON.stringify(READY)}), 5000)`) });
    await sleep(200);
    await engine.stop();
    expect(engine.running).toBe(false);
    await expect(engine.ready).rejects.toThrow();
  });

  it('kills an engine that ignores SIGTERM once the wait is over', async () => {
    const engine = launchEngine({
      ...quiet,
      enginePath: fakeEngine(`process.on('SIGTERM', () => {}); console.log(${JSON.stringify(READY)});`),
    });
    await engine.ready;
    await engine.stop(300);
    expect(await engine.exited).toEqual({ code: null, signal: 'SIGKILL' });
  });
});

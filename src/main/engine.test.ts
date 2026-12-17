import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION } from '../shared/protocol.js';
import { startEngine } from './engine.js';

// A stand-in engine: prints the given first line, then waits until it gets SIGTERM.
function fakeEngine(firstLine: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'orch-engine-'));
  const file = path.join(dir, 'main.cjs');
  writeFileSync(
    file,
    `console.log(${JSON.stringify(firstLine)});
     console.log('origins ' + process.env.ORCHESTRATOR_ALLOWED_ORIGINS);
     process.on('SIGTERM', () => { console.log('bye'); process.exit(0); });
     setInterval(() => {}, 1000);`,
  );
  return file;
}

describe('startEngine', () => {
  it('reads the ready line, passes the allowed origins, and stops the engine with SIGTERM', async () => {
    const ready = { type: 'ready', port: 4567, token: 'secret', protocolVersion: PROTOCOL_VERSION };
    const lines: string[] = [];
    const engine = await startEngine({ enginePath: fakeEngine(JSON.stringify(ready)), allowedOrigins: ['app://orchestrator'], log: (l) => lines.push(l) });
    expect(engine.ready).toEqual(ready);
    let exit: unknown = 'running';
    engine.onExit((code) => (exit = code));
    await engine.stop();
    expect(exit).toBe(0);
    expect(lines).toEqual(['origins app://orchestrator', 'bye']);
  });

  it('refuses an engine whose first line is not a ready line of this protocol', async () => {
    const quiet = { log: () => {}, allowedOrigins: [] };
    await expect(startEngine({ ...quiet, enginePath: fakeEngine('hello') })).rejects.toThrow('not JSON');
    const old = JSON.stringify({ type: 'ready', port: 1, token: 't', protocolVersion: PROTOCOL_VERSION + 1 });
    await expect(startEngine({ ...quiet, enginePath: fakeEngine(old) })).rejects.toThrow('protocol');
  });
});

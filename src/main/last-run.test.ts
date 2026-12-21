import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startRun } from './last-run.js';

describe('how the last run ended', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(2026, 11, 21, 20, 30) });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is said once at the next start when it wrote no end, with the last minute it ran; a run that ended, or one on another folder, is not told of', () => {
    const [dir, beside] = [1, 2].map(() => mkdtempSync(path.join(tmpdir(), 'orch-run-'))) as [string, string];
    const lines: string[] = [];
    const start = (folder = dir) => startRun(folder, (l) => lines.push(l));
    expect(start().notice).toBeNull(); // the first run there is
    vi.advanceTimersByTime(6.5 * 60_000);
    vi.clearAllTimers(); // it is gone, without a word
    vi.setSystemTime(new Date(2026, 11, 21, 22, 0));

    expect(start(beside).notice).toBeNull();
    expect(lines).toEqual([]);
    const second = start();
    expect(second.notice).toBe('Orchestrator ended without closing at about 20:36.');
    expect(lines).toEqual([expect.stringMatching(/^the last run ended without closing: it last gave a sign at 2026-12-21 20:36:00\.000 /)]);
    second.end('quit by the user');
    expect(lines.slice(1)).toEqual(['app ended: quit by the user']);
    vi.advanceTimersByTime(5 * 60_000); // no sign of life after the end
    expect(start().notice).toBeNull();

    vi.clearAllTimers();
    vi.setSystemTime(new Date(2026, 11, 23, 9, 0));
    expect(start().notice).toBe('Orchestrator ended without closing on 21 December at about 22:05.');
  });
});

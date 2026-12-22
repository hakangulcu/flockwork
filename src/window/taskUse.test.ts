import { expect, it } from 'vitest';
import type { AppState } from '../shared/protocol';
import { makeDemo } from './demo/data';
import { Model, clock } from './model';
import { initialState, reduce } from './state/reducer';
import { progressText, useText } from './taskUse';

const NOW = new Date(2026, 11, 17, 15, 0).getTime();
const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
const demo = makeDemo(NOW).events.reduce(reduce, initialState);
const model = (x: Partial<AppState>, offline = false) => new Model({ ...demo.app!, ...x }, {}, new Set(), NOW, {}, offline);
const none = { tokens: null, workMs: 0 };

it('says what a task used: a share is an estimate, and what a CLI does not report is no zero', () => {
  const sum = { tokens: { input: 1_200_000, output: 800, cached: 14_000_000 }, agents: 3, workMs: 72 * 60_000 };
  const text = (today: object, shares: { accountId: string; week: number | null; fiveHours: number | null }[]) =>
    useText(model({ use: { chats: [], accounts: [], tasks: [{ taskId: 't-dark', today: today as typeof sum, week: sum, shares }] } }), 't-dark')!;
  const share = { accountId: 'acc-work', week: 12.4, fiveHours: 0.3 };
  expect(text(sum, [share]).text).toBe('Today 1.2M tokens in, 800 out with 3 agents, 1 h 12 min at work; about 12% of the week of Claude Work');
  expect(text(sum, [share]).more).toContain('14.0M read from the cache');
  expect(text(sum, [share]).more).toContain('Took under 1% of the 5 hours of Claude Work');
  expect(text({ ...none, gaps: true }, []).text).toBe('Today tokens not reported');
  expect(text({ ...sum, gaps: true }, []).text).toContain('at least 1.2M tokens in');
  expect(useText(model({ use: undefined }), 't-dark')).toBeNull();
});

it('says when it last moved, and why it only looks busy; not while disconnected', () => {
  const last = { at: at(-58), kind: 'file' as const, text: 'auth.ts' };
  const app = { progress: [{ taskId: 't-dark', last, stalled: { since: at(-58), why: 'Coder ran the same command 14 times' } }] };
  expect(progressText(model(app), 't-dark')).toEqual({ text: `Busy without progress since ${clock(at(-58), NOW)}: Coder ran the same command 14 times`, more: 'Last progress: a changed file, auth.ts', stalled: true });
  expect(progressText(model(app, true), 't-dark')).toEqual({ text: `Last progress ${clock(at(-58), NOW)}: a changed file`, more: 'auth.ts', stalled: false });
  const before = { progress: [{ taskId: 't-dark', last: { ...last, at: at(-2 * 24 * 60) }, stalled: null }] };
  expect(progressText(model(before), 't-dark')!.text).toMatch(/^Last progress Tue \d\d?:00[^,]*: a changed file$/); // the day once
});

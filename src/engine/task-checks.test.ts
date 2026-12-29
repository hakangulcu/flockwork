import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Chat, Task, TaskChecks, TrailSummary } from '../shared/protocol.js';
import { TaskChecksWatch } from './task-checks.js';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function watched(read: () => Promise<TrailSummary>) {
  const task = { id: 'T', status: 'open', worktreePath: '/wt' } as Task;
  const put = (t: Task, checks: TaskChecks | null) => void (checks ? (t.checks = checks) : delete t.checks);
  const watch = new TaskChecksWatch({ task: () => task, tasks: () => [task], chat: () => undefined, chats: (): Chat[] => [], read, put, log: () => {} });
  watch.start();
  return { task, saw: () => watch.saw({ type: 'task', task }) };
}
const none = { checks: [] } as unknown as TrailSummary;

it('reads a task again when its code is found in another folder', async () => {
  const read = vi.fn(async () => none);
  const { task, saw } = watched(read);
  await vi.advanceTimersByTimeAsync(1_000);
  saw();
  await vi.advanceTimersByTimeAsync(1_000);
  expect([read.mock.calls.length, task.checks]).toEqual([1, { failed: 0, kinds: [] }]);
  task.codeWorktreePath = '/code';
  saw();
  expect(task.checks).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1_000);
  expect([read.mock.calls.length, task.checks]).toEqual([2, { failed: 0, kinds: [] }]);
});

it('tries again by itself after an error, and not for ever', async () => {
  const HOUR = 3_600_000;
  const once = watched(vi.fn(async () => none).mockRejectedValueOnce(new Error('busy')));
  await vi.advanceTimersByTimeAsync(HOUR);
  expect(once.task.checks).toEqual({ failed: 0, kinds: [] });
  const read = vi.fn(async (): Promise<TrailSummary> => Promise.reject(new Error('broken')));
  const always = watched(read);
  await vi.advanceTimersByTimeAsync(HOUR);
  const tried = read.mock.calls.length;
  always.saw(); // any other news of the task starts nothing
  await vi.advanceTimersByTimeAsync(HOUR);
  expect([tried > 1, read.mock.calls.length, always.task.checks]).toEqual([true, tried, undefined]);
});

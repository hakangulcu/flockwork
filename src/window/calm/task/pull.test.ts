// What the task's side knows of the pull request, and of the answer of a step. React runs the hooks for real, on a page that is only what it needs of one.
import { act, createElement, type ReactNode } from 'react';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { MergeState, PullState, Task, Trail } from '../../../shared/protocol';
import { useDetail } from './Proof';
import { usePull, type Pulling } from './usePull';

let root: { render(x: ReactNode): void; unmount(): void };
beforeAll(async () => {
  const on = { addEventListener() {}, removeEventListener() {} };
  const doc = { ...on, nodeType: 9, activeElement: null };
  for (const [k, v] of Object.entries({ ...on, window: globalThis, document: doc, HTMLIFrameElement: class {}, IS_REACT_ACT_ENVIRONMENT: true })) vi.stubGlobal(k, v);
  const { createRoot } = await import('react-dom/client');
  root = createRoot({ ...on, nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', ownerDocument: doc } as unknown as HTMLElement);
});
afterAll(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const plan = { repo: 'me/app', branch: 'task/a', base: 'main', head: 'h1', account: 'me', public: true, title: 'T', text: '' };
const none: PullState = { pull: null, sure: true, plan, why: null, said: null, late: null };
let says: { get_pull: () => PullState | Promise<PullState>; open_pull: () => PullState };
let now: Pulling;
const run = async ({ type }: { type: string }) => says[type as keyof typeof says]();
const Side = ({ t, head }: { t: Partial<Task>; head: string }) => {
  now = usePull(t as Task, { way: 'push', step: 'pushed', link: 'x', at: { head, base: 'b' } } as MergeState, run);
  return null;
};
let no = 0;
const show = (t: Partial<Task> = {}, head = 'h1') => act(async () => root.render(createElement(Side, { key: no, t: { id: 't', ...t }, head })));
beforeEach(() => void no++);

it('shows what is there now after a refusal, and leaves the open dialog as it was', async () => {
  says = {
    get_pull: () => none,
    open_pull: () => {
      says.get_pull = () => ({ ...none, plan: { ...plan, account: 'work' } });
      throw new Error('the GitHub account changed');
    },
  };
  await show();
  await act(async () => now.setAsking(now.plan));
  await act(() => expect(now.open(plan, 'T', '')).rejects.toThrow('the GitHub account changed'));
  expect([now.asking?.account, now.plan?.account]).toEqual(['me', 'work']);
});

it('says of new commits neither that they were merged nor what else was said of the ones before', async () => {
  const merged = { repo: 'me/app', number: 5, merged: 'h1' };
  says = { get_pull: () => ({ ...none, plan: null, pull: merged }), open_pull: () => none };
  await show({ pull: merged });
  expect(now.pull?.number).toBe(5);
  says.get_pull = () => new Promise(() => {}); // GitHub has not answered yet
  await show({ pull: null }, 'h2');
  expect([now.pull, now.plan, now.waits]).toEqual([null, null, true]);
});

it('has no answer any more once there is no step for it, as when he writes to the implementer himself', async () => {
  const conn = { send: async () => ({ answer: 'Refunds go back.' }) } as never;
  const trail = { steps: [{ id: 'ask', rows: { chatId: 'coder', ranges: [[1, 3]] } }] } as unknown as Trail;
  const of = { taskId: 't' };
  const seen: (string | null | undefined)[] = [];
  const Came = ({ step }: { step?: string }) => {
    seen.push(useDetail(conn, of, trail, step).got?.answer);
    return null;
  };
  await act(async () => root.render(createElement(Came, { step: 'ask' })));
  expect(seen.at(-1)).toBe('Refunds go back.');
  seen.length = 0;
  await act(async () => root.render(createElement(Came, {})));
  expect(new Set(seen)).toEqual(new Set([undefined])); // in no drawing: What came out goes by the step
});

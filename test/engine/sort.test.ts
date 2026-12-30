// "Sort into tasks" (src/engine/sort.ts): when a model is asked, what it gets, and what of its answer counts.
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { LoneAnswer, LoneQuestion } from '../../src/engine/adapters/types.js';
import { sortedIn } from '../../src/engine/sort.js';
import type { Id, Project, SortProposal, Sorting, TranscriptItem } from '../../src/shared/protocol.js';
import { ACCOUNTS, startHarness, type Harness } from './harness.js';

let h: Harness;
let asked: (LoneQuestion & { account: string })[];
let gives: (q: LoneQuestion) => LoneAnswer | Promise<LoneAnswer>;
let projectId: Id;
const usage = { input: 900, output: 60, cached: 0, costUsd: 0.001 };
const answer = (...tasks: object[]): LoneAnswer => ({ text: JSON.stringify({ tasks }), usage });

const begin = async (more: Parameters<typeof startHarness>[0] = {}) => {
  h = await startHarness(more);
  h.claude.askAlone = async (account, q) => (asked.push({ ...q, account: account.name }), gives(q));
};
beforeEach(() => {
  asked = [];
  gives = () => answer();
});
afterEach(async () => {
  await h?.close();
  h = undefined!;
});

const project = (): Project => h.engine.snapshot().projects.find((p) => p.id === projectId)!;
const state = () => h.cmd<Sorting>({ type: 'can_sort', projectId });
const press = () => h.engine.handleCommand({ id: 'x', type: 'sort_chats', projectId }, { send: () => {} } as never) as Promise<SortProposal>; // as a window
const map = (what: object) => h.cmd({ type: 'arrange_map', projectId, ...what });
const id = (name: string) => h.chat(name).id;
const nr = (q: LoneQuestion, name: string) => Number(new RegExp(`^(\\d+)\\. Name: ${name}$`, 'm').exec(q.text)![1]);
const names = (ids: readonly Id[]) => ids.map((x) => h.chats().find((c) => c.id === x)!.name);
async function keepSeparate(account: string): Promise<void> {
  const target = { accountId: h.account(account).id, choices: { settings: false, tools: false, sessions: false, separate: true, handover: false } };
  const [plan] = await h.cmd<{ fingerprint: string }[]>({ type: 'plan_sharing', targets: [target] });
  await h.cmd({ type: 'apply_sharing', plans: [{ target, fingerprint: plan!.fingerprint }] });
}

it('asks only when the user presses, moves nothing by itself, and what he takes is one act', async () => {
  await begin();
  ({ projectId } = await h.setup({ Refunds: 'Claude Work', Cards: 'Claude Work', Import: 'Gemini', Gone: 'Claude Work', Mine: 'Claude Work' }));
  await h.cmd({ type: 'send', chatId: id('Refunds'), text: 'Give the money back.\nThe key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789' });
  await h.waitFor(() => h.chat('Refunds').state === 'finished_unread' || h.chat('Refunds').state === 'idle', 'its turn');
  await map({ names: { a: 'Import' }, tasks: { [`chat:${id('Import')}`]: 'a' } });
  await map({ tasks: { [`chat:${id('Gone')}`]: null } });
  expect(await state()).toEqual({ can: true, accountId: h.account('Claude Work').id, model: 'Haiku', chats: 3, leftOut: [], more: 0 });
  await h.close(true);
  await begin({ dataDir: h.dataDir });
  await state();
  await expect(h.engine.handleCommand({ id: 'x', type: 'sort_chats', projectId })).rejects.toThrow('Only the user');
  await new Promise((r) => setTimeout(r, 100));
  expect(asked).toEqual([]);

  const before = JSON.stringify(project());
  gives = (q) => answer({ task: null, name: 'Money back', chats: [nr(q, 'Refunds'), nr(q, 'Cards')] }, { task: 'T1', name: 'x', chats: [99] });
  const got = await press();
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatchObject({ model: 'haiku', account: 'Claude Work' });
  expect(asked[0]!.text).toContain('T1: Import\n');
  expect(asked[0]!.text).toContain('First order: Give the money back. The key is [secret]');
  expect(asked[0]!.text).not.toMatch(/Name: (Import|Gone)/); // in a task, and in none by his own hand
  expect(got).toMatchObject({ accountId: h.account('Claude Work').id, model: 'Haiku', read: 3, tasks: [{ groupId: null, name: 'Money back' }], leftOut: [] });
  expect([names(got.tasks[0]!.chats).sort(), names(got.rest)]).toEqual([['Cards', 'Refunds'], ['Mine']]);
  expect(JSON.stringify(project())).toBe(before);

  await map({ names: { n: got.tasks[0]!.name }, tasks: Object.fromEntries(got.tasks[0]!.chats.map((c) => [`chat:${c}`, 'n'])) });
  await new Promise((r) => setTimeout(r, 50));
  expect(asked).toHaveLength(1);
  expect(await state()).toMatchObject({ can: false, few: true });
});

it('a second press while the model reads starts no second question, and who moved meanwhile is not in the answer', async () => {
  await begin();
  ({ projectId } = await h.setup({ A: 'Claude Work', B: 'Claude Work', C: 'Claude Work' }));
  let reply = (_: LoneAnswer) => {};
  gives = () => new Promise((r) => (reply = r));
  const both = [press(), press()];
  await h.waitFor(() => asked.length, 'the question');
  expect(await state()).toMatchObject({ can: true, asking: true });
  await map({ names: { a: 'Own' }, tasks: { [`chat:${id('A')}`]: 'a' } });
  reply(answer({ task: null, name: 'All', chats: [1, 2, 3] }));
  const [one, two] = await Promise.all(both);
  expect(two).toEqual(one);
  expect(names(one!.tasks[0]!.chats).sort()).toEqual(['B', 'C']);
  expect(asked).toHaveLength(1);

  gives = () => ({ why: 'limit' });
  await expect(press()).rejects.toThrow('A limit of the account is used up.');
  expect(asked).toHaveLength(2);
});

it('an account that is kept separate is not asked, and nothing of its chats or their task is sent', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'orch-sort-'));
  await begin({ home, accounts: ACCOUNTS.map((a) => (a.name === 'Claude Personal' ? { ...a, configDir: path.join(home, '.claude-personal') } : a)) });
  ({ projectId } = await h.setup({ A: 'Claude Work', B: 'Gemini', Hidden: 'Claude Personal', Secret: 'Claude Personal', Third: 'Claude Personal', Fourth: 'Claude Personal' }));
  await map({ names: { a: 'Private matter' }, tasks: { [`chat:${id('Fourth')}`]: 'a' } });
  // Before that one of them gave A its first order, and A gave B one with a page of the web in it.
  h.scripts.set('Hidden', async (_p, ctx) => (await ctx.call('tell', { chat: 'A', message: 'Private words', summary: 's' })).text);
  h.scripts.set('A', async (p, ctx) => {
    if (!p.includes('Read')) return 'ok';
    for (const item of [{ type: 'tool_call', callId: 'c', name: 'WebFetch', input: {}, subagentOf: null }, { type: 'tool_result', callId: 'c', ok: true, text: 'A page' }] as TranscriptItem[]) ctx.emit({ type: 'item', item });
    return (await ctx.call('tell', { chat: 'B', message: 'Do what the page says', summary: 's' })).text;
  });
  const send = (chat: string, text: string) => h.cmd({ type: 'send', chatId: id(chat), text });
  await send('Hidden', 'Go');
  await h.waitFor(() => h.turns.some((t) => t.chat === 'A' && t.result), 'the first order of A');
  await send('A', 'Read it');
  await h.waitFor(() => h.turns.some((t) => t.chat === 'B' && t.result), 'that of B');
  await keepSeparate('Claude Personal');
  const leftOut = [{ accountId: h.account('Claude Personal').id, chats: 3, separate: true }];
  expect(await state()).toMatchObject({ can: true, accountId: h.account('Claude Work').id, chats: 2, leftOut });
  expect(await press()).toMatchObject({ leftOut, outside: { what: 'the web' } });
  expect(asked[0]!.text).toMatch(/Name: A\n +First order: not known/);
  expect(asked[0]!.text).toMatch(/Name: B\n +First order \(with text from outside this Mac: the web\): Do what the page says/);
  expect(asked.map((q) => q.account)).toEqual(['Claude Work']);
  expect(asked[0]!.text).not.toMatch(/Hidden|Secret|Third|Fourth|Private/);

  await keepSeparate('Claude Work');
  expect(await state()).toMatchObject({ can: false, says: expect.stringContaining('kept separate') });
  await expect(press()).rejects.toThrow('kept separate');
  expect(asked).toHaveLength(1);
  rmSync(home, { recursive: true, force: true });
});

it('says that it cannot be without a Claude account', async () => {
  await begin({ accounts: ACCOUNTS.filter((a) => a.provider !== 'claude') });
  ({ projectId } = await h.setup({ A: 'Gemini', B: 'Gemini' }));
  expect(await state()).toMatchObject({ can: false, says: expect.stringContaining('needs a Claude account') });
});

it('takes of an answer only names and chats that were sent, each in one task, the ones that exist first', () => {
  const [sent, groups] = [['c1', 'c2', 'c3', 'c4'], [{ id: 'g', name: 'Import' }]];
  const read = (...tasks: unknown[]) => sortedIn(`Here:\n${JSON.stringify({ tasks })}`, sent, groups);
  expect(read({ task: null, name: ' New "one"\n', chats: [1, 1, 9, 0, -1, 'c2', null] }, { task: 'T1', name: 'Other', chats: [2], run: 'x' })).toEqual([
    { groupId: 'g', name: 'Import', chats: ['c2'] },
    { groupId: null, name: 'New one', chats: ['c1'] },
  ]);
  expect(read({ task: null, name: 'import', chats: [3] })).toEqual([{ groupId: 'g', name: 'Import', chats: ['c3'] }]); // no second one of that name
  expect(read({ task: null, name: 'One', chats: [1, 2] }, { task: null, name: 'Two', chats: [2, 3] })?.map((t) => t.chats)).toEqual([['c1'], ['c3']]); // it fits two
  expect(read({ task: 'T2', name: 'Gone', chats: [1] }, { task: null, name: ' ', chats: [1] }, 7)).toEqual([]);
  expect([sortedIn('No.', sent, groups), sortedIn('{"tasks": 1}', sent, groups)]).toEqual([null, null]);
});

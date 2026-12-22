import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hide, writeRecord, type RecordAsk, type RecordDeps } from '../../src/engine/record.js';
import { Store } from '../../src/engine/store.js';
import type { Chat, Message, Project, RecordResult, SharingPlan, Task, TranscriptItem } from '../../src/shared/protocol.js';
import { startHarness } from './harness.js';

let dir: string;
let folder: string;
let store: Store;
let now: number;
let deps: RecordDeps & { chats: Chat[]; tasks: Task[]; projects: Project[] };
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'orch-record-'));
  folder = path.join(dir, 'out');
  mkdirSync(folder);
  store = new Store(dir);
  now = Date.parse('2026-12-21T10:00:00.000Z');
  deps = {
    store,
    now: () => now,
    chats: [],
    projects: [{ id: 'web', name: 'Web app', repoPath: '/r' } as Project, { id: 'old', name: 'Old client', repoPath: '/old', removedAt: '2026-12-20T00:00:00.000Z' } as Project],
    tasks: [{ id: 'login', projectId: 'web', name: 'Fix login', status: 'open', branch: 'task/fix-login', baseBranch: 'main', coderChatId: null, log: [], createdAt: '2026-12-20T00:00:00.000Z' } as unknown as Task],
    accounts: [{ id: 'a', name: 'Claude Work', provider: 'claude' }, { id: 'g', name: 'Gemini', provider: 'gemini' }, { id: 's', name: 'Client X', provider: 'claude' }],
    separate: (id) => id === 's',
  };
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const chat = (id: string, x: Partial<Chat> = {}) => void deps.chats.push({ id, name: id, accountId: 'a', projectId: 'web', taskId: 'login', model: 'opus', state: 'idle', createdAt: '2026-12-01T00:00:00.000Z', step: null, ...x } as Chat);
const tick = () => new Date((now += 10_000)).toISOString();
const lines = (chatId: string, ...items: TranscriptItem[]) => items.map((item) => store.appendTranscript(chatId, tick(), item).seq)[0]!;
const user = (text: string, from = 'user', messageId?: string): TranscriptItem => ({ type: 'user_text', text, from, ...(messageId ? { messageId } : {}) });
const says = (text: string): TranscriptItem => ({ type: 'assistant_text', text });
const call = (callId: string, name: string, input: unknown): TranscriptItem => ({ type: 'tool_call', callId, name, input, subagentOf: null });
const back = (callId: string, text = 'ok', ok = true, diff?: string): TranscriptItem => ({ type: 'tool_result', callId, ok, text, ...(diff ? { diffs: [{ path: diff, created: false, truncated: false, hunks: [{ oldStart: 1, newStart: 1, lines: ['+new', '-old', '+more'] }] }] } : {}) });
const end = (accountId = 'a', model = 'opus'): TranscriptItem => ({ type: 'turn_end', costUsd: null, inputTokens: 100, outputTokens: 20, ranOn: { accountId, model } });
const message = (id: string, from: string, to: string, kind: Message['kind'], text: string, x: Partial<Message> = {}) =>
  store.putMessage({ id, from, to, kind, text, replyTo: null, status: kind === 'ask' ? 'answered' : 'delivered', reason: null, at: tick(), ...x });

type Fact = { fact: string } & Record<string, unknown>;
async function record(ask: Partial<RecordAsk> = {}) {
  const r = await writeRecord(deps, { of: { all: true }, from: null, to: null, texts: false, also: [], folder, ...ask });
  const [md, jsonl] = r.files.map((f) => readFileSync(f, 'utf8')) as [string, string];
  const facts = jsonl.trim().split('\n').map((l) => JSON.parse(l) as Fact);
  return { ...r, md, jsonl, facts, of: (fact: string) => facts.filter((f) => f.fact === fact) };
}

// The user's order to a lead that asks Beta, changes a file, commits, and whose branch is merged.
function story(secret = '') {
  chat('Lead');
  chat('Beta', { accountId: 'g', model: 'neon', taskId: null });
  lines('Lead', user(`Fix the login ${secret}`), call('1', 'mcp__orchestrator__ask', { chat: 'Beta', message: `What is null? ${secret}` }));
  message('ask-1', 'Lead', 'Beta', 'ask', `What is null? ${secret}`);
  lines('Beta', user(`[From chat "Lead"]\nWhat is null? ${secret}`, 'Lead', 'ask-1'), says(`Nothing ${secret}`), end('g', 'neon'));
  message('ans-1', 'Beta', 'Lead', 'answer', `Nothing ${secret}`, { replyTo: 'ask-1' });
  lines('Lead', back('1', 'Nothing'), call('2', 'Edit', { file_path: '/r/a.ts' }), back('2', '', true, '/r/a.ts'), call('3', 'Bash', { command: `npm test ${secret}` }), back('3', '1 failed', false));
  lines('Lead', call('4', 'Bash', { command: 'git commit -m fix && git push' }), back('4'), says(`Fixed ${secret}`), end());
  deps.tasks[0]!.log.push({ at: tick(), level: 'info', text: 'task/fix-login was merged into main.' });
}

it('says who gave which work to whom, on which account, and what came of it, without any text', async () => {
  story();
  const r = await record({ of: { taskId: 'login' } });
  expect(r.orders).toBe(2);
  expect(r.of('order')).toMatchObject([
    { kind: 'order', by: 'user', to: 'Lead', partOf: null, state: 'done', tokens: { input: 100, output: 20, atLeast: false }, ranOn: [{ account: 'a', model: 'opus' }], probably: false, whole: true },
    { id: 'm:ask-1', kind: 'ask', by: 'Lead', to: 'Beta', partOf: 'o:Lead:1', state: 'done', ranOn: [{ account: 'g', model: 'neon' }] },
  ]);
  expect(r.of('file')).toEqual([{ fact: 'file', order: 'o:Lead:1', edits: 1, added: 2, removed: 1 }]);
  expect(r.of('command')).toEqual([{ fact: 'command', order: 'o:Lead:1', runs: 1, state: 'failed' }]);
  expect(r.of('git')).toEqual([{ fact: 'git', order: 'o:Lead:1', does: ['commit', 'push'], runs: 1, state: 'done' }]);
  expect(r.of('merge')).toMatchObject([{ task: 'login', branch: 'task/fix-login', into: 'main' }]);
  expect(r.facts[0]).toMatchObject({ fact: 'record', version: 1, of: 'task', texts: false, leftOut: { accounts: 0, projects: 0 } });
  expect(r.facts.at(-1)).toEqual({ fact: 'end', orders: 2, tokens: { input: 200, output: 40, atLeast: false }, ordersWithoutTokens: 0, turnsWithoutOrder: 0 });
  expect(r.md).toContain('## Task Fix login, in Web app');
  expect(r.md).toMatch(/the user gave an order to \*\*Lead\*\*\n\n- On Claude Work, opus\n- Result: done\. .*100 tokens in, 20 out\n- Did: 1 file changed \(\+2 −1 lines\); 1 command run \(1 failed\); 1 git command: commit, push\n/);
  expect(r.md).toMatch(/\*\*Lead\*\* asked \*\*Beta\*\*[^#]*- On Gemini, neon/);
  for (const text of ['the login', 'What is', 'Nothing', 'npm', 'a.ts', '/r']) expect(r.md + r.jsonl).not.toContain(text);

  // Only what was given in the span: the ask came behind the order.
  const later = await record({ from: '2026-12-21T10:00:15.000Z' });
  expect(later.of('order')).toMatchObject([{ id: 'm:ask-1', partOf: null }]);
  expect(await record({ from: '2027-01-01T00:00:00.000Z' })).toMatchObject({ orders: 0 });
});

it('has the texts when they are asked for, and never a token, a key or an environment value', async () => {
  const made = [
    'sk-ant-api03-Zm9vYmFyMTIzNDU2', 'ghp_16C7e42F292c6912E7710c838347Ae178B4a', 'AKIAIOSFODNN7EXAMPLE', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'xoxb-1234567890-abcdefghij', 'hunter2hunter2',
    'postgresvalue', 'q9Zt4Lm2Xv7Bn1Kc8Rf3Wd6Hs5Jp0Gy', 'MIIEowIBAAKCAQEA', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc', 'opensesame99', 'lowercasevalue',
  ];
  const [ant, gh, aws, awsSecret, slack, pass, env, random, pem, jwt, flag, exported] = made;
  const secret = `${ant} ${gh} ${aws} ${awsSecret} ${slack} password: ${pass} DB_URL=${env} ${random}\n-----BEGIN RSA PRIVATE KEY-----\n${pem}\n-----END RSA PRIVATE KEY-----\nBearer ${jwt} --token ${flag} export foo=${exported}`;
  story(secret);
  chat('Named', { name: `Uses ${gh}` });
  lines('Named', user('Look at ```\n# this\n<img src=x>'), says('ok'), end());
  const r = await record({ texts: true });
  for (const x of made) expect(r.md + r.jsonl, x).not.toContain(x);
  expect(r.of('order')[0]).toMatchObject({ text: expect.stringMatching(/^Fix the login /), answer: expect.stringMatching(/^Fixed /) });
  expect(r.of('order')[2]).toMatchObject({ text: expect.stringMatching(/^What is null\? /), answer: expect.stringMatching(/^Nothing /) });
  expect(r.of('file')).toMatchObject([{ path: '/r/a.ts' }]);
  expect(r.md).toContain('- Ran `git commit -m fix && git push`');
  expect(r.md).toContain('````text\nLook at ```\n# this\n<img src=x>\n````'); // a text cannot become part of the page

  // Not the beginning of a key either, where a long command is cut.
  lines('Named', user('Run it'), call('long', 'Bash', { command: `${'x '.repeat(90)}ghp_16C7e42F292c6912E7710c8` }), back('long'), end());
  expect((await record({ texts: true })).jsonl).not.toMatch(/ghp|16C7/);

  // What only looks a little like one stays.
  for (const x of ['98fd16a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6', '0b6f3a52-1c7e-4a0e-9d53-6f2f7a1c9b10', '/Users/me/code/web-app/src/components/UserSettingsPage2.tsx', 'TestUserLoginWithTwoFactorAuthentication2']) expect(hide(x)).toBe(x);
  expect(hide('the value-of-mine-1 is here', ['value-of-mine-1'])).toBe('the [secret] is here');
});

it('leaves out what an account that is kept separate or a removed project had a part in, says so, and has it when it is named', async () => {
  story();
  chat('Client chat', { accountId: 's' });
  chat('Old chat', { projectId: 'old', taskId: null });
  lines('Client chat', user('For the client'), says('ok'), end('s'));
  lines('Old chat', user('For the old one'), says('ok'), end());
  // Work of a chat that is in the record, for one that is not; and a chat that worked on the separate account before.
  message('from-s', 'Client chat', 'Lead', 'ask', 'Client words');
  lines('Lead', user('[From chat "Client chat"]\nClient words', 'Client chat', 'from-s'), says('ok'), end());
  chat('Was there');
  lines('Was there', user('Before'), says('ok'), end('s'), user('After'), says('ok'), end());
  const r = await record({ texts: true });
  expect(r.apart).toEqual([{ id: 's', name: 'Client X', what: 'account' }, { id: 'old', name: 'Old client', what: 'project' }]);
  expect(r.of('order').map((o) => [o.by, o.to, o.text])).toEqual([['user', 'Lead', 'Fix the login '], ['user', 'Was there', 'After'], ['Lead', 'Beta', 'What is null? ']]);
  expect(r.facts[0]).toMatchObject({ leftOut: { accounts: 1, projects: 1 } });
  expect(r.md).toContain('**Something is left out:** 1 account kept separate and 1 project that was removed from the app.');
  for (const x of ['Client', 'Old c', 'Before']) expect(r.md + r.jsonl).not.toContain(x);

  const named = await record({ texts: true, also: ['s', 'old'] });
  expect(named.of('order')).toHaveLength(7);
  expect(named.facts[0]).toMatchObject({ leftOut: { accounts: 0, projects: 0 } });
  expect(named.md).not.toContain('left out');
});

it('says nothing that the app does not know: tokens, a model, an account, a guessed link, an end', async () => {
  chat('Lead', { moved: { fromAccountId: 'g', at: '2026-12-21T10:01:00.000Z', why: 'user', mode: 'brief' } });
  chat('Gem', { accountId: 'g', found: 'command' });
  const plainEnd: TranscriptItem = { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null };
  lines('Lead', user('One'), says('ok'), plainEnd); // before the first of its two moves
  store.appendTranscript('Lead', '2026-12-21T10:00:35.000Z', { type: 'note', text: 'Moved from Client to Gemini. Moved by you.' });
  now = Date.parse('2026-12-21T10:00:35.000Z');
  deps.accounts = deps.accounts.filter((a) => a.id !== 's');
  lines('Lead', user('Two'), plainEnd);
  store.appendTranscript('Lead', '2026-12-21T10:01:00.000Z', { type: 'note', text: 'Moved from Gemini to Claude Work. Moved by you.' });
  now = Date.parse('2026-12-21T10:01:00.000Z');
  lines('Lead', user('Three'), call('c', 'Bash', { command: './review.sh' }));
  const seq = lines('Gem', user('review'));
  message(`run-Gem-${seq}`, 'Lead', 'Gem', 'ask', 'review', { reason: 'Probably started by "Lead": a command of that chat names this one.' });
  lines('Lead', back('c'));
  message('waits', 'user', 'Lead', 'user', 'Not read', { status: 'queued' });
  const r = await record();
  expect(r.of('order').map((o) => [o.kind, o.state, o.tokens, o.ranOn, o.probably])).toEqual([
    ['order', 'done', null, [{ account: null, model: null }], false],
    ['order', 'done', null, [{ account: 'g', model: null }], false],
    ['order', 'stopped', null, [{ account: 'a', model: null }], false],
    ['command', 'stopped', null, [{ account: 'g', model: null }], true],
    ['order', 'queued', null, [{ account: 'a', model: null }], false],
  ]);
  expect(r.facts.at(-1)).toMatchObject({ tokens: null, ordersWithoutTokens: 4 });
  expect(r.md).toContain('**Lead** probably ran, with a command, **Gem**');
  expect(r.md).toContain('- On an account that is not known any more, model not recorded');
  expect(r.md).toContain('tokens not reported');
  expect(r.md).toContain('5 orders: 4 by the user, 1 by chats.');
  expect(r.md).not.toMatch(/\b0 tokens/);
});

it('writes through the engine only into the chosen folder, never over a file, and asks before it shows a separate account', async () => {
  const h = await startHarness();
  try {
    const { projectId } = await h.setup({ Alpha: 'Claude Work', Beta: 'Gemini' });
    h.scripts.set('Alpha', async (_p, ctx) => (await ctx.call('ask', { chat: 'Beta', message: 'How many?' })).text);
    await h.cmd({ type: 'send', chatId: h.chat('Alpha').id, text: 'Count' });
    await h.waitFor(() => h.turns.find((t) => t.chat === 'Alpha' && t.result) && h.chat('Alpha').state !== 'working', 'Alpha done');
    const ask = { type: 'write_record', of: { projectId }, from: null, to: null, texts: false, also: [] as string[], folder: folder as string | null } as const;
    const one = await h.cmd<RecordResult>(ask);
    const first = readFileSync(one.files[1]!, 'utf8');
    const orders = first.trim().split('\n').map((l) => JSON.parse(l) as Fact).filter((f) => f.fact === 'order');
    expect(orders.map((o) => (o.ranOn as unknown[])[0])).toEqual(['Alpha', 'Beta'].map((n) => ({ account: h.chat(n).accountId, model: h.chat(n).model })));
    const two = await h.cmd<RecordResult>(ask);
    expect(readFileSync(one.files[1]!, 'utf8')).toBe(first);
    expect(readdirSync(folder).sort()).toEqual([...one.files, ...two.files].map((f) => path.basename(f)).sort());

    const accountId = h.chat('Beta').accountId;
    const choices = { settings: false, tools: false, sessions: false, separate: true, handover: false };
    const [plan] = await h.cmd<SharingPlan[]>({ type: 'plan_sharing', targets: [{ accountId, choices }] });
    await h.cmd({ type: 'apply_sharing', plans: [{ target: { accountId, choices }, fingerprint: plan!.fingerprint }] });
    expect(await h.cmd<RecordResult>({ ...ask, folder: null })).toEqual({ files: [], orders: 0, apart: [{ id: accountId, name: 'Gemini', what: 'account' }] });
    expect((await h.cmd<RecordResult>(ask)).orders).toBe(1);
    await expect(h.cmd({ ...ask, folder: 'here' })).rejects.toThrow('There is no such folder');
    expect(readdirSync(folder)).toHaveLength(6);
  } finally {
    await h.close();
  }
});

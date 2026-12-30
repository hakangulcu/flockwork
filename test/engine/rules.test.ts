import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Chat, Effort, RuleSet, Trail, TranscriptItem, WindowCommandBody } from '../../src/shared/protocol.js';
import { createClaudeAdapter } from '../../src/engine/adapters/claude.js';
import { claudeConfigRoot, encodeClaudeFolder, findTranscript } from '../../src/engine/adapters/claude-common.js';
import { readClaudeTranscript } from '../../src/engine/adapters/claude-history.js';
import { createGeminiAdapter } from '../../src/engine/adapters/gemini.js';
import { geminiBrainDir } from '../../src/engine/adapters/gemini-common.js';
import { logOf, readGeminiTranscript } from '../../src/engine/adapters/gemini-log.js';
import { createLocalAdapter } from '../../src/engine/adapters/local.js';
import { SessionLoadError } from '../../src/engine/adapters/types.js';
import { FAKE_AGY, FAKE_CLAUDE, scenario, tempDir } from '../../src/engine/adapters/__fixtures__/harness.js';
import { Engine } from '../../src/engine/engine.js';
import { emptyRuleSet } from '../../src/engine/rules.js';
import { startServer } from '../../src/engine/server.js';
import { Store } from '../../src/engine/store.js';
import { gate, makeRepo, startHarness, WITH_OLLAMA, type Harness, type Script, type ToolReply } from './harness.js';

let h: Harness;
afterEach(async () => {
  const prev = h;
  h = undefined!;
  await prev?.close();
});

// Runs one turn of `chat` that makes the given tool calls, and returns their replies.
async function calls(chat: string, list: [string, Record<string, unknown>?][]): Promise<ToolReply[]> {
  const replies: ToolReply[] = [];
  h.scripts.set(chat, async (_p, ctx) => {
    for (const [tool, args] of list) replies.push(await ctx.call(tool, args));
    return 'done';
  });
  const before = h.turns.length;
  await h.cmd({ type: 'send', chatId: h.chat(chat).id, text: 'go' });
  await h.waitFor(() => h.turns.slice(before).find((t) => t.chat === chat && t.result), `${chat} turn`);
  return replies;
}

const rules = (r: Partial<RuleSet> & Pick<RuleSet, 'scope'>): RuleSet => ({ ...emptyRuleSet(r.scope), ...r });
const listed = (reply: ToolReply): string[] => (JSON.parse(reply.text) as { chats: { name: string }[] }).chats.map((c) => c.name);

describe('rules for the app chats', () => {
  it('a Gemini ban in the task holds for listing, asking and opening', async () => {
    h = await startHarness();
    const { taskId } = await h.setup({ Master: 'Claude Work', Gem: 'Gemini' }, { task: true });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'task', taskId: taskId! }, allowedProviders: ['claude'] }) });

    const [list, ask, open] = await calls('Master', [
      ['list_chats'],
      ['ask', { chat: 'Gem', message: 'hi' }],
      ['open_chat', { name: 'Gem2', account: 'Gemini', purpose: 'logs', reason: 'fresh eyes' }],
    ]);
    expect(listed(list!)).toEqual(['Master']);
    expect(ask!.isError).toBe(true);
    expect(ask!.text).toContain('hidden');
    expect(open!.isError).toBe(true);
    expect(open!.text).toContain('branch rules allow only claude');
    expect(h.gemini.started.map((s) => s.name)).toEqual(['Gem']);
  });

  it('a lower level wins a clash, and allowed accounts hold', async () => {
    h = await startHarness();
    const { projectId, taskId } = await h.setup({ Master: 'Claude Personal' }, { task: true });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, allowedProviders: ['gemini'] }) });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'project', projectId }, allowedAccounts: [h.account('Claude Personal').id] }) });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'task', taskId: taskId! }, allowedProviders: ['claude'] }) });

    const [personal, work] = await calls('Master', [
      ['open_chat', { name: 'Logs', account: 'Claude Personal', purpose: 'logs', reason: 'new job' }],
      ['open_chat', { name: 'Mcp', account: 'Claude Work', purpose: 'company MCP', reason: 'new job' }],
    ]);
    expect(personal!.isError).toBe(false);
    expect(work!.text).toContain('the project rules do not allow the account "Claude Work"');
  });

  it("defaults fill a new chat's account, model and effort", async () => {
    h = await startHarness();
    const { projectId } = await h.setup({ Master: 'Claude Work' });
    const personal = h.account('Claude Personal').id;
    await h.cmd({
      type: 'set_rules',
      rules: rules({ scope: { level: 'project', projectId }, defaults: { accountId: personal, model: 'haiku', effort: 'high' } }),
    });
    const [opened] = await calls('Master', [['open_chat', { name: 'Logs', purpose: 'logs', reason: 'new job' }]]);
    expect(opened!.isError).toBe(false);
    expect(h.chat('Logs')).toMatchObject({ accountId: personal, model: 'haiku', effort: 'high' });

    // A default model the account does not list is not used, and an effort the model does not offer is the nearest below it.
    await h.cmd({
      type: 'set_rules',
      rules: rules({ scope: { level: 'project', projectId }, defaults: { accountId: null, model: 'haiku', effort: 'max' } }),
    });
    await calls('Master', [['open_chat', { name: 'Gem', account: 'Gemini', purpose: 'review', reason: 'fresh eyes' }]]);
    expect(h.chat('Gem')).toMatchObject({ model: 'gemini-neon', effort: 'high' });
  });

  it("with no default account, a new chat opens on the caller's own account when the rules allow it", async () => {
    h = await startHarness();
    const { projectId } = await h.setup({ Master: 'Claude Work' });
    const [opened] = await calls('Master', [['open_chat', { name: 'Logs', purpose: 'logs', reason: 'new job' }]]);
    expect(opened!.isError).toBe(false);
    expect(opened!.text).toContain('Claude Work');
    expect(h.chat('Logs').accountId).toBe(h.account('Claude Work').id);

    // Its own account not allowed where the chat would open: an account must be named, as before.
    const task = await h.cmd<{ id: string }>({ type: 'create_task', projectId, name: 'other' });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'task', taskId: task.id }, allowedAccounts: [h.account('Claude Personal').id] }) });
    const [refused] = await calls('Master', [['open_chat', { name: 'Logs2', purpose: 'logs', reason: 'new job', taskId: task.id }]]);
    expect(refused!.isError).toBe(true);
    expect(refused!.text).toContain('Claude Personal');
  });

  it('a chat idle longer than the age limit is not listed or asked', async () => {
    let now = Date.parse('2026-12-17T10:00:00Z');
    h = await startHarness({ now: () => now });
    const { projectId } = await h.setup({ Old: 'Claude Personal', Fresh: 'Claude Work' });
    await calls('Old', []);
    now += 120 * 60_000;
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'project', projectId }, maxChatAgeMinutes: 60 }) });

    const [list, ask] = await calls('Fresh', [['list_chats'], ['ask', { chat: 'Old', message: 'still there?' }]]);
    expect(listed(list!)).toEqual(['Fresh']);
    expect(ask!.text).toContain('idle 120 minutes');
  });

  it('rule text of every level reaches the instructions of Claude and Gemini chats', async () => {
    h = await startHarness();
    const { projectId, taskId } = await h.setup({ Master: 'Claude Work' }, { task: true });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, text: 'App rule: be brief.' }) });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'project', projectId }, text: 'Project rule: no prod data.' }) });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'task', taskId: taskId! }, text: 'Task rule: logs only.' }) });

    const replies = await calls('Master', [
      ['open_chat', { name: 'Logs', account: 'Claude Personal', purpose: 'reads logs', reason: 'new job' }],
      ['open_chat', { name: 'Gem', account: 'Gemini', purpose: 'reviews', reason: 'fresh eyes' }],
    ]);
    expect(replies.every((r) => !r.isError)).toBe(true);
    for (const adapter of [h.claude, h.gemini]) {
      const opened = adapter.started.find((s) => s.name !== 'Master')!;
      expect(opened.options.instructions).toContain('App rule: be brief.\nProject rule: no prod data.\nTask rule: logs only.');
      expect(opened.options.instructions).toContain('[From chat ...]');
    }
  });

  it('a second coder chat in a task is refused', async () => {
    h = await startHarness();
    const { taskId } = await h.setup({ Master: 'Claude Work' }, { task: true });
    const [first, second] = await calls('Master', [
      ['open_chat', { name: 'Coder', account: 'Claude Personal', purpose: 'writes the fix', reason: 'needs a coder', coder: true }],
      ['open_chat', { name: 'Coder2', account: 'Claude Work', purpose: 'writes more', reason: 'faster', coder: true }],
    ]);
    expect(first!.isError).toBe(false);
    expect(second!.isError).toBe(true);
    expect(second!.text).toContain('"Coder" already answers for the code');
    const task = h.engine.snapshot().tasks.find((t) => t.id === taskId)!;
    expect(task.coderChatId).toBe(h.chat('Coder').id);
    expect(h.claude.started.find((s) => s.name === 'Coder')!.options.instructions).toContain('Any subagent you start works in this same worktree and on this same branch: it makes no new worktree');
    expect(h.chat('Coder2')).toBeUndefined();
  });
});

describe('rules that reach every chat', () => {
  const prompts = (chat: string) => h.turns.filter((t) => t.chat === chat).map((t) => t.prompt);
  // One turn of the chat, and the prompt its CLI got.
  const say = async (chat: string, text: string): Promise<string> => {
    const before = h.turns.length;
    await h.cmd({ type: 'send', chatId: h.chat(chat).id, text });
    const turn = await h.waitFor(() => h.turns.slice(before).find((t) => t.chat === chat && t.result !== null), `${chat} turn`);
    return turn.prompt;
  };
  const save = (r: Parameters<typeof rules>[0]) => h.cmd({ type: 'set_rules', rules: rules(r) });
  const app = { level: 'app' } as const;

  it('changed rules go once in front of the next turn of an open chat, as they are then, and never as a turn of their own', async () => {
    h = await startHarness();
    await h.setup({ Old: 'Claude Work' });
    expect(await say('Old', 'one')).toBe('one');
    await save({ scope: app, text: 'Speak French.' });
    await save({ scope: app, text: 'Speak Dutch.' });
    expect(await say('Old', '/compact')).toBe('/compact');
    const told = await say('Old', 'two');
    expect(told).toMatch(/^\[Note from the app\] [^]*Speak Dutch\.\n\n\[End of the notes from the app[^\n]*\]\n\ntwo$/);
    expect(told).not.toContain('French');
    expect(await say('Old', 'three')).toBe('three');
    await save({ scope: app, text: 'Speak Greek.' });
    await save({ scope: app, text: 'Speak Dutch.' });
    expect(await say('Old', 'four')).toBe('four'); // changed back
    await save({ scope: app });
    expect(await say('Old', 'five')).toMatch(/^\[Note from the app\] The user has set no rules [^]*no longer holds[^]*\n\nfive$/);
    expect(prompts('Old')).toHaveLength(6);

    // A new chat has them in its instructions; what changes before its first turn it still hears.
    await save({ scope: app, text: 'Speak Welsh.' });
    const open = (name: string) => calls('Old', [['open_chat', { name, account: 'Gemini', purpose: 'x' }]]);
    await open('New');
    expect(h.gemini.started.at(-1)!.options.instructions).toContain('Speak Welsh.');
    expect(await say('New', 'hi')).toBe('hi');
    await open('Late');
    await h.waitFor(() => h.proc('Late'), 'Late runs');
    await save({ scope: app, text: 'Speak Irish.' });
    expect(await say('Late', 'hi')).toMatch(/Speak Irish\.\n\n\[End of the notes from the app[^\n]*\]\n\nhi$/);
  });

  it('rules count as told once a turn took them, also after a restart; a chat that was never told any hears them once', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({ Old: 'Claude Work' });
    await say('Old', 'one');
    await save({ scope: app, text: 'Speak Dutch.' });
    h.claude.silent = true;
    h.scripts.set('Old', (_p, ctx) => (ctx.emit({ type: 'item', item: { type: 'error', text: 'overloaded' } }), ''));
    expect(await say('Old', 'two')).toContain('Speak Dutch.');
    h.claude.silent = false;
    h.scripts.delete('Old');
    expect((await say('Old', 'three')).match(/Speak Dutch\./g)).toHaveLength(1);

    const { dataDir } = h;
    await h.close(true);
    h = await startHarness({ dataDir });
    expect(await say('Old', 'four')).toBe('four');
    h.claude.existing = [{ accountId: h.account('Claude Work').id, sessionId: 'outside', cwd: h.repo, title: 'Outside', model: 'sonnet', lastUsedAt: '2026-12-17T00:00:00Z', openElsewhere: false }];
    await h.cmd({ type: 'continue_chat', accountId: h.account('Claude Work').id, sessionId: 'outside', projectId, taskId: null });
    expect(await say('Outside', 'hi')).toMatch(/Speak Dutch\.\n\n\[End of the notes from the app[^\n]*\]\n\nhi$/);
    expect(await say('Outside', 'more')).toBe('more');
  });

  it('a chat whose context was compacted hears again what only a note told it', async () => {
    h = await startHarness();
    await h.setup({ Old: 'Claude Work' });
    await say('Old', 'one');
    await save({ scope: app, text: 'Speak Dutch.' });
    await say('Old', 'two');
    h.proc('Old').emit({ type: 'compacted' });
    expect(await say('Old', 'three')).toContain('Speak Dutch.');
    expect(await say('Old', 'four')).toBe('four');
  });

  // Its instructions or its context may still say that it may push: one note too many is fine, none is not.
  const breaks: Script = (_p, ctx) => (ctx.emit({ type: 'item', item: { type: 'error', text: 'overloaded' } }), '');
  const broken = async () => {
    h.claude.silent = true;
    h.scripts.set('Coder', breaks);
    await say('Coder', 'breaks off');
    h.claude.silent = false;
    h.scripts.delete('Coder');
  };
  const coder = () => h.chat('Coder').id;
  const push = (mayPublish: boolean) => save({ scope: app, mayPublish });
  const restart = async () => {
    await h.cmd({ type: 'stop_chat', chatId: coder() });
    await h.cmd({ type: 'restart_chat', chatId: coder() });
    await h.waitFor(() => !['starting', 'stopped'].includes(h.chat('Coder').state), 'started again');
  };
  it.each<[string, () => Promise<unknown>]>([
    ['its CLI started again with the switch on', async () => (await push(true), restart())],
    ['its first turn after such a start broke off', async () => (await push(true), await restart(), broken())],
    ['the turn that was told of it broke off', async () => (await push(true), broken())],
    ['its context was compacted after it was told', async () => (await push(true), await say('Coder', 'on'), h.proc('Coder').emit({ type: 'compacted' }))],
    [
      'it is back in the session where it was told',
      async () => {
        const session = (sessionId: string) => h.proc('Coder').emit({ type: 'session', sessionId });
        const first = h.chat('Coder').sessionId!;
        await push(true);
        await say('Coder', 'on');
        session('cleared');
        await push(false);
        await say('Coder', 'off');
        session(first);
      },
    ],
  ])('a coder hears that the switch is off when %s', async (_name, way) => {
    h = await startHarness();
    await h.setup({ Lead: 'Claude Work' }, { task: true });
    await calls('Lead', [['open_chat', { name: 'Coder', account: 'Claude Work', purpose: 'x', coder: true }]]);
    await say('Coder', 'one');
    await way();
    await push(false);
    expect(await say('Coder', 'go on')).toMatch(/^\[Note from the app\] The user has set no rules [^]*Never do it on your own[^]*\n\ngo on$/);
    expect(await say('Coder', 'more')).toBe('more');
  });

  it('the switch to push tells the coder so over its card, new or open, and the other chats that it needs no permission of theirs', async () => {
    h = await startHarness();
    const { projectId, taskId } = await h.setup({ Lead: 'Claude Work' }, { task: true });
    const open = (name: string, coder: boolean) => calls('Lead', [['open_chat', { name, account: 'Claude Work', purpose: 'x', coder, asksUserFirst: 'never push, no pull request' }]]);
    await open('Coder', true);
    await say('Coder', 'one');
    const intro = (name: string) => h.claude.started.findLast((s) => s.name === name)!.options.instructions;
    const own = 'so it is the user\'s own word';
    const ban = 'tell the user that the branch is ready';
    expect(intro('Coder')).toContain(ban);
    expect(intro('Coder')).not.toContain(own);

    await save({ scope: { level: 'project', projectId }, mayPublish: true });
    const note = await say('Coder', 'two');
    expect(note).toContain(own);
    expect(note).toMatch(/push task\/fix-import [^]*pull request into main, without asking again[^]*also where your card/);
    expect(await say('Lead', 'go')).toMatch(/^\[Note from the app\] [^]*it needs no permission passed on/);
    await h.cmd({ type: 'stop_chat', chatId: h.chat('Coder').id });
    await say('Coder', 'again'); // a new CLI, with new instructions
    expect(intro('Coder')).toContain(own);
    expect(intro('Coder')).not.toContain(ban);

    // The task's No wins over the project's Yes; a window that does not send the switch sets nothing.
    const { mayPublish: _, ...older } = rules({ scope: { level: 'task', taskId: taskId! } });
    await h.cmd({ type: 'set_rules', rules: older as RuleSet });
    expect(await say('Coder', 'three')).toBe('three');
    await save({ scope: { level: 'task', taskId: taskId! }, mayPublish: false });
    expect(await say('Coder', 'four')).toMatch(/^\[Note from the app\] [^]*tell the user that the branch is ready/);
  });

  it('the default effort is the most a chat can give a chat it opens', async () => {
    h = await startHarness();
    await h.setup({ Lead: 'Claude Work' });
    const open = async (name: string, effort?: string) => (await calls('Lead', [['open_chat', { name, account: 'Claude Work', purpose: 'x', effort }]]))[0]!.text;
    const no = 'the user\'s rules allow no more';
    expect(await open('Free', 'high')).not.toContain(no);
    expect(h.chat('Free').effort).toBe('high');
    await save({ scope: app, defaults: { accountId: null, model: null, effort: 'medium' } });
    expect(await open('High', 'max')).toContain(`effort medium: ${no}`);
    expect(await open('Low', 'low')).not.toContain(no);
    expect(['High', 'Low'].map((n) => h.chat(n).effort)).toEqual(['medium', 'low']);
  });

  it('a lower default effort lowers the open chats that chats opened, not where the user set it; a higher one changes none', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({ Lead: 'Claude Work' });
    const open = (name: string) => calls('Lead', [['open_chat', { name, account: 'Claude Work', purpose: 'x', effort: 'high' }]]);
    for (const name of ['Open', 'Stopped', 'Menu', 'Screen', 'Broken']) await open(name);
    await h.cmd({ type: 'open_chat', projectId, taskId: null, parentId: h.chat('Lead').id, name: 'Mine', accountId: h.account('Claude Work').id, model: 'sonnet', effort: 'high', permissionMode: 'auto', firstMessage: null });
    await h.waitFor(() => ['Screen', 'Broken', 'Menu'].every((n) => h.chat(n).state === 'idle'), 'started');
    await h.cmd({ type: 'stop_chat', chatId: h.chat('Stopped').id });
    await h.cmd({ type: 'set_effort', chatId: h.chat('Menu').id, effort: 'high' });
    h.proc('Screen').emit({ type: 'settings', effort: 'high' });
    const works = h.proc('Broken').setEffort;
    let refused = 0;
    h.proc('Broken').setEffort = () => (refused++, Promise.reject(new Error('gone')));
    await calls('Lead', [['open_chat', { name: 'None', account: 'Claude Work', purpose: 'x' }]]);
    const before = h.turns.length;

    // Two saves at nearly the same time lower a chat once.
    const low = { scope: { level: 'project', projectId }, defaults: { accountId: null, model: null, effort: 'low' } } as const;
    await Promise.all([save(low), save(low)]);
    const efforts = () => Object.fromEntries(['Open', 'Stopped', 'Menu', 'Screen', 'Broken', 'Mine', 'None'].map((n) => [n, h.chat(n).effort]));
    const want = { Open: 'low', Stopped: 'low', Menu: 'high', Screen: 'high', Broken: 'high', Mine: 'high', None: null };
    await h.waitFor(() => JSON.stringify(efforts()) === JSON.stringify(want), 'efforts lowered');
    const items = await h.cmd<{ item: { type: string; text?: string } }[]>({ type: 'get_transcript', chatId: h.chat('Open').id, afterSeq: 0 });
    expect(items.map((e) => e.item.text)).toEqual([expect.stringMatching(/Effort low instead of high: your rules allow no more/)]);
    // The rules of another place change nothing here, also not for a chat that stands above its own.
    await h.waitFor(() => refused === 2, 'both saves tried');
    h.proc('Broken').setEffort = works;
    const task = await h.cmd<{ id: string }>({ type: 'create_task', projectId, name: 'Elsewhere' });
    await save({ scope: { level: 'task', taskId: task.id }, text: 'Other rules.' });
    await new Promise((r) => setTimeout(r, 50));
    await save({ scope: { level: 'project', projectId }, defaults: { accountId: null, model: null, effort: 'medium' } });
    expect(efforts()).toEqual(want);
    expect(h.turns).toHaveLength(before);
  });

  it('a chat whose effort changes while its CLI starts gets it once the CLI is up', async () => {
    h = await startHarness();
    await h.setup({ Lead: 'Claude Work' });
    const { promise, open } = gate();
    h.claude.startGate = promise;
    await calls('Lead', [['open_chat', { name: 'Starts', account: 'Claude Work', purpose: 'x', effort: 'high' }]]);
    await h.waitFor(() => h.claude.started.some((s) => s.name === 'Starts'), 'its CLI starts');
    await save({ scope: app, defaults: { accountId: null, model: null, effort: 'low' } });
    await h.waitFor(() => h.chat('Starts').effort === 'low', 'lowered');
    open();
    await say('Starts', 'go');
    expect(h.proc('Starts').efforts).toEqual(['low']);
  });
});

describe('the chat that already knows', () => {
  const nudge = (chat: string, title = 'Find the port', prompt = '') => h.claude.started.find((s) => s.name === chat)!.options.nudge!(title, prompt);
  const told = async (chat: string, text: string) => {
    const before = h.turns.length;
    await h.cmd({ type: 'send', chatId: h.chat(chat).id, text });
    await h.waitFor(() => h.turns.slice(before).find((t) => t.chat === chat && t.result) && h.chat(chat).state === 'finished_unread', `${chat} turn`);
  };

  it('a subagent is refused only for chats that can be asked now, once in a turn, and again when one knows more', async () => {
    h = await startHarness();
    await h.setup({ Lead: 'Claude Work' });
    expect(nudge('Lead')).toBeNull(); // alone
    await h.close();

    h = await startHarness();
    await h.setup({ Lead: 'Claude Work', Opener: 'Claude Work', Waiter: 'Claude Work', Stopped: 'Claude Work', Full: 'Claude Personal', Elsewhere: 'Claude Work', Notes: 'Claude Work' });
    for (const name of ['Opener', 'Waiter', 'Stopped', 'Full', 'Elsewhere']) h.chat(name).card.knows = 'the relay';
    h.chat('Lead').parentId = h.chat('Opener').id;
    h.chat('Elsewhere').openElsewhere = true;
    await h.cmd({ type: 'stop_chat', chatId: h.chat('Stopped').id });
    h.proc('Full').emit({ type: 'account_limit', resetsAt: new Date(Date.now() + 3_600_000).toISOString() });
    const nudges: (string | null)[] = [];
    h.scripts.set('Waiter', async (_p, ctx) => (await ctx.call('ask', { chat: 'Lead', message: 'Which port does the relay use?' })).text);
    h.scripts.set('Lead', () => {
      nudges.push(nudge('Lead'), nudge('Lead'));
      return 'ok';
    });
    await told('Waiter', 'Find out the port');
    expect(nudges.splice(0)).toEqual([null, null]); // nobody it may ask: Notes knows nothing

    h.chat('Waiter').card.knows = '';
    h.chat('Waiter').openElsewhere = true;
    await told('Notes', 'The relay listens on port 7.');
    await told('Lead', 'go on');
    expect(nudges.splice(0)).toEqual([expect.stringMatching(/^\[From the app\] Not started yet\. "Notes" seems to know this already, ask it first:\n- "Notes": lately asked: "The relay listens on port 7\."\nIt has the context/), null]);
    await told('Lead', 'go on');
    expect(nudges.splice(0)).toEqual([null, null]); // nothing new

    await h.engine.toolAsk(h.chat('Lead').id, { chat: 'Notes', message: 'Is the port still the same one?', reason: 'it knows' });
    await told('Lead', 'go on');
    expect(nudges.splice(0)).toEqual([null, null]); // its own ask is no news
    await told('Notes', 'It moved to port 8 today.');
    h.chat('Notes').card.knows = `The relay ${'x'.repeat(30_000)}`;
    await told('Lead', 'go on');
    expect(nudges.splice(0)).toEqual([expect.stringMatching(/^- "Notes": The relay x{89}…\. lately asked: "It moved to port 8 today\."/m), null]);
    h.chat('Notes').card.knows = 'The relay and more';
    h.proc('Notes').emit({ type: 'item', item: { type: 'permission_request', requestId: 'p1', tool: 'Bash', input: {} } });
    await told('Lead', 'go on');
    expect(nudges.splice(0)).toEqual([null, null]); // it waits for the user
  });

  // As a chat writes one: long, and most of its words stand in the jobs of other chats too.
  const LONG = `You are running in a shared project folder. Run each command that you need, read the files that it names and report the output of every command,
    with the exact text of the output. The user wants a short report: which command you were running, what the output was and where you found it. Do not change
    files. Search the project for notes, messages and logs about the heron lamp. If a command fails, report the error and the output, and go on with the next
    command. When you are done, write the report in plain sentences, with the answer in the first line, and list every file that you read for it.`;
  const names = (text: string | null) => [...text!.matchAll(/^- "([^"]+)"/gm)].map((m) => m[1]);

  it('a subagent is refused with the chats that its job is about, by its rare words and its title first', async () => {
    h = await startHarness();
    const noise = ['Run the command and report the output', 'Report which command was running', 'Read the output of every command', 'Write the report about the project files', 'List the error messages in the output'];
    await h.setup({ Lead: 'Claude Work', Desk: 'Claude Work', Press: 'Claude Work', ...Object.fromEntries(noise.map((_, n) => [`Noise ${n}`, 'Claude Work'])) });
    await told('Desk', 'The heron lamp blinks 41 times');
    await told('Desk', 'Write a short poem about spring');
    await told('Press', 'Report on the weather of the week');
    for (const [n, text] of noise.entries()) await told(`Noise ${n}`, text);

    // Its turn is over, but an agent of its works on: it can take an ask.
    h.proc('Desk').emit({ type: 'item', item: { type: 'subagent', callId: 'c1', status: 'started', description: 'look', agentId: 'a1', kind: 'Explore' } });
    expect(h.chat('Desk')).toMatchObject({ state: 'working', quietSince: null });
    expect(nudge('Lead', 'Count the heron blinks', LONG)).toBe(
      '[From the app] Not started yet. "Desk" seems to know this already, ask it first:\n- "Desk": lately asked: "The heron lamp blinks 41 times"\n' +
        'It has the context, and can use subagents of its own. If it does not know, or you want fresh eyes, make the same call again: it goes through now.',
    );
    await told('Lead', 'go on');
    // Nobody knows it, also not "Press": a port is no report.
    expect(nudge('Lead', 'Bir port')).toBeNull();
    await told('Press', 'Müşteri faturalarını İndir');
    expect(names(nudge('Lead', 'müşteri listesi'))).toEqual(['Press']);
  });

  it('a cold chat is named with what it has to read again', async () => {
    let now = Date.now();
    h = await startHarness({ now: () => now });
    await h.setup({ Lead: 'Claude Work', Desk: 'Claude Work' });
    h.claude.turnUsage = { contextTokens: 121_400, contextWindow: 200_000 };
    await told('Desk', 'The heron lamp blinks 41 times');
    now += 61 * 60_000;
    expect(nudge('Lead', 'Count the heron blinks')).toMatch(/blinks 41 times"\. It is cold: it reads about 121k tokens again\n.*your job is small and the chat is cold, make the same call again/);
    const [list] = await calls('Lead', [['list_chats']]);
    expect(JSON.parse(list!.text)).toMatchObject({
      chats: [{ name: 'Lead' }, { name: 'Desk', cache: 'cold', contextTokens: 121_400 }],
      limitsLeft: [{ account: 'Claude Work', models: { sonnet: 'low, medium, high', haiku: 'low, medium, high' } }, {}, {}],
    });
  });

  it('among few chats, words that every job has do not make one fit', async () => {
    h = await startHarness();
    await h.setup({ Lead: 'Claude Work', Cook: 'Claude Work', Poet: 'Claude Work' });
    await told('Cook', 'Read the files about soup and report the output of the command');
    await told('Poet', 'Write a short poem about spring');
    expect(nudge('Lead', 'Find the heron lamp and report', LONG)).toBeNull();
    // Nor does one word of a long order, which is not what the job is about.
    expect(nudge('Lead', 'Find the heron lamp', `${LONG} Do it before spring.`)).toBeNull();
  });

  it('a chat of another project is named for its card, not for what it was lately asked', async () => {
    h = await startHarness();
    await h.setup({ Lead: 'Claude Work' });
    const { id: projectId } = await h.cmd<{ id: string }>({ type: 'create_project', name: 'Other', repoPath: makeRepo(tempDir()).repo, baseBranch: 'main' });
    await h.cmd({ type: 'open_chat', projectId, taskId: null, parentId: null, name: 'Guide', accountId: h.account('Claude Work').id, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null });
    await told('Guide', 'Count the lines of add.js and chunk.js');
    expect(nudge('Lead', 'Count the lines of bakery.md')).toBeNull();
    h.chat('Guide').card.knows = 'The heron lamp';
    expect(nudge('Lead', 'Count the lines of bakery.md')).toBeNull();
    expect(nudge('Lead', 'Count the heron blinks')).toContain('ask it first:\n- "Guide": The heron lamp. lately asked: "Count the lines of add.js and chunk.js"\n');
  });

  it('a chat that fits is not named while it is a coder, has three messages waiting or is nearly full, and nobody else is in its place', async () => {
    h = await startHarness();
    await h.setup({ Lead: 'Claude Work', Desk: 'Claude Work', Poet: 'Claude Work' });
    await told('Desk', 'The heron lamp blinks 41 times');
    await told('Poet', 'Write a short poem about spring');
    const desk = h.chat('Desk');
    const job = () => nudge('Lead', 'Count the heron blinks');
    desk.isCoder = true;
    expect(job()).toBeNull();
    desk.isCoder = false;
    Object.assign(desk, { contextTokens: 150_000, contextWindow: 200_000 });
    expect(job()).toBeNull();
    desk.contextTokens = 140_000;
    // Its turn has not read the last three yet.
    const { promise, open } = gate();
    h.scripts.set('Desk', async () => (await promise, 'ok'));
    for (const text of ['one', 'two', 'three', 'four']) await h.cmd({ type: 'send', chatId: desk.id, text });
    expect(job()).toBeNull();
    open();
    await h.waitFor(() => desk.state === 'finished_unread' && !h.engine['store'].queuedTo(desk.id).length, 'its turn to end');
    const turns = h.turns.length;
    expect(names(job())).toEqual(['Desk']);
    expect(job()).toBeNull(); // the same call again goes through
    expect(h.turns).toHaveLength(turns); // a hint starts nothing
  });

  it('a short name in capitals counts in a job, other short words do not', async () => {
    h = await startHarness();
    await h.setup({ Lead: 'Claude Work', Card: 'Claude Work', Job: 'Claude Work', Other: 'Claude Work' });
    h.chat('Card').card.knows = 'our mcp and its tools';
    await told('Job', 'Look at the mcp logs');
    await told('Other', 'Do not run the tests for now');
    expect(names(nudge('Lead', 'Find which MCP server has the programme data')).sort()).toEqual(['Card', 'Job']);
    await told('Lead', 'go on');
    expect(nudge('Lead', 'See the map for a run', 'Do NOT stop, and wait FOR THE end of the RUN.')).toBeNull();
  });

  it('list_chats says what a chat with an empty card was lately asked to do', async () => {
    h = await startHarness();
    await h.setup({ Lead: 'Claude Work', Mcp: 'Claude Personal' });
    for (const text of ['The oldest job of them all', 'Read the MCP docs\nand more', 'ok', '/compact', `Long ${'x'.repeat(200)}`]) await told('Mcp', text);
    await calls('Lead', [['ask', { chat: 'Mcp', message: 'Which tools does it have? Say all.', summary: 'The tools of the MCP' }]]);
    const [list] = await calls('Lead', [['list_chats']]);
    const { chats } = JSON.parse(list!.text) as { chats: { name: string; card: { knows: string }; lastAsked?: string[] }[] };
    expect(chats.find((c) => c.name === 'Lead')!.lastAsked).toBeUndefined();
    expect(chats.find((c) => c.name === 'Mcp')).toMatchObject({ card: { knows: '' }, lastAsked: ['The tools of the MCP', expect.stringMatching(/^Long x{94}…$/), 'Read the MCP docs'] });
  });
});

describe('rules for what the user opens', () => {
  it('open_chat, send, continue_chat and an import from the window keep the rules too, also when they change while the import reads', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({ Gem: 'Gemini' });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, allowedProviders: ['claude'] }) });
    const why = 'Refused: the app rules allow only claude providers, not gemini.';
    const open = { type: 'open_chat', projectId, taskId: null, parentId: null, name: 'Gem2', accountId: h.account('Gemini').id, model: 'gemini-neon', effort: null, permissionMode: 'auto', firstMessage: null } as const;
    await expect(h.cmd(open)).rejects.toThrow(why);
    await expect(h.cmd({ type: 'send', chatId: h.chat('Gem').id, text: 'hi' })).rejects.toThrow(why);
    h.gemini.existing = [{ accountId: h.account('Gemini').id, sessionId: 'outside-1', cwd: h.repo, title: 'old chat', model: null, lastUsedAt: '2026-12-17T00:00:00Z', openElsewhere: false, inAppChat: null }];
    await expect(h.cmd({ type: 'continue_chat', projectId, taskId: null, accountId: h.account('Gemini').id, sessionId: 'outside-1' })).rejects.toThrow(why);
    const bring = () => h.cmd({ type: 'import_chats', projectId, taskId: null, items: [{ accountId: h.account('Gemini').id, sessionId: 'outside-1' }] });
    const refused = { imported: [], failed: [{ sessionId: 'outside-1', error: why }] };
    expect(await bring()).toMatchObject(refused);
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' } }) });
    const reading = gate();
    let reads = false;
    h.gemini.onReadTranscript = async () => ((reads = true), await reading.promise, null);
    const late = bring();
    await h.waitFor(() => reads, 'the import reads');
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, allowedProviders: ['claude'] }) });
    reading.open();
    expect(await late).toMatchObject(refused);
    expect(h.gemini.started.map((s) => s.name)).toEqual(['Gem']);
    expect(h.engine.snapshot().chats.map((c) => c.name)).toEqual(['Gem']);
  });

  it("a chat's own rules hold when another chat writes to it", async () => {
    h = await startHarness();
    const { projectId } = await h.setup({ Master: 'Claude Work' });
    const t = await h.cmd<{ id: string }>({ type: 'create_task', projectId, name: 'gem-only-not' });
    await h.cmd({ type: 'open_chat', projectId, taskId: t.id, parentId: null, name: 'Gem', accountId: h.account('Gemini').id, model: 'gemini-neon', effort: null, permissionMode: 'auto', firstMessage: null });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'task', taskId: t.id }, allowedProviders: ['claude'] }) });
    // Master's own (project) rules allow Gemini; Gem's task rules do not.
    const [ask, tell] = await calls('Master', [
      ['ask', { chat: 'Gem', message: 'hi' }],
      ['tell', { chat: 'Gem', message: 'fyi' }],
    ]);
    for (const reply of [ask!, tell!]) {
      expect(reply.isError).toBe(true);
      expect(reply.text).toBe('Refused: "Gem" may not run under its own rules: the branch rules allow only claude providers, not gemini.');
    }
    expect(h.turns.filter((x) => x.chat === 'Gem')).toEqual([]);
  });

  it('a typed answer to an open question is never refused by the rules', async () => {
    h = await startHarness();
    await h.setup({ Gem: 'Gemini' });
    const hold = gate();
    h.scripts.set('Gem', async (_p, ctx) => {
      ctx.emit({ type: 'item', item: { type: 'question', requestId: 'q1', questions: [{ question: 'Which file?', header: 'File', options: [], multiSelect: false }] } });
      await hold.promise;
      return 'done';
    });
    await h.cmd({ type: 'send', chatId: h.chat('Gem').id, text: 'go' });
    await h.waitFor(() => h.chat('Gem').state === 'asked_you', 'Gem asks');
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, allowedProviders: ['claude'] }) });
    await h.cmd({ type: 'send', chatId: h.chat('Gem').id, text: 'README.md' });
    expect(h.proc('Gem').answers).toEqual([{ requestId: 'q1', answers: { 'Which file?': 'README.md' } }]);
    hold.open();
  });
});

describe('existing chats', () => {
  it('a session an app chat already holds is marked, and cannot be continued again', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({ Gem: 'Gemini' });
    await h.cmd({ type: 'send', chatId: h.chat('Gem').id, text: 'hi' });
    const session = await h.waitFor(() => h.chat('Gem').sessionId, 'session');
    const base = { accountId: h.account('Gemini').id, cwd: h.repo, model: null, lastUsedAt: '2026-12-17T00:00:00Z', openElsewhere: false, inAppChat: null };
    h.gemini.existing = [
      { ...base, sessionId: session, title: 'Repository language' },
      { ...base, sessionId: 'outside-2', title: 'Other' },
    ];
    const listed = await h.cmd<{ sessionId: string; inAppChat: string | null }[]>({ type: 'list_existing_chats', accountId: h.account('Gemini').id });
    expect(listed.map((e) => [e.sessionId, e.inAppChat])).toEqual([
      [session, 'Gem'],
      ['outside-2', null],
    ]);
    await expect(h.cmd({ type: 'continue_chat', projectId, taskId: null, accountId: h.account('Gemini').id, sessionId: session })).rejects.toThrow(
      'That chat is already in the app: "Gem".',
    );
    expect(h.engine.snapshot().chats.map((c) => c.name)).toEqual(['Gem']);
  });

  it('a removed chat comes back as the same chat, with its transcript, where the user puts it', async () => {
    h = await startHarness();
    const { projectId, taskId } = await h.setup({ Boss: 'Gemini' }, { task: true });
    const accountId = h.account('Gemini').id;
    const { id } = await h.cmd<{ id: string }>({
      type: 'open_chat', projectId, taskId, parentId: h.chat('Boss').id, name: 'Back', accountId,
      model: 'gemini-neon', effort: null, permissionMode: 'manual', firstMessage: 'hi', coder: true,
    });
    const sessionId = await h.waitFor(() => h.chat('Back').state === 'idle' || h.chat('Back').unread ? h.chat('Back').sessionId : null, 'first turn');
    h.gemini.existing = [{ accountId, sessionId, cwd: h.repo, title: 'hi', model: null, lastUsedAt: '2026-12-17T00:00:00Z', openElsewhere: false }];
    await h.cmd({ type: 'remove_chat', chatId: id });
    expect(await h.cmd({ type: 'list_existing_chats', accountId })).toMatchObject([{ sessionId, inAppChat: null }]);

    const back = await h.cmd<{ id: string }>({ type: 'continue_chat', projectId, taskId: null, accountId, sessionId });
    expect(back).toMatchObject({ id, name: 'Back', taskId: null, parentId: null, isCoder: false, permissionMode: 'manual', state: 'idle', removedAt: null });
    expect(h.engine.snapshot().removedChats).toEqual([]);
    expect(await h.cmd({ type: 'get_transcript', chatId: id, afterSeq: 0 })).toMatchObject([{ item: { type: 'user_text', text: 'hi' } }, { item: { type: 'turn_end' } }]);
    await h.cmd({ type: 'send', chatId: id, text: 'go on' });
    await h.waitFor(() => h.gemini.started.at(-1)?.options.resumeSessionId === sessionId, 'resumed');
  });

  it('two quick continues of one session make one chat', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    h.gemini.existing = [{ accountId: h.account('Gemini').id, sessionId: 'outside-3', cwd: h.repo, title: 'Twice', model: 'gemini-neon', lastUsedAt: '2026-12-17T00:00:00Z', openElsewhere: false, inAppChat: null }];
    const go = () => h.cmd({ type: 'continue_chat', projectId, taskId: null, accountId: h.account('Gemini').id, sessionId: 'outside-3' });
    const [a, b] = await Promise.allSettled([go(), go()]);
    expect([a.status, b.status].sort()).toEqual(['fulfilled', 'rejected']);
    expect(((a.status === 'rejected' ? a : b) as PromiseRejectedResult).reason.message).toBe('That chat is already in the app: "Twice".');
    expect(h.engine.snapshot().chats.map((c) => c.name)).toEqual(['Twice']);
  });

  it('a chat open in a terminal is read only here, settings too, until it closes there; names stay unique', async () => {
    h = await startHarness({ openElsewhereCheckMs: 20 });
    const { projectId } = await h.setup({});
    const base = { accountId: h.account('Claude Work').id, cwd: h.repo, model: 'sonnet', lastUsedAt: '2026-12-17T00:00:00Z', inAppChat: null };
    h.claude.existing = [
      { ...base, sessionId: 'held', title: 'Same', openElsewhere: true },
      { ...base, sessionId: 'free', title: 'Same', openElsewhere: false },
    ];
    const go = (sessionId: string) => h.cmd<{ id: string; name: string }>({ type: 'continue_chat', projectId, taskId: null, accountId: h.account('Claude Work').id, sessionId });
    const held = await go('held');
    expect((await go('free')).name).toBe('Same (2)');
    await expect(h.cmd({ type: 'set_model', chatId: held.id, model: 'haiku' })).rejects.toThrow('"Same" is open elsewhere: read only until it is closed there.');
    await expect(h.cmd({ type: 'set_effort', chatId: held.id, effort: 'low' })).rejects.toThrow('open elsewhere');
    await expect(h.cmd({ type: 'restart_chat', chatId: held.id })).rejects.toThrow('"Same" is open elsewhere');
    expect(h.claude.started).toEqual([]);

    // Closed in the terminal: the app sees it by itself and tells the window, without anyone writing to it first.
    h.claude.existing[0] = { ...h.claude.existing[0]!, openElsewhere: false };
    await h.waitFor(() => h.events.some((e) => e.type === 'chat' && e.chat.id === held.id && !e.chat.openElsewhere), 'writable again');
    await h.cmd({ type: 'set_model', chatId: held.id, model: 'haiku' });
    expect(h.engine.snapshot().chats.find((c) => c.id === held.id)!.model).toBe('haiku');
  });

  it('a continued chat whose model is unknown says which model it uses now', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    h.gemini.existing = [{ accountId: h.account('Gemini').id, sessionId: 'outside-4', cwd: h.repo, title: 'No model', model: null, lastUsedAt: '2026-12-17T00:00:00Z', openElsewhere: false, inAppChat: null }];
    const chat = await h.cmd<{ id: string; model: string }>({ type: 'continue_chat', projectId, taskId: null, accountId: h.account('Gemini').id, sessionId: 'outside-4' });
    expect(h.engine.snapshot().chats.find((c) => c.id === chat.id)!.card.knows).toMatch(/^An earlier chat: \S/); // all that other chats can know of it
    expect(chat.model).toBe('gemini-neon');
    const items = (await h.cmd<{ item: { type: string; text?: string } }[]>({ type: 'get_transcript', chatId: chat.id, afterSeq: 0 })).map((e) => e.item);
    expect(items).toEqual([{ type: 'note', text: 'The CLI does not say which model this chat used, so it continues on gemini-neon.' }]);
  });

  it('lists all accounts with project/branch/removedChat and imports several chats without one failure stopping the rest', async () => {
    h = await startHarness();
    const { projectId, taskId } = await h.setup({ Active: 'Claude Work' }, { task: true });
    const work = h.account('Claude Work').id;
    const gem = h.account('Gemini').id;
    const task = h.engine.snapshot().tasks.find((t) => t.id === taskId)!;

    await h.cmd({ type: 'send', chatId: h.chat('Active').id, text: 'hi' });
    const activeSid = await h.waitFor(() => h.chat('Active').sessionId, 'active session');

    h.claude.existing = [
      { accountId: work, sessionId: activeSid, cwd: h.repo, title: 'Active', model: 'sonnet', lastUsedAt: '2026-12-17T00:00:00Z', openElsewhere: false },
      { accountId: work, sessionId: 'ext-c', cwd: task.worktreePath!, title: 'Worktree work', model: 'sonnet', lastUsedAt: '2026-12-18T00:00:00Z', openElsewhere: false },
      { accountId: work, sessionId: 'ext-gone', cwd: '/nonexistent/folder-for-import-test', title: 'Missing dir', model: 'sonnet', lastUsedAt: '2026-12-16T00:00:00Z', openElsewhere: false },
    ];
    h.gemini.existing = [
      { accountId: gem, sessionId: 'ext-g', cwd: h.repo, title: 'Gemini outside', model: null, lastUsedAt: '2026-12-19T00:00:00Z', openElsewhere: false },
    ];
    h.claude.transcripts.set('ext-c', {
      entries: [
        { at: '2026-12-18T00:00:00Z', item: { type: 'user_text', text: 'Refactor login flow', from: 'user' } },
        { at: '2026-12-18T00:00:05Z', item: { type: 'assistant_text', text: 'Done refactoring.' } },
      ],
      truncated: false,
      userPrompts: ['Refactor login flow'],
    });

    const all = await h.cmd<{ sessionId: string; projectId: string | null; branch: string | null; matchingTaskId: string | null; inAppChat: string | null }[]>({
      type: 'list_existing_chats',
    });
    expect(all.map((e) => [e.sessionId, e.projectId, e.matchingTaskId, e.inAppChat])).toEqual([
      ['ext-g', projectId, null, null],
      ['ext-c', projectId, taskId, null],
      [activeSid, projectId, null, 'Active'],
      ['ext-gone', null, null, null],
    ]);
    expect(all.find((e) => e.sessionId === 'ext-c')!.branch).toBe(task.branch);

    const res = await h.cmd<{ imported: { id: string; name: string; isCoder: boolean; cwd: string; card: { knows: string } }[]; failed: { sessionId: string; error: string }[] }>({
      type: 'import_chats',
      projectId,
      taskId,
      items: [
        { accountId: work, sessionId: 'ext-c', coder: true },
        { accountId: work, sessionId: 'ext-gone' },
        { accountId: work, sessionId: activeSid },
        { accountId: gem, sessionId: 'ext-g' },
      ],
    });
    // ext-gone imports into the task's worktree even though its old folder is gone; activeSid still fails alone.
    expect(res.imported.map((c) => [c.name, c.isCoder, c.cwd])).toEqual([
      ['Worktree work', true, task.worktreePath],
      ['Missing dir', false, task.worktreePath],
      ['Gemini outside', false, task.worktreePath],
    ]);
    expect(res.imported[0]!.card.knows).toContain('Refactor login flow');
    expect(res.failed.map((f) => f.sessionId)).toEqual([activeSid]);
    const goneNotes = (await h.cmd<{ item: { type: string; text?: string } }[]>({ type: 'get_transcript', chatId: res.imported[1]!.id, afterSeq: 0 }))
      .filter((e) => e.item.type === 'note')
      .map((e) => e.item.text);
    expect(goneNotes.some((n) => n?.includes('old folder no longer exists'))).toBe(true);
    // Without a task (Shared), a chat whose folder is gone is still refused.
    h.claude.existing.push({ accountId: work, sessionId: 'ext-gone-shared', cwd: '/nonexistent/folder-for-import-test', title: 'Missing shared', model: 'sonnet', lastUsedAt: '2026-12-15T00:00:00Z', openElsewhere: false });
    const sharedGone = await h.cmd<{ imported: unknown[]; failed: { sessionId: string; error: string }[] }>({
      type: 'import_chats',
      projectId,
      taskId: null,
      items: [{ accountId: work, sessionId: 'ext-gone-shared' }],
    });
    expect(sharedGone.imported).toEqual([]);
    expect(sharedGone.failed[0]).toMatchObject({ sessionId: 'ext-gone-shared', error: expect.stringContaining('Folder no longer exists') });

    expect(h.engine.snapshot().tasks.find((t) => t.id === taskId)!.coderChatId).toBe(res.imported[0]!.id);
    const items = (await h.cmd<{ item: { type: string; text?: string } }[]>({ type: 'get_transcript', chatId: res.imported[0]!.id, afterSeq: 0 })).map((e) => e.item);
    expect(items).toEqual([
      { type: 'user_text', text: 'Refactor login flow', from: 'user' },
      { type: 'assistant_text', text: 'Done refactoring.' },
    ]);
  });

  it('bringing back a removed chat marks removedChat and appends only transcript items newer than what was stored', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({ Old: 'Claude Work' });
    const work = h.account('Claude Work').id;
    await h.cmd({ type: 'send', chatId: h.chat('Old').id, text: 'inside turn' });
    const sid = await h.waitFor(() => (h.chat('Old').state === 'idle' || h.chat('Old').unread ? h.chat('Old').sessionId : null), 'turn');
    const id = h.chat('Old').id;
    await h.cmd({ type: 'remove_chat', chatId: id });

    h.claude.existing = [{ accountId: work, sessionId: sid, cwd: h.repo, title: 'Old', model: 'sonnet', lastUsedAt: '2099-01-01T00:00:00Z', openElsewhere: false }];
    h.claude.transcripts.set(sid, {
      entries: [
        { at: '2020-01-01T00:00:00Z', item: { type: 'user_text', text: 'old duplicate', from: 'user' } },
        { at: '2099-01-01T00:00:00Z', item: { type: 'user_text', text: 'added outside', from: 'user' } },
      ],
      truncated: false,
      userPrompts: ['added outside'],
    });

    expect(await h.cmd({ type: 'list_existing_chats' })).toMatchObject([{ sessionId: sid, removedChat: 'Old', inAppChat: null }]);
    const res = await h.cmd<{ imported: { id: string }[]; failed: unknown[] }>({
      type: 'import_chats',
      projectId,
      taskId: null,
      items: [{ accountId: work, sessionId: sid }],
    });
    expect(res.failed).toEqual([]);
    expect(res.imported[0]!.id).toBe(id);
    const texts = (await h.cmd<{ item: { type: string; text?: string } }[]>({ type: 'get_transcript', chatId: id, afterSeq: 0 }))
      .filter((e) => e.item.type === 'user_text')
      .map((e) => e.item.text);
    expect(texts).toEqual(['inside turn', 'added outside']);
  });

  it('imports Claude into a task worktree via fork (recovering model from transcript), Gemini via brief, and handles openElsewhere, duplicates and undo', async () => {
    h = await startHarness();
    const { projectId, taskId } = await h.setup({}, { task: true });
    const work = h.account('Claude Work').id;
    const gem = h.account('Gemini').id;
    const task = h.engine.snapshot().tasks.find((t) => t.id === taskId)!;

    // Write a real Claude .jsonl in repo folder so prepareFork can stage it into task.worktreePath.
    const srcDir = path.join(claudeConfigRoot({ configDir: null }, h.dataDir), 'projects', encodeClaudeFolder(h.repo));
    fs.mkdirSync(srcDir, { recursive: true });
    const srcFile = path.join(srcDir, 'ext-c1.jsonl');
    fs.writeFileSync(srcFile, JSON.stringify({ type: 'user', cwd: h.repo, message: { role: 'user', content: 'outside work' } }) + '\n');

    h.claude.existing = [
      { accountId: work, sessionId: 'ext-c1', cwd: h.repo, title: 'Outside Claude', model: null, lastUsedAt: '2026-12-18T00:00:00Z', openElsewhere: true },
    ];
    h.claude.transcripts.set('ext-c1', {
      entries: [{ at: '2026-12-18T00:00:00Z', item: { type: 'user_text', text: 'outside work', from: 'user' } }],
      truncated: false,
      userPrompts: ['outside work'],
      model: 'haiku', // recovered from 2 MB tail when list had null
    });
    h.gemini.existing = [
      { accountId: gem, sessionId: 'ext-g1', cwd: h.repo, title: 'Outside Gemini', model: null, lastUsedAt: '2026-12-19T00:00:00Z', openElsewhere: false },
    ];
    h.gemini.transcripts.set('ext-g1', {
      entries: [{ at: '2026-12-19T00:00:00Z', item: { type: 'user_text', text: 'gemini notes', from: 'user' } }],
      truncated: false,
      userPrompts: ['gemini notes'],
      model: null,
    });

    // 1. Import Claude into task (relocates into worktreePath via prepareFork), then undo BEFORE turn 1.
    const first = await h.cmd<{ imported: { id: string; cwd: string; model: string; openElsewhere: boolean; sessionId: string | null }[]; failed: unknown[] }>({
      type: 'import_chats',
      projectId,
      taskId,
      items: [{ accountId: work, sessionId: 'ext-c1', coder: true }],
    });
    expect(first.failed).toEqual([]);
    const copy1 = first.imported[0]!;
    expect(copy1).toMatchObject({ cwd: task.worktreePath, model: 'haiku', openElsewhere: false, sessionId: null });
    const stagedPath = path.join(claudeConfigRoot({ configDir: null }, h.dataDir), 'projects', encodeClaudeFolder(fs.realpathSync(task.worktreePath!)), 'ext-c1.jsonl');
    expect(fs.existsSync(stagedPath)).toBe(true);
    // Counts as in the app before its first turn, and importing again is refused.
    expect((await h.cmd<{ sessionId: string; inAppChat: string | null }[]>({ type: 'list_existing_chats' })).find((e) => e.sessionId === 'ext-c1')!.inAppChat).toBe('Outside Claude');
    const dup = await h.cmd<{ imported: unknown[]; failed: { sessionId: string; error: string }[] }>({
      type: 'import_chats',
      projectId,
      taskId,
      items: [{ accountId: work, sessionId: 'ext-c1' }],
    });
    expect(dup.failed[0]!.error).toContain('already in the app');

    // Undo before turn 1 cleans up stagedPath, leaves source untouched, and lets the outside session be imported again.
    await h.cmd({ type: 'remove_chat', chatId: copy1.id });
    expect(fs.existsSync(stagedPath)).toBe(false);
    expect(fs.existsSync(srcFile)).toBe(true);
    expect((await h.cmd<{ sessionId: string; inAppChat: string | null; removedChat: string | null }[]>({ type: 'list_existing_chats' })).find((e) => e.sessionId === 'ext-c1')).toMatchObject({ inAppChat: null, removedChat: null });

    // 2. Re-import Claude (as coder) and Gemini into task, and run first turn on both.
    const second = await h.cmd<{ imported: { id: string; cwd: string; isCoder: boolean }[]; failed: unknown[] }>({
      type: 'import_chats',
      projectId,
      taskId,
      items: [
        { accountId: work, sessionId: 'ext-c1', coder: true },
        { accountId: gem, sessionId: 'ext-g1' },
      ],
    });
    expect(second.failed).toEqual([]);
    const [cChat, gChat] = second.imported;
    expect(cChat!.cwd).toBe(task.worktreePath);
    expect(cChat!.isCoder).toBe(true);
    expect(gChat!.cwd).toBe(task.worktreePath);

    await h.cmd({ type: 'send', chatId: cChat!.id, text: 'continue' });
    const forkedSid = await h.waitFor(() => h.engine.snapshot().chats.find((c) => c.id === cChat!.id)?.sessionId, 'forked session');
    expect(forkedSid).not.toBe('ext-c1');
    expect(h.claude.started.at(-1)!.options).toMatchObject({ cwd: task.worktreePath, resumeSessionId: 'ext-c1', forkSession: true, movedHere: false, readOnly: false });
    expect(fs.existsSync(stagedPath)).toBe(false);
    expect(fs.existsSync(srcFile)).toBe(true);
    // Still counts original ext-c1 as in the app after turn 1.
    expect((await h.cmd<{ sessionId: string; inAppChat: string | null }[]>({ type: 'list_existing_chats' })).find((e) => e.sessionId === 'ext-c1')!.inAppChat).toBe('Outside Claude');

    // Gemini starts fresh in task.worktreePath with the brief prepended to its first prompt.
    await h.cmd({ type: 'send', chatId: gChat!.id, text: 'go on' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Outside Gemini'), 'gemini first turn');
    expect(h.gemini.started.at(-1)!.options).toMatchObject({ cwd: task.worktreePath, resumeSessionId: null });
    expect(h.turns.find((t) => t.chat === 'Outside Gemini')!.prompt).toContain('gemini notes');
  });

  it('splits imported Gemini model+effort, falls back on unoffered models, and keeps moving an imported copy to another account and back as a fork in the worktree', async () => {
    h = await startHarness({
      accounts: [
        { name: 'Claude Work', provider: 'claude', configDir: null, look: { color: 'blue', icon: 'briefcase' } },
        { name: 'Claude Personal', provider: 'claude', configDir: '~/.claude-personal', look: { color: 'orange', icon: 'person' } },
        { name: 'Gemini', provider: 'gemini', configDir: null, look: { color: 'green', icon: 'star' } },
      ],
    });
    const { projectId, taskId } = await h.setup({}, { task: true });
    const work = h.account('Claude Work').id;
    const personal = h.account('Claude Personal').id;
    const gem = h.account('Gemini').id;
    const task = h.engine.snapshot().tasks.find((t) => t.id === taskId)!;

    // 1. Gemini log records "<base>-<level>" -> splits into base model + effort; unoffered model falls back with note.
    h.gemini.existing = [
      { accountId: gem, sessionId: 'g-level', cwd: h.repo, title: 'Gem level', model: null, lastUsedAt: '2026-12-19T00:00:00Z', openElsewhere: false },
      { accountId: gem, sessionId: 'g-bad', cwd: h.repo, title: 'Gem bad', model: null, lastUsedAt: '2026-12-18T00:00:00Z', openElsewhere: false },
    ];
    h.gemini.transcripts.set('g-level', { entries: [], truncated: false, userPrompts: [], model: 'gemini-neon-high' });
    h.gemini.transcripts.set('g-bad', { entries: [], truncated: false, userPrompts: [], model: 'gemini-other-9-high' });
    const gRes = await h.cmd<{ imported: { id: string; model: string; effort: string | null }[]; failed: unknown[] }>({
      type: 'import_chats',
      projectId,
      taskId: null,
      items: [
        { accountId: gem, sessionId: 'g-level' },
        { accountId: gem, sessionId: 'g-bad' },
      ],
    });
    expect(gRes.failed).toEqual([]);
    expect(gRes.imported[0]).toMatchObject({ model: 'gemini-neon', effort: 'high' });
    expect(gRes.imported[1]).toMatchObject({ model: 'gemini-neon', effort: null });
    const badNotes = (await h.cmd<{ item: { type: string; text?: string } }[]>({ type: 'get_transcript', chatId: gRes.imported[1]!.id, afterSeq: 0 })).map((e) => e.item);
    expect(badNotes).toEqual([{ type: 'note', text: 'Gemini does not offer model gemini-other-9-high, so it continues on gemini-neon.' }]);

    // 2. Imported Claude chat in a task moved Work -> Personal -> Work before turn 1 must stage into worktree folder
    //    and fork again (never setting sessionId to the outside session itself).
    const srcDir = path.join(claudeConfigRoot({ configDir: null }, h.dataDir), 'projects', encodeClaudeFolder(h.repo));
    fs.mkdirSync(srcDir, { recursive: true });
    const srcFile = path.join(srcDir, 'ext-move.jsonl');
    fs.writeFileSync(srcFile, JSON.stringify({ type: 'user', cwd: h.repo, message: { role: 'user', content: 'move me' } }) + '\n');
    h.claude.existing = [
      { accountId: work, sessionId: 'ext-move', cwd: h.repo, title: 'Move copy', model: 'sonnet', lastUsedAt: '2026-12-19T00:00:00Z', openElsewhere: false },
    ];
    const imp = await h.cmd<{ imported: { id: string }[]; failed: unknown[] }>({
      type: 'import_chats',
      projectId,
      taskId,
      items: [{ accountId: work, sessionId: 'ext-move' }],
    });
    const chatId = imp.imported[0]!.id;
    const wtFolder = encodeClaudeFolder(fs.realpathSync(task.worktreePath!));
    const personalStaged = path.join(claudeConfigRoot({ configDir: '~/.claude-personal' }, h.dataDir), 'projects', wtFolder, 'ext-move.jsonl');
    const workStaged = path.join(claudeConfigRoot({ configDir: null }, h.dataDir), 'projects', wtFolder, 'ext-move.jsonl');

    const movedToPersonal = await h.cmd<Chat>({ type: 'move_chat_account', chatId, accountId: personal });
    expect(movedToPersonal.sessionId).toBeNull();
    expect(fs.existsSync(personalStaged)).toBe(true);
    expect(fs.existsSync(workStaged)).toBe(false);

    const movedBack = await h.cmd<Chat>({ type: 'move_chat_account', chatId, accountId: work });
    expect(movedBack.sessionId).toBeNull(); // never resumes ext-move directly
    expect(fs.existsSync(personalStaged)).toBe(false);
    expect(fs.existsSync(workStaged)).toBe(true);
    expect(fs.existsSync(srcFile)).toBe(true);

    // 3. Failure while writing transcript/handoff rolls back both the chat and the staged copy.
    const srcFile2 = path.join(srcDir, 'ext-fail.jsonl');
    fs.writeFileSync(srcFile2, JSON.stringify({ type: 'user', cwd: h.repo, message: { role: 'user', content: 'boom' } }) + '\n');
    h.claude.existing.push({ accountId: work, sessionId: 'ext-fail', cwd: h.repo, title: 'Boom', model: 'sonnet', lastUsedAt: '2026-12-19T00:00:00Z', openElsewhere: false });
    const spy = vi.spyOn(Store.prototype, 'putHandoff').mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    const failedImp = await h.cmd<{ imported: unknown[]; failed: { sessionId: string; error: string }[] }>({
      type: 'import_chats',
      projectId,
      taskId,
      items: [{ accountId: work, sessionId: 'ext-fail', coder: true }],
    });
    spy.mockRestore();
    expect(failedImp.imported).toEqual([]);
    expect(failedImp.failed[0]).toMatchObject({ sessionId: 'ext-fail', error: 'disk full' });
    expect(h.engine.snapshot().chats.some((c) => c.name === 'Boom')).toBe(false);
    expect(h.engine.snapshot().tasks.find((t) => t.id === taskId)!.coderChatId).toBeNull();
    expect(fs.existsSync(path.join(claudeConfigRoot({ configDir: null }, h.dataDir), 'projects', wtFolder, 'ext-fail.jsonl'))).toBe(false);
  });

  it('imported Claude chat subtracts its outside cost-state total on its first turn, and follows growth of the resumed file', async () => {
    h = await startHarness({
      accounts: [
        { name: 'Claude Work', provider: 'claude', configDir: null, look: { color: 'blue', icon: 'briefcase' } },
        { name: 'Claude Personal', provider: 'claude', configDir: '~/.claude-personal', look: { color: 'orange', icon: 'person' } },
      ],
    });
    const { projectId, taskId } = await h.setup({}, { task: true });
    const work = h.account('Claude Work').id;
    const personal = h.account('Claude Personal').id;
    const srcDir = path.join(claudeConfigRoot({ configDir: null }, h.dataDir), 'projects', encodeClaudeFolder(h.repo));
    fs.mkdirSync(srcDir, { recursive: true });

    const copiedFile = path.join(srcDir, 'ext-cost-copy.jsonl');
    fs.writeFileSync(
      copiedFile,
      [
        JSON.stringify({ type: 'user', cwd: h.repo, message: { role: 'user', content: 'work' } }),
        JSON.stringify({ type: 'cost-state', sessionId: 'ext-cost-copy', totalCostUSD: 1.2002920000000001 }),
      ].join('\n') + '\n',
    );
    const linkedFile = path.join(srcDir, 'ext-cost-link.jsonl');
    fs.writeFileSync(
      linkedFile,
      [
        JSON.stringify({ type: 'user', cwd: h.repo, message: { role: 'user', content: 'link' } }),
        JSON.stringify({ type: 'cost-state', sessionId: 'ext-cost-link', totalCostUSD: 1.2002920000000001 }),
      ].join('\n') + '\n',
    );
    h.claude.existing = [
      { accountId: work, sessionId: 'ext-cost-copy', cwd: h.repo, title: 'Copied cost', model: 'sonnet', lastUsedAt: '2026-12-19T00:00:00Z', openElsewhere: false },
      { accountId: work, sessionId: 'ext-cost-link', cwd: h.repo, title: 'Linked cost', model: 'sonnet', lastUsedAt: '2026-12-18T00:00:00Z', openElsewhere: false },
    ];
    h.claude.transcripts.set('ext-cost-copy', { entries: [], truncated: false, userPrompts: [], model: 'sonnet', costUsd: 1.2002920000000001 });
    h.claude.transcripts.set('ext-cost-link', { entries: [], truncated: false, userPrompts: [], model: 'sonnet', costUsd: 1.2002920000000001 });

    // Simulate Claude's cumulative total_cost_usd reporting (1.2251788 -> delta = newTotal - sessionCostUsd).
    const origStart = h.claude.start.bind(h.claude);
    h.claude.start = async (opts) => {
      const base = opts.sessionCostUsd ?? 0;
      const reported = opts.resumeSessionId === 'ext-cost-link' ? 1.9 : 1.2251788;
      h.claude.turnUsage = { costUsd: reported >= base ? reported - base : reported, sessionCostUsd: reported };
      return origStart(opts);
    };

    const copiedRes = await h.cmd<{ imported: { id: string }[] }>({
      type: 'import_chats', projectId, taskId, items: [{ accountId: work, sessionId: 'ext-cost-copy' }],
    });
    const linkedRes = await h.cmd<{ imported: { id: string }[] }>({
      type: 'import_chats', projectId, taskId: null, items: [{ accountId: work, sessionId: 'ext-cost-link' }],
    });

    // Outside chats keep running after import: copied chat's staged file stays frozen at 1.200292,
    // while linked chat's resumed file grows to 1.85.
    fs.appendFileSync(copiedFile, JSON.stringify({ type: 'cost-state', sessionId: 'ext-cost-copy', totalCostUSD: 2.5 }) + '\n');
    fs.appendFileSync(linkedFile, JSON.stringify({ type: 'cost-state', sessionId: 'ext-cost-link', totalCostUSD: 1.85 }) + '\n');

    await h.cmd({ type: 'send', chatId: copiedRes.imported[0]!.id, text: 'go' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Copied cost'), 'copied turn');
    expect(h.claude.started.at(-1)!.options.sessionCostUsd).toBeCloseTo(1.200292, 6);
    const copiedEnd = (await h.cmd<{ item: { type: string; costUsd?: number | null } }[]>({ type: 'get_transcript', chatId: copiedRes.imported[0]!.id, afterSeq: 0 }))
      .find((e) => e.item.type === 'turn_end')!.item;
    expect(copiedEnd.costUsd).toBeCloseTo(1.2251788 - 1.200292, 6);

    await h.cmd({ type: 'send', chatId: linkedRes.imported[0]!.id, text: 'go' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Linked cost'), 'linked turn');
    expect(h.claude.started.at(-1)!.options.sessionCostUsd).toBeCloseTo(1.85, 6);
    const linkedEnd = (await h.cmd<{ item: { type: string; costUsd?: number | null } }[]>({ type: 'get_transcript', chatId: linkedRes.imported[0]!.id, afterSeq: 0 }))
      .find((e) => e.item.type === 'turn_end')!.item;
    expect(linkedEnd.costUsd).toBeCloseTo(0.05, 6);

    // Moving a staged copy to another account re-stages from the updated source (now 2.50).
    const restageFile = path.join(srcDir, 'ext-restage.jsonl');
    fs.writeFileSync(restageFile, JSON.stringify({ type: 'cost-state', sessionId: 'ext-restage', totalCostUSD: 1.0 }) + '\n');
    h.claude.existing.push({ accountId: work, sessionId: 'ext-restage', cwd: h.repo, title: 'Restage', model: 'sonnet', lastUsedAt: '2026-12-19T00:00:00Z', openElsewhere: false });
    h.claude.transcripts.set('ext-restage', { entries: [], truncated: false, userPrompts: [], model: 'sonnet', costUsd: 1.0 });
    const restaged = await h.cmd<{ imported: { id: string }[] }>({ type: 'import_chats', projectId, taskId, items: [{ accountId: work, sessionId: 'ext-restage' }] });
    fs.appendFileSync(restageFile, JSON.stringify({ type: 'cost-state', sessionId: 'ext-restage', totalCostUSD: 2.5 }) + '\n');
    await h.cmd({ type: 'move_chat_account', chatId: restaged.imported[0]!.id, accountId: personal });
    await h.cmd({ type: 'send', chatId: restaged.imported[0]!.id, text: 'go' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Restage'), 'restaged turn');
    expect(h.claude.started.at(-1)!.options.sessionCostUsd).toBeCloseTo(2.5, 6);
  });

  it('imported Claude file without a cost-state line leaves sessionCostUsd unset', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    const work = h.account('Claude Work').id;
    const srcDir = path.join(claudeConfigRoot({ configDir: null }, h.dataDir), 'projects', encodeClaudeFolder(h.repo));
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'ext-nocost.jsonl'), JSON.stringify({ type: 'user', cwd: h.repo, message: { role: 'user', content: 'hi' } }) + '\n');
    h.claude.existing = [{ accountId: work, sessionId: 'ext-nocost', cwd: h.repo, title: 'No cost', model: 'sonnet', lastUsedAt: '2026-12-19T00:00:00Z', openElsewhere: false }];
    h.claude.transcripts.set('ext-nocost', { entries: [], truncated: false, userPrompts: [], model: 'sonnet', costUsd: null });
    const res = await h.cmd<{ imported: { id: string }[] }>({ type: 'import_chats', projectId, taskId: null, items: [{ accountId: work, sessionId: 'ext-nocost' }] });
    await h.cmd({ type: 'send', chatId: res.imported[0]!.id, text: 'go' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'No cost'), 'no-cost turn');
    expect(h.claude.started.at(-1)!.options.sessionCostUsd).toBeUndefined();
  });

  it('follows a live Claude outside chat (half lines, steps, quiet rules, compact, file replacement) without unread, notifications or doubles', async () => {
    let clock = Date.parse('2026-12-20T12:00:00Z');
    h = await startHarness({ followPollMs: 25, openElsewhereCheckMs: 5_000, quietMs: 5_000, now: () => clock });
    const { projectId } = await h.setup({});
    const work = h.account('Claude Work').id;
    const sid = 'live-claude-1';
    const srcDir = path.join(claudeConfigRoot({ configDir: null }, h.dataDir), 'projects', encodeClaudeFolder(h.repo));
    fs.mkdirSync(srcDir, { recursive: true });
    const file = path.join(srcDir, `${sid}.jsonl`);

    const line = (obj: Record<string, unknown>) => JSON.stringify(obj) + '\n';
    // Include >2.2 MB of filler, which hides nothing, and live following reads only from the byte offset.
    const filler = line({ type: 'progress', pad: 'p'.repeat(1_000) }).repeat(2_300);
    const firstTurn =
      filler +
      line({ type: 'user', uuid: 'u1', cwd: h.repo, timestamp: '2026-12-20T11:59:00Z', message: { role: 'user', content: 'start work' } }) +
      line({ type: 'assistant', uuid: 'a1', timestamp: '2026-12-20T11:59:05Z', message: { model: 'sonnet', stop_reason: 'end_turn', usage: { input_tokens: 90, output_tokens: 10 }, content: [{ type: 'text', text: 'Ready to help.' }] } }) +
      line({ type: 'system', uuid: 's1', subtype: 'turn_duration', timestamp: '2026-12-20T11:59:05Z', durationMs: 5000 });
    // Leave a half-written user line at EOF during import: must not be lost or duplicated.
    const halfLine = JSON.stringify({ type: 'user', uuid: 'u2', cwd: h.repo, timestamp: '2026-12-20T12:00:01Z', message: { role: 'user', content: '<pasted_content id="1a2b">\n<div> is not centred\n</pasted_content id="1a2b">\nfix it' } });
    const cut = Math.floor(halfLine.length / 2);
    fs.writeFileSync(file, firstTurn + halfLine.slice(0, cut));

    h.claude.onReadTranscript = (acc, id) => readClaudeTranscript(acc, h.dataDir, id);
    h.claude.onSessionFile = (acc, id, cwd) => findTranscript(claudeConfigRoot(acc, h.dataDir), id, cwd)?.file ?? null;
    h.claude.existing = [{ accountId: work, sessionId: sid, cwd: h.repo, title: 'Live Claude', model: 'sonnet', lastUsedAt: '2026-12-20T12:00:00Z', openElsewhere: true }];

    const imp = await h.cmd<{ imported: Chat[] }>({ type: 'import_chats', projectId, taskId: null, items: [{ accountId: work, sessionId: sid }] });
    const chatId = imp.imported[0]!.id;
    expect(h.engine.outside.watchedCount).toBe(1);
    const itemsOf = async () => (await h.cmd<{ item: { type: string; text?: string; name?: string; diffs?: { path: string }[] } }[]>({ type: 'get_transcript', chatId, afterSeq: 0 })).map((e) => e.item);
    expect((await itemsOf()).map((i) => i.type)).toEqual(['user_text', 'assistant_text']);
    expect(h.chat('Live Claude')).toMatchObject({ state: 'idle', unread: false, contextTokens: 100 });

    // Complete the half-written line -> appears once and sets card to working/Thinking.
    fs.appendFileSync(file, halfLine.slice(cut) + '\n');
    await h.waitFor(() => h.chat('Live Claude').state === 'working', 'working after half-line completes');
    expect(h.chat('Live Claude').step?.text).toBe('Thinking');
    expect(h.chat('Live Claude').unread).toBe(false);

    // Append tool_use (Edit) -> card step updates to Editing app.ts.
    fs.appendFileSync(
      file,
      line({
        type: 'assistant',
        uuid: 'a2',
        timestamp: '2026-12-20T12:00:02Z',
        message: {
          model: 'sonnet',
          stop_reason: 'tool_use',
          usage: { input_tokens: 120, cache_read_input_tokens: 30, output_tokens: 20 },
          content: [{ type: 'tool_use', id: 'c1', name: 'Edit', input: { file_path: 'src/app.ts', old_string: 'old', new_string: 'new' } }],
        },
      }),
    );
    await h.waitFor(() => h.chat('Live Claude').step?.text === 'Editing app.ts', 'step updates to Editing app.ts');
    expect(h.chat('Live Claude').contextTokens).toBe(170);

    // Advance virtual clock past quietMs with no file writes -> quietSince is set, NO Mac notifications.
    clock += 6_000;
    await h.waitFor(() => h.chat('Live Claude').quietSince !== null, 'quietSince set');
    expect(h.events.filter((e) => e.type === 'notify')).toEqual([]);

    // Append tool_result + final reply + turn_duration -> quiet clears, diff is attached, card returns idle, unread stays false.
    fs.appendFileSync(
      file,
      line({
        type: 'user',
        uuid: 'u3',
        timestamp: '2026-12-20T12:00:08Z',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'ok' }] },
      }) +
        // Read during the turn: the user's words, and an agent's report.
        line({ type: 'attachment', uuid: 'q1', timestamp: '2026-12-20T12:00:08Z', attachment: { type: 'queued_command', prompt: 'also use tabs', commandMode: 'prompt', origin: { kind: 'human' } } }) +
        line({ type: 'attachment', uuid: 'q2', timestamp: '2026-12-20T12:00:08Z', attachment: { type: 'queued_command', prompt: '<agent-message from="a1">done</agent-message>', commandMode: 'prompt', isMeta: true, origin: { kind: 'peer', from: 'a1', handback: true } } }) +
        line({
          type: 'assistant',
          uuid: 'a3',
          timestamp: '2026-12-20T12:00:09Z',
          message: { model: 'sonnet', stop_reason: 'end_turn', content: [{ type: 'text', text: 'All green.' }] },
        }) +
        line({ type: 'system', uuid: 's2', subtype: 'turn_duration', timestamp: '2026-12-20T12:00:09Z', durationMs: 8000 }) +
        line({ type: 'cost-state', sessionId: sid, totalCostUSD: 1.75 }),
    );
    await h.waitFor(() => h.chat('Live Claude').state === 'idle', 'idle after turn_duration');
    expect(h.chat('Live Claude')).toMatchObject({ step: null, quietSince: null, unread: false });
    expect(h.events.filter((e) => e.type === 'notify')).toEqual([]);
    const afterTurn2 = await itemsOf();
    expect(afterTurn2.map((i) => i.type)).toEqual(['user_text', 'assistant_text', 'user_text', 'tool_call', 'tool_result', 'user_text', 'assistant_text']);
    expect(afterTurn2.flatMap((i) => (i.type === 'user_text' ? [i.text] : []))).toEqual(['start work', '<div> is not centred\nfix it', 'also use tabs']);
    expect(afterTurn2[4]!.diffs?.[0]?.path).toBe('src/app.ts');

    // Compact + atomic file replacement (shrunk new inode keeping last line + 1 new line) must not duplicate anything.
    const tmp = `${file}.tmp`;
    fs.writeFileSync(
      tmp,
      line({ type: 'system', uuid: 's-cmp', subtype: 'compact_boundary', timestamp: '2026-12-20T12:00:10Z' }) +
        line({ type: 'user', uuid: 'u-sum', isCompactSummary: true, timestamp: '2026-12-20T12:00:10Z', message: { role: 'user', content: 'Summary...' } }) +
        line({ type: 'assistant', uuid: 'a3', timestamp: '2026-12-20T12:00:09Z', message: { model: 'sonnet', stop_reason: 'end_turn', content: [{ type: 'text', text: 'All green.' }] } }) +
        line({ type: 'user', uuid: 'u4', cwd: h.repo, timestamp: '2026-12-20T12:00:11Z', message: { role: 'user', content: 'after compact' } }),
    );
    fs.renameSync(tmp, file);
    await h.waitFor(
      () => h.events.some((e) => e.type === 'transcript' && e.event.chatId === chatId && e.event.item.type === 'user_text' && e.event.item.text === 'after compact'),
      'after compact appended',
    );
    expect((await itemsOf()).filter((i) => i.type === 'assistant_text' && i.text === 'All green.')).toHaveLength(1);
    expect((await itemsOf()).some((i) => i.text === 'Summary...')).toBe(false);
    await h.waitFor(() => h.chat('Live Claude').state === 'working', 'working after the replacement');

    // A compaction in the same file: the context bar follows at once, the summary is nobody's message.
    fs.appendFileSync(
      file,
      line({ type: 'system', uuid: 's-cmp2', subtype: 'compact_boundary', timestamp: '2026-12-20T12:00:12Z', compactMetadata: { trigger: 'manual', preTokens: 90_000, postTokens: 4_000 } }) +
        line({ type: 'user', uuid: 'u-sum2', isCompactSummary: true, timestamp: '2026-12-20T12:00:12Z', message: { role: 'user', content: 'Summary two' } }) +
        line({ type: 'assistant', uuid: 'a5', timestamp: '2026-12-20T12:00:13Z', message: { model: 'sonnet', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Tests run behind.' }] } }) +
        line({ type: 'system', uuid: 's3', subtype: 'turn_duration', timestamp: '2026-12-20T12:00:13Z', durationMs: 2000 }),
    );
    await h.waitFor(() => h.chat('Live Claude').state === 'idle', 'turn over after the compaction');
    expect(h.chat('Live Claude').contextTokens).toBe(4_000);
    expect((await itemsOf()).slice(-2).map((i) => i.text)).toEqual(['after compact', 'Tests run behind.']);

    // What the CLI says of itself changes without a line in the file.
    const says = (state: 'shell' | 'waiting' | 'busy' | 'idle') => {
      clock += 2_000;
      h.claude.status = { state, at: clock };
    };
    says('shell');
    await h.waitFor(() => h.chat('Live Claude').step?.text === 'A background command runs', 'background command');
    expect(h.chat('Live Claude').state).toBe('working');
    says('waiting');
    await h.waitFor(() => h.chat('Live Claude').step?.text === 'Waiting for your answer in its terminal window', 'waits for the user');
    says('idle');
    await h.waitFor(() => h.chat('Live Claude').state === 'idle', 'at rest');
  });

  it('says in a followed outside chat that a line could not be read, once, reads the ones after it, and never logs what stood in it', async () => {
    const logged: string[] = [];
    h = await startHarness({ followPollMs: 25, openElsewhereCheckMs: 5_000, log: (line) => logged.push(line) });
    const { projectId } = await h.setup({});
    const line = (obj: object) => JSON.stringify({ timestamp: new Date().toISOString(), created_at: new Date().toISOString(), ...obj }) + '\n';
    const file = path.join(h.dataDir, 'claude.jsonl');
    const log = path.join(h.dataDir, 'brain/agy-1/.system_generated/logs/transcript_full.jsonl');
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.writeFileSync(file, line({ type: 'user', message: { role: 'user', content: 'start' } }));
    fs.writeFileSync(log, line({ type: 'USER_INPUT', content: 'start' }));
    h.claude.onSessionFile = () => file;
    h.gemini.onSessionFile = () => log;
    const existing = (name: string) => ({ accountId: h.account(name).id, sessionId: name === 'Gemini' ? 'agy-1' : 'claude-1', cwd: h.repo, title: `${name} outside`, model: null, lastUsedAt: '2026-12-20T12:00:00Z', openElsewhere: true });
    h.claude.existing = [existing('Claude Work')];
    h.gemini.existing = [existing('Gemini')];
    await h.cmd({ type: 'import_chats', projectId, taskId: null, items: [...h.claude.existing, ...h.gemini.existing].map(({ accountId, sessionId }) => ({ accountId, sessionId })) });
    const itemsOf = async (name: string) => (await h.cmd<{ item: { type: string; text?: string } }[]>({ type: 'get_transcript', chatId: h.chat(name).id, afterSeq: 0 })).map((e) => e.item);
    const has = async (name: string, text: string) => {
      for (const end = Date.now() + 45_000; !(await itemsOf(name)).some((i) => i.text === text); await new Promise((r) => setTimeout(r, 20))) if (Date.now() > end) throw new Error(`${text} is missing: ${JSON.stringify(await itemsOf(name))}`);
    };
    const notes = async (name: string) => (await itemsOf(name)).flatMap((i) => (i.type === 'note' && i.text!.includes('could not read') ? [i.text] : []));
    const says = (text: string) => line({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
    const over = line({ type: 'system', subtype: 'turn_duration' });

    await has('Claude Work outside', 'start');
    await has('Gemini outside', 'start');
    fs.appendFileSync(file, line({ type: 'news' }) + says('fine') + over);
    await has('Claude Work outside', 'fine');
    expect(await notes('Claude Work outside')).toEqual([]);
    fs.appendFileSync(file, `{"type":"assistant","message":"my secret\n${says('after')}${over}{"type":"assist`);
    await has('Claude Work outside', 'after');
    fs.appendFileSync(file, `ant"}\n${line({ type: 'model_reply', message: 'my secret' })}${over}${says('last')}`);
    await has('Claude Work outside', 'last');
    expect(await notes('Claude Work outside')).toEqual([expect.stringContaining('Claude Code wrote')]);
    fs.appendFileSync(log, line({ type: 'PLANNER_RESPONSE', content: 'my secret', tool_calls: [null] }) + line({ type: 'PLANNER_RESPONSE', content: 'after' }));
    await has('Gemini outside', 'after');
    expect(await notes('Gemini outside')).toEqual([expect.stringContaining('agy wrote')]);
    expect(h.events.filter((e) => e.type === 'notify')).toHaveLength(2); // one for each CLI
    const lines = logged.filter((l) => l.includes('could not')).join('\n');
    for (const part of ['not JSON', 'model_reply', 'PLANNER_RESPONSE, TypeError']) expect(lines).toContain(part);
    expect(logged.join('\n')).not.toContain('secret');
  });

  it('says it too when all that a terminal adds to a chat of the app cannot be read, and does not count what its own CLI wrote', async () => {
    h = await startHarness({ followPollMs: 25, openElsewhereCheckMs: 30 });
    await h.setup({ Own: 'Claude Work' });
    const file = path.join(h.dataDir, 'own.jsonl');
    fs.writeFileSync(file, '');
    h.claude.onSessionFile = () => file;
    await h.cmd({ type: 'send', chatId: h.chat('Own').id, text: 'go' });
    await h.waitFor(() => h.chat('Own').state === 'finished_unread', 'its turn');
    const notes = async () => (await h.cmd<{ item: { type: string; text?: string } }[]>({ type: 'get_transcript', chatId: h.chat('Own').id, afterSeq: 0 })).flatMap(({ item }) => (item.type === 'note' && item.text!.includes('could not read') ? [item.text] : []));

    // Its own CLI still runs, and wrote one more line when the session opens in a terminal.
    fs.appendFileSync(file, 'cut by its own CLI\n');
    h.claude.existing = [{ accountId: h.account('Claude Work').id, sessionId: h.chat('Own').sessionId!, cwd: h.repo, title: 'Own', model: 'sonnet', lastUsedAt: '2026-12-20T12:00:00Z', openElsewhere: true }];
    await h.waitFor(() => h.chat('Own').openElsewhere && !h.chat('Own').runs, 'open in the terminal');
    await new Promise((r) => setTimeout(r, 200));
    expect(await notes()).toEqual([]);
    fs.appendFileSync(file, 'a new form\n');
    for (const end = Date.now() + 45_000; !(await notes()).length && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20));
    expect(await notes()).toEqual([expect.stringContaining('Its terminal window shows everything.')]);
  });

  it('offers a Gemini chat that an outside chat called while open chats do not show, adds it with one click, and not again after a no', async () => {
    h = await startHarness({ followPollMs: 25, openElsewhereCheckMs: 30 });
    await h.cmd({ type: 'set_show_open_chats', on: false });
    const { projectId } = await h.setup({});
    const work = h.account('Claude Work').id;
    const gem = h.account('Gemini').id;
    const file = path.join(claudeConfigRoot({ configDir: null }, h.dataDir), 'projects', encodeClaudeFolder(h.repo), 'caller.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const write = (l: Record<string, unknown>) => fs.appendFileSync(file, JSON.stringify({ timestamp: new Date().toISOString(), ...l }) + '\n');
    write({ type: 'user', uuid: 'q1', cwd: h.repo, message: { role: 'user', content: 'ask Gemini' } });
    h.claude.onReadTranscript = (acc, id) => readClaudeTranscript(acc, h.dataDir, id);
    h.claude.onSessionFile = (acc, id, cwd) => findTranscript(claudeConfigRoot(acc, h.dataDir), id, cwd)?.file ?? null;
    h.gemini.onSessionFile = (acc, id) => logOf(geminiBrainDir(acc, h.dataDir), id);
    h.claude.existing = [{ accountId: work, sessionId: 'caller', cwd: h.repo, title: 'Caller', model: 'sonnet', lastUsedAt: '2026-12-20T12:00:00Z', openElsewhere: true }];
    const ids = ['aaaaaaaa-1111-4222-8333-444444444444', 'bbbbbbbb-1111-4222-8333-444444444444', 'cccccccc-1111-4222-8333-444444444444'] as const;
    h.gemini.existing = ids.map((sessionId, i) => ({ accountId: gem, sessionId, cwd: h.repo, title: `Helper ${i + 1}`, model: 'gemini-neon', lastUsedAt: '2026-12-20T12:00:00Z', openElsewhere: false }));
    await h.cmd({ type: 'import_chats', projectId, taskId: null, items: [{ accountId: work, sessionId: 'caller' }] });
    const logs = ids.map((id) => logOf(geminiBrainDir({ configDir: null }, h.dataDir), id)) as [string, string, string];
    for (const l of logs) fs.mkdirSync(path.dirname(l), { recursive: true });
    fs.writeFileSync(logs[2], '{}\n');
    fs.utimesSync(logs[2], new Date(0), new Date(0));

    // The first id stands in the command, the second in what it printed. The third is only named: nobody wrote to it.
    const call = (id: string, command: string) => write({ type: 'assistant', uuid: `u-${id}`, message: { model: 'sonnet', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
    const offered = () => (h.chat('Caller').called ?? []).map((x) => x.title);
    call('k1', `agy -r ${ids[0]} -p "not like ${ids[2]}"`);
    call('k2', 'agy -p "start a new one"');
    fs.writeFileSync(logs[0], '{}\n');
    fs.writeFileSync(logs[1], `${JSON.stringify({ step_index: 0, type: 'USER_INPUT', created_at: new Date().toISOString() })}\n`); // it began while the command ran
    write({ type: 'user', uuid: 'q2', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'k2', content: `conversation ${ids[1]}\nok` }] } });
    await h.waitFor(() => offered().length === 2, 'both offered');
    expect(offered().sort()).toEqual(['Helper 1', 'Helper 2']);

    await h.cmd({ type: 'import_chats', projectId, taskId: null, items: [{ accountId: gem, sessionId: ids[0] }] });
    expect(h.chat('Helper 1').projectId).toBe(projectId);
    await h.cmd({ type: 'ignore_called', chatId: h.chat('Caller').id, sessionId: ids[1] });
    expect(offered()).toEqual([]);
    await h.cmd({ type: 'remove_chat', chatId: h.chat('Helper 1').id });
    for (const i of [0, 1]) call(`k${i + 3}`, `agy -r ${ids[i]} -p again`);
    fs.appendFileSync(logs[0], '{}\n');
    fs.appendFileSync(logs[1], '{}\n');
    await new Promise((r) => setTimeout(r, 300));
    expect(offered()).toEqual([]);

    // A wall between the two accounts (Keep separate): what it stands between is not offered.
    call('k5', `agy -r ${ids[2]} -p check`);
    fs.appendFileSync(logs[2], '{}\n');
    await h.waitFor(() => offered().length === 1, 'offered before the wall');
    const choices = { settings: false, tools: false, sessions: false, separate: true, handover: false };
    const [plan] = await h.cmd<{ fingerprint: string }[]>({ type: 'plan_sharing', targets: [{ accountId: gem, choices }] });
    expect(await h.cmd<{ ok: boolean }>({ type: 'apply_sharing', plans: [{ target: { accountId: gem, choices }, fingerprint: plan!.fingerprint }] })).toMatchObject({ ok: true });
    expect(offered()).toEqual([]);
    call('k6', `agy -r ${ids[2]} -p again`);
    fs.appendFileSync(logs[2], '{}\n');
    await new Promise((r) => setTimeout(r, 300));
    expect(offered()).toEqual([]);
  });

  it('shows messages between outside Claude chats once, whichever side it reads first, and offers a chat that only one side has', async () => {
    h = await startHarness({ followPollMs: 25, openElsewhereCheckMs: 30 });
    const { projectId } = await h.setup({});
    const work = h.account('Claude Work').id;
    const root = claudeConfigRoot({ configDir: null }, h.dataDir);
    const fileOf = (sid: string) => path.join(root, 'projects', encodeClaudeFolder(h.repo), `${sid}.jsonl`);
    fs.mkdirSync(path.dirname(fileOf('x')), { recursive: true });
    fs.mkdirSync(path.join(root, 'sessions'), { recursive: true });
    const record = (file: string, r: Record<string, unknown>) => fs.writeFileSync(path.join(root, 'sessions', file), JSON.stringify({ status: 'idle', procStart: 'Thu Jan  1 00:00:00 2026', ...r }));
    const write = (sid: string, ...lines: (Record<string, unknown> | string)[]) =>
      fs.appendFileSync(fileOf(sid), lines.map((l) => (typeof l === 'string' ? l : JSON.stringify({ cwd: h.repo, timestamp: new Date().toISOString(), ...l }))).join('\n') + '\n');
    const sendUse = (id: string, to: string, summary: string, message: string) => ({
      type: 'assistant',
      message: { model: 'sonnet', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: 'SendMessage', input: { to, summary, message, type: 'message', recipient: to.replace(/ \[.*\]$/, ''), recipient_kind: 'name', content: message } }] },
    });
    const sent = (uuid: string, id: string, msgId: string) => ({
      type: 'user',
      uuid,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'Message sent' }] },
      toolUseResult: { success: true, message: 'Message sent', display: 'sent', msg_id: msgId },
    });
    const origin = (msgId: string, body: string) => ({ kind: 'peer', from: 'uds:/tmp/cc-socks/999991.sock', verifiedPeerPid: 999991, msg_id: msgId, name: 'planner', fromMode: 'prompting', body, verifiedLocal: true });
    const wrapped = (body: string) => `<cross-session-message from="uds:/tmp/cc-socks/999991.sock" from-name="planner" from-mode="prompting">${body}</cross-session-message>`;
    const got = (uuid: string, msgId: string, body: string) => ({ type: 'user', uuid, isMeta: true, origin: origin(msgId, body), message: { role: 'user', content: wrapped(body) } });
    const queued = (uuid: string, msgId: string, body: string) => ({ type: 'attachment', uuid, attachment: { type: 'queued_command', prompt: wrapped(body), origin: origin(msgId, body) } });

    // The planner wrote to the builder (twice the same call in the file) and to a helper that is not in the app.
    write('talk-a', { type: 'user', uuid: 'a0', message: { role: 'user', content: 'plan it with the others' } });
    write('talk-a', { uuid: 'a1', ...sendUse('sm1', 'builder [abc123]', 'Plan ready', 'The plan is in PLAN.md') });
    fs.appendFileSync(fileOf('talk-a'), JSON.stringify({ cwd: h.repo, uuid: 'a1b', ...sendUse('sm1', 'builder [abc123]', 'Plan ready', 'The plan is in PLAN.md') }) + '\n');
    write('talk-a', sent('a2', 'sm1', 'm-1'), { uuid: 'a3', ...sendUse('sm3', 'helper [def456]', 'Check the docs', 'Read docs/setup.md') }, sent('a4', 'sm3', 'm-3'));
    // The builder got it while busy (queued first), next to a subagent handback, a broken line and a peer line without an id.
    write(
      'talk-b',
      { type: 'user', uuid: 'b0', message: { role: 'user', content: 'build what the planner says' } },
      queued('b1', 'm-1', 'The plan is in PLAN.md'),
      got('b2', 'm-1', 'The plan is in PLAN.md'),
      { type: 'user', uuid: 'b3', isMeta: true, origin: { kind: 'peer', from: 'task-1', name: 'worker', senderTaskId: 't1', handback: true, body: 'done' }, message: { role: 'user', content: 'done' } },
      'not json',
      { type: 'user', uuid: 'b4', isMeta: true, origin: { kind: 'peer', from: 'uds:/tmp/cc-socks/1.sock', verifiedPeerPid: 1 }, message: { role: 'user', content: 'x' } },
    );
    write('helper', { type: 'user', uuid: 'h0', message: { role: 'user', content: 'help out' } }, got('h1', 'm-3', 'Read docs/setup.md'));
    // The records name the helper and the builder, but not yet the planner's process.
    record('h.json', { pid: process.pid, sessionId: 'helper', name: 'helper', messagingSocketPath: `/tmp/cc-socks/${process.pid}.sock` });
    record('b.json', { pid: process.pid, sessionId: 'talk-b', name: 'builder', messagingSocketPath: `/tmp/cc-socks/${process.pid}.sock` });

    h.claude.onReadTranscript = (acc, id) => readClaudeTranscript(acc, h.dataDir, id);
    h.claude.onSessionFile = (acc, id, cwd) => findTranscript(claudeConfigRoot(acc, h.dataDir), id, cwd)?.file ?? null;
    h.claude.existing = (['Planner', 'Builder', 'Helper'] as const).map((title, i) => ({
      accountId: work,
      sessionId: ['talk-a', 'talk-b', 'helper'][i]!,
      cwd: h.repo,
      title,
      model: 'sonnet',
      lastUsedAt: '2026-12-20T12:00:00Z',
      openElsewhere: true,
    }));
    const tells = () => h.engine.snapshot().messages.filter((m) => m.kind === 'tell');
    const ids = (sessionId: string) => [{ accountId: work, sessionId }];

    await h.cmd({ type: 'import_chats', projectId, taskId: null, items: ids('talk-a') });
    const offered = () => (h.chat('Planner').called ?? []).map((x) => x.title).sort();
    await h.waitFor(() => offered().length === 2, 'both offered');
    expect(offered()).toEqual(['Builder', 'Helper']);
    expect(tells()).toEqual([]);

    await h.cmd({ type: 'import_chats', projectId, taskId: null, items: ids('talk-b') });
    const planner = h.chat('Planner').id;
    const builder = h.chat('Builder').id;
    await h.waitFor(() => tells().length === 1, 'the earlier message');
    expect(tells()[0]).toMatchObject({ from: planner, to: builder, kind: 'tell', summary: 'Plan ready', text: 'The plan is in PLAN.md', status: 'delivered' });
    const notes = (await h.cmd<{ item: { type: string; text?: string } }[]>({ type: 'get_transcript', chatId: builder, afterSeq: 0 })).filter((e) => e.item.type === 'note');
    expect(notes.map((e) => e.item.text)).toEqual(['Message from "planner": The plan is in PLAN.md']);
    expect(offered()).toEqual(['Helper']);

    // Live, the builder's side first: the records name the planner's process; its own side adds nothing more.
    record('a.json', { pid: 999991, sessionId: 'talk-a', name: 'planner', messagingSocketPath: '/tmp/cc-socks/999991.sock' });
    write('talk-b', got('b5', 'm-2', 'Tests are failing'));
    await h.waitFor(() => tells().length === 2, 'the live message');
    expect(tells()[1]).toMatchObject({ from: planner, to: builder, text: 'Tests are failing', status: 'delivered' });
    write('talk-a', { uuid: 'a5', ...sendUse('sm2', 'builder [abc123]', 'Tests', 'Tests are failing') }, sent('a6', 'sm2', 'm-2'));
    await h.waitFor(() => h.events.some((e) => e.type === 'transcript' && e.event.chatId === planner && e.event.item.type === 'tool_result' && e.event.item.callId === 'sm2'), 'the sender side read');
    await new Promise((r) => setTimeout(r, 200));
    expect(tells()).toHaveLength(2);

    // The helper comes into the app: it is offered no more, and what the planner wrote it before shows.
    await h.cmd({ type: 'import_chats', projectId, taskId: null, items: ids('helper') });
    await h.waitFor(() => tells().length === 3, 'the message to the helper');
    expect(tells()[2]).toMatchObject({ from: planner, to: h.chat('Helper').id, summary: 'Check the docs', text: 'Read docs/setup.md' });
    expect(offered()).toEqual([]);
  });

  it('fills in the summary when the sender side of a peer message is read after the receiver side, without duplicating or re-emitting after restart', async () => {
    h = await startHarness({ followPollMs: 25, openElsewhereCheckMs: 30 });
    const { projectId } = await h.setup({});
    const work = h.account('Claude Work').id;
    const root = claudeConfigRoot({ configDir: null }, h.dataDir);
    const fileOf = (sid: string) => path.join(root, 'projects', encodeClaudeFolder(h.repo), `${sid}.jsonl`);
    fs.mkdirSync(path.dirname(fileOf('x')), { recursive: true });
    fs.mkdirSync(path.join(root, 'sessions'), { recursive: true });
    const write = (sid: string, ...lines: Record<string, unknown>[]) =>
      fs.appendFileSync(fileOf(sid), lines.map((l) => JSON.stringify({ cwd: h.repo, timestamp: new Date().toISOString(), ...l })).join('\n') + '\n');
    const sendUse = (id: string, to: string, summary: string, message: string) => ({
      type: 'assistant',
      message: { model: 'sonnet', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: 'SendMessage', input: { to, summary, message, type: 'message', recipient: to.replace(/ \[.*\]$/, ''), recipient_kind: 'name', content: message } }] },
    });
    const sent = (uuid: string, id: string, msgId: string) => ({
      type: 'user',
      uuid,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'Message sent' }] },
      toolUseResult: { success: true, message: 'Message sent', display: 'sent', msg_id: msgId },
    });
    const got = (uuid: string, msgId: string, body: string) => ({
      type: 'user',
      uuid,
      isMeta: true,
      origin: { kind: 'peer', from: 'uds:/tmp/cc-socks/999991.sock', verifiedPeerPid: 999991, msg_id: msgId, name: 'planner', fromMode: 'prompting', body, verifiedLocal: true },
      message: { role: 'user', content: `<cross-session-message from="uds:/tmp/cc-socks/999991.sock" from-name="planner" from-mode="prompting">${body}</cross-session-message>` },
    });

    write('talk-a', { type: 'user', uuid: 'a0', message: { role: 'user', content: 'coordinate the build' } });
    write('talk-b', { type: 'user', uuid: 'b0', message: { role: 'user', content: 'wait for instructions' } });
    fs.writeFileSync(
      path.join(root, 'sessions', 'a.json'),
      JSON.stringify({ status: 'idle', procStart: 'Thu Jan  1 00:00:00 2026', pid: 999991, sessionId: 'talk-a', name: 'planner', messagingSocketPath: '/tmp/cc-socks/999991.sock' }),
    );

    const existing = [
      { accountId: work, sessionId: 'talk-a', cwd: h.repo, title: 'Planner', model: 'sonnet', lastUsedAt: '2026-12-20T12:00:00Z', openElsewhere: true },
      { accountId: work, sessionId: 'talk-b', cwd: h.repo, title: 'Builder', model: 'sonnet', lastUsedAt: '2026-12-20T12:00:00Z', openElsewhere: true },
    ];
    h.claude.onReadTranscript = (acc, id) => readClaudeTranscript(acc, h.dataDir, id);
    h.claude.onSessionFile = (acc, id, cwd) => findTranscript(claudeConfigRoot(acc, h.dataDir), id, cwd)?.file ?? null;
    h.claude.existing = existing;
    const tells = () => h.engine.snapshot().messages.filter((m) => m.kind === 'tell');
    const ids = (sessionId: string) => [{ accountId: work, sessionId }];

    await h.cmd({ type: 'import_chats', projectId, taskId: null, items: ids('talk-a') });
    await h.cmd({ type: 'import_chats', projectId, taskId: null, items: ids('talk-b') });
    const planner = h.chat('Planner').id;
    const builder = h.chat('Builder').id;

    // Receiver half is written and read first: the message starts without a summary.
    write('talk-b', got('b1', 'm-summary', 'Tests are failing'));
    await h.waitFor(() => tells().length === 1, 'receiver side message');
    expect(tells()[0]).toMatchObject({ from: planner, to: builder, kind: 'tell', summary: null, text: 'Tests are failing', status: 'delivered' });
    const before = { ...tells()[0]! };
    const eventsBefore = h.events.length;

    // Sender half arrives second: only the summary is filled in, and the window receives one updated message event.
    write('talk-a', { uuid: 'a1', ...sendUse('sm1', 'builder [abc123]', 'Tests', 'Tests are failing') }, sent('a2', 'sm1', 'm-summary'));
    await h.waitFor(() => h.events.some((e) => e.type === 'transcript' && e.event.chatId === planner && e.event.item.type === 'tool_result' && e.event.item.callId === 'sm1'), 'sender side read');
    await h.waitFor(() => tells()[0]?.summary === 'Tests', 'summary filled from sender side');
    expect(tells()).toHaveLength(1);
    expect(tells()[0]).toEqual({ ...before, summary: 'Tests' });
    expect(h.events.slice(eventsBefore).filter((e) => e.type === 'message')).toEqual([{ type: 'message', message: { ...before, summary: 'Tests' } }]);

    // After restart, re-reading the sender's full transcript changes nothing and emits no message event.
    const { dataDir } = h;
    await h.close(true);
    h = await startHarness({ dataDir, followPollMs: 25, openElsewhereCheckMs: 30 });
    h.claude.onReadTranscript = (acc, id) => readClaudeTranscript(acc, h.dataDir, id);
    h.claude.onSessionFile = (acc, id, cwd) => findTranscript(claudeConfigRoot(acc, h.dataDir), id, cwd)?.file ?? null;
    h.claude.existing = existing;
    expect(tells()).toEqual([{ ...before, summary: 'Tests' }]);

    await h.cmd({ type: 'remove_chat', chatId: planner });
    await h.cmd({ type: 'import_chats', projectId, taskId: null, items: ids('talk-a') });
    await new Promise((r) => setTimeout(r, 200));
    expect(tells()).toEqual([{ ...before, summary: 'Tests' }]);
    expect(h.events.filter((e) => e.type === 'message')).toEqual([]);
  });

  it('follows a live Gemini outside chat from transcript_full.jsonl, matching pending calls across ticks', async () => {
    h = await startHarness({ followPollMs: 25, openElsewhereCheckMs: 30 });
    const { projectId } = await h.setup({});
    const gem = h.account('Gemini').id;
    const sid = 'live-gem-1';
    const brain = geminiBrainDir({ configDir: null }, h.dataDir);
    const file = logOf(brain, sid);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Start mid-turn with an open run_command call so import immediately reflects working + step.
    fs.writeFileSync(
      file,
      JSON.stringify({ type: 'USER_INPUT', created_at: '2026-12-20T12:00:00Z', content: '<USER_REQUEST>\ncheck build\n</USER_REQUEST>' }) +
        '\n' +
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          step_index: 1,
          status: 'DONE',
          created_at: '2026-12-20T12:00:01Z',
          thinking: 'running tests',
          tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test' } }],
        }) +
        '\n',
    );
    h.gemini.onReadTranscript = (acc, id) => readGeminiTranscript(geminiBrainDir(acc, h.dataDir), id);
    h.gemini.onSessionFile = (acc, id) => logOf(geminiBrainDir(acc, h.dataDir), id);
    h.gemini.existing = [{ accountId: gem, sessionId: sid, cwd: h.repo, title: 'Live Gem', model: 'gemini-neon', lastUsedAt: '2026-12-20T12:00:01Z', openElsewhere: true }];

    const imp = await h.cmd<{ imported: Chat[] }>({ type: 'import_chats', projectId, taskId: null, items: [{ accountId: gem, sessionId: sid }] });
    const chatId = imp.imported[0]!.id;
    expect(h.chat('Live Gem')).toMatchObject({ state: 'working', openElsewhere: true, unread: false });
    expect(h.chat('Live Gem').step?.text).toBe('Running npm test');

    // Append GENERIC result -> matches pending call from import cursor and switches step to Thinking.
    fs.appendFileSync(file, JSON.stringify({ type: 'GENERIC', status: 'DONE', created_at: '2026-12-20T12:00:03Z', content: 'all passed' }) + '\n');
    await h.waitFor(() => h.chat('Live Gem').step?.text === 'Thinking', 'thinking after GENERIC');

    // Append final PLANNER_RESPONSE (no tool_calls) -> idle.
    fs.appendFileSync(file, JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 2, status: 'DONE', created_at: '2026-12-20T12:00:04Z', content: 'Build is clean.' }) + '\n');
    await h.waitFor(() => h.chat('Live Gem').state === 'idle', 'idle after final PLANNER_RESPONSE');
    const items = (await h.cmd<{ item: { type: string; text?: string; callId?: string } }[]>({ type: 'get_transcript', chatId, afterSeq: 0 })).map((e) => e.item);
    expect(items.map((i) => i.type)).toEqual(['user_text', 'thinking', 'tool_call', 'tool_result', 'assistant_text']);
    expect(items[3]).toMatchObject({ type: 'tool_result', callId: `${sid}-1-0`, text: 'all passed' });
    expect(items[4]).toMatchObject({ type: 'assistant_text', text: 'Build is clean.' });

    // Closed there, and then a next run of it.
    h.gemini.existing[0]!.openElsewhere = false;
    await h.waitFor(() => !h.chat('Live Gem').openElsewhere, 'closed outside');
    h.gemini.existing[0]!.openElsewhere = true;
    const write = (l: Record<string, unknown>) => fs.appendFileSync(file, JSON.stringify({ status: 'DONE', ...l }) + '\n');
    write({ type: 'USER_INPUT', created_at: '2026-12-20T12:01:00Z', content: '<USER_REQUEST>\nserve it\n</USER_REQUEST>' });
    await h.waitFor(() => h.chat('Live Gem').openElsewhere && h.chat('Live Gem').state === 'working', 'followed again');

    // A command that goes on behind the turn: the model says that it waits, which is not the end, and goes on with its message.
    const task = `${sid}/task-7`;
    write({ type: 'PLANNER_RESPONSE', step_index: 4, created_at: '2026-12-20T12:01:01Z', tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm run e2e' } }] });
    write({ type: 'GENERIC', status: 'RUNNING', created_at: '2026-12-20T12:01:02Z', content: `Tool is running as a background task with task id: ${task}` });
    write({ type: 'PLANNER_RESPONSE', step_index: 6, created_at: '2026-12-20T12:01:03Z', content: 'I wait for the tests.' });
    await h.waitFor(() => h.events.some((e) => e.type === 'transcript' && e.event.item.type === 'assistant_text' && e.event.item.text === 'I wait for the tests.'), 'the word between');
    await h.waitFor(() => h.chat('Live Gem').step?.text === 'Running npm run e2e', 'the command that runs on');
    expect(h.chat('Live Gem').state).toBe('working');
    write({ type: 'SYSTEM_MESSAGE', created_at: '2026-12-20T12:01:20Z', content: `[Message] timestamp=2026-12-20T12:01:20Z sender=${task} priority=MESSAGE_PRIORITY_HIGH content=Task finished with exit code 0` });
    await h.waitFor(() => h.chat('Live Gem').step?.text === 'Thinking', 'reads the result');
    write({ type: 'PLANNER_RESPONSE', step_index: 8, created_at: '2026-12-20T12:01:22Z', content: 'All done.' });
    await h.waitFor(() => h.chat('Live Gem').state === 'idle', 'over');

    // A subagent it starts: its file and its own log, as agy 1.6.1 writes them. It shows as an agent with its own calls.
    const kid = 'kid-7';
    const kidLog = (l: Record<string, unknown>) => {
      fs.mkdirSync(path.dirname(logOf(brain, kid)), { recursive: true });
      fs.appendFileSync(logOf(brain, kid), JSON.stringify({ status: 'DONE', created_at: '2026-12-20T12:02:02Z', ...l }) + '\n');
    };
    fs.mkdirSync(path.join(brain, sid, '.system_generated/subagents'), { recursive: true });
    fs.writeFileSync(path.join(brain, sid, '.system_generated/subagents', `${kid}.json`), JSON.stringify({ conversationId: kid, subagentDescriptor: { typeName: 'self', role: 'Lint checker' }, state: 'SUBAGENT_STATE_ALIVE', spawnStepIndex: 10 }));
    write({ type: 'USER_INPUT', created_at: '2026-12-20T12:02:00Z', content: '<USER_REQUEST>\ncheck lint\n</USER_REQUEST>' });
    write({ type: 'PLANNER_RESPONSE', step_index: 10, created_at: '2026-12-20T12:02:01Z', tool_calls: [{ name: 'invoke_subagent', args: { Role: 'Lint checker', TypeName: 'self', Prompt: 'run lint' } }] });
    write({ type: 'GENERIC', created_at: '2026-12-20T12:02:01Z', content: `Created At: now\nCreated the following subagent:\n{\n  "conversationId": "${kid}"\n}` });
    kidLog({ type: 'SYSTEM_MESSAGE', content: 'run lint' });
    kidLog({ type: 'PLANNER_RESPONSE', step_index: 1, tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm run lint' } }] });
    const agents = () => h.chat('Live Gem').agents ?? [];
    await h.waitFor(() => agents()[0]?.step === 'Running npm run lint', 'the subagent at work');
    expect(agents()).toMatchObject([{ id: kid, callId: `${sid}-10-0`, name: 'Lint checker', kind: 'self', state: 'working' }]);
    kidLog({ type: 'GENERIC', content: 'clean' });
    kidLog({ type: 'PLANNER_RESPONSE', step_index: 3, tool_calls: [{ name: 'send_message', args: { Recipient: sid, Message: 'lint is clean' } }] });
    kidLog({ type: 'GENERIC', content: 'Message sent' });
    kidLog({ type: 'PLANNER_RESPONSE', step_index: 5, content: 'told it' });
    await h.waitFor(() => agents()[0]?.state === 'done', 'its report');
    const all = (await h.cmd<{ item: TranscriptItem }[]>({ type: 'get_transcript', chatId, afterSeq: 0 })).map((e) => e.item);
    expect(all.flatMap((i) => (i.type === 'tool_call' && i.subagentOf === `${sid}-10-0` ? [i.name] : []))).toEqual(['run_command', 'send_message']);
  });

  it('a turn of an outside Gemini chat that failed is over, says why once, and goes on when agy does', async () => {
    let clock = Date.now();
    h = await startHarness({ followPollMs: 25, openElsewhereCheckMs: 30, now: () => clock });
    const { projectId } = await h.setup({});
    const gem = h.account('Gemini').id;
    const file = logOf(geminiBrainDir({ configDir: null }, h.dataDir), 'live-2');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const write = (type: string, l: object) => fs.appendFileSync(file, JSON.stringify({ type, status: 'DONE', created_at: new Date(clock).toISOString(), ...l }) + '\n');
    const prompt = (text: string) => write('USER_INPUT', { content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` });
    const fails = async (error: string) => {
      write('PLANNER_RESPONSE', { status: 'ERROR', error });
      await new Promise((r) => setTimeout(r, 300)); // read on its own
      write('ERROR_MESSAGE', { content: error });
    };
    prompt('hello');
    write('PLANNER_RESPONSE', { content: 'Hi.' });
    h.gemini.onReadTranscript = (acc, id) => readGeminiTranscript(geminiBrainDir(acc, h.dataDir), id);
    h.gemini.onSessionFile = (acc, id) => logOf(geminiBrainDir(acc, h.dataDir), id);
    h.gemini.existing = [{ accountId: gem, sessionId: 'live-2', cwd: h.repo, title: 'Live', model: 'gemini-neon', lastUsedAt: new Date().toISOString(), openElsewhere: true }];
    await h.cmd({ type: 'import_chats', projectId, taskId: null, items: [{ accountId: gem, sessionId: 'live-2' }] });
    const chatId = h.chat('Live').id;
    const state = (is: string) => h.waitFor(() => h.chat('Live').state === is, is);
    const lines = async () => (await h.cmd<{ item: TranscriptItem }[]>({ type: 'get_transcript', chatId, afterSeq: 0 })).flatMap(({ item }) => ('text' in item ? [`${item.type}: ${item.text}`] : []));

    prompt('check it');
    await fails('code 429: quota');
    await state('working');
    await new Promise((r) => setTimeout(r, 300));
    expect(h.chat('Live')).toMatchObject({ state: 'working', step: { text: 'Thinking' } }); // agy tries again by itself at first
    clock += 11_000;
    await state('idle');
    write('PLANNER_RESPONSE', { step_index: 5, tool_calls: [{ name: 'run_command', args: { CommandLine: 'ls' } }] }); // it went through after all
    await state('working');
    write('GENERIC', { content: 'a.ts' });
    write('PLANNER_RESPONSE', { content: 'Checked.' });
    await state('idle');
    prompt('and now');
    await fails('no network');
    prompt('again');
    write('PLANNER_RESPONSE', { content: 'Done.' });
    await vi.waitFor(async () => expect(await lines()).toContain('assistant_text: Done.'), 10_000);
    expect((await lines()).slice(2)).toEqual([
      'user_text: check it',
      'error: code 429: quota',
      'tool_result: a.ts',
      'assistant_text: Checked.',
      'user_text: and now',
      'error: no network',
      'user_text: again',
      'assistant_text: Done.',
    ]);
  });

  it('catches up across app restart without doubles, continues cleanly in-app once closed outside, and never watches closed/removed chats', async () => {
    h = await startHarness({ followPollMs: 25, openElsewhereCheckMs: 30 });
    const { projectId } = await h.setup({});
    const work = h.account('Claude Work').id;
    const sid = 'restart-claude-1';
    const closedSid = 'closed-claude-1';
    const srcDir = path.join(claudeConfigRoot({ configDir: null }, h.dataDir), 'projects', encodeClaudeFolder(h.repo));
    fs.mkdirSync(srcDir, { recursive: true });
    const file = path.join(srcDir, `${sid}.jsonl`);
    const closedFile = path.join(srcDir, `${closedSid}.jsonl`);
    const line = (obj: Record<string, unknown>) => JSON.stringify(obj) + '\n';

    fs.writeFileSync(
      file,
      line({ type: 'user', uuid: 'r-u1', cwd: h.repo, timestamp: '2026-12-20T12:00:00Z', message: { role: 'user', content: 'first prompt' } }) +
        line({ type: 'assistant', uuid: 'r-a1', timestamp: '2026-12-20T12:00:01Z', message: { model: 'sonnet', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'rc1', name: 'Bash', input: { command: 'ls' } }] } }),
    );
    fs.writeFileSync(
      closedFile,
      line({ type: 'user', uuid: 'c-u1', cwd: h.repo, timestamp: '2026-12-20T11:00:00Z', message: { role: 'user', content: 'done already' } }),
    );

    const wireClaude = (harness: Harness) => {
      harness.claude.onReadTranscript = (acc, id) => readClaudeTranscript(acc, harness.dataDir, id);
      harness.claude.onSessionFile = (acc, id, cwd) => findTranscript(claudeConfigRoot(acc, harness.dataDir), id, cwd)?.file ?? null;
    };
    wireClaude(h);
    h.claude.existing = [
      { accountId: work, sessionId: sid, cwd: h.repo, title: 'Restart Chat', model: 'sonnet', lastUsedAt: '2026-12-20T12:00:01Z', openElsewhere: true },
      { accountId: work, sessionId: closedSid, cwd: h.repo, title: 'Closed Chat', model: 'sonnet', lastUsedAt: '2026-12-20T11:00:00Z', openElsewhere: false },
    ];

    const imp = await h.cmd<{ imported: Chat[] }>({
      type: 'import_chats',
      projectId,
      taskId: null,
      items: [
        { accountId: work, sessionId: sid },
        { accountId: work, sessionId: closedSid },
      ],
    });
    const chatId = imp.imported[0]!.id;
    // Only the openElsewhere chat is watched; the closed chat is not.
    expect(h.engine.outside.watchedCount).toBe(1);
    expect(h.chat('Restart Chat').state).toBe('working');

    // Close app (keep SQLite data): watcher must stop cleanly.
    const dataDir = h.dataDir;
    await h.close(true);
    expect(h.engine.outside.watchedCount).toBe(0);

    // While the app is closed, the outside chat finishes its turn and records its cost.
    fs.appendFileSync(
      file,
      line({ type: 'user', uuid: 'r-u2', timestamp: '2026-12-20T12:00:03Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'rc1', content: 'a.ts' }] } }) +
        line({ type: 'assistant', uuid: 'r-a2', timestamp: '2026-12-20T12:00:04Z', message: { model: 'sonnet', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Found a.ts.' }] } }) +
        line({ type: 'system', uuid: 'r-s1', subtype: 'turn_duration', timestamp: '2026-12-20T12:00:04Z', durationMs: 4000 }) +
        line({ type: 'cost-state', sessionId: sid, totalCostUSD: 2.5 }),
    );

    // Restart app on the same dataDir: keep chat openElsewhere first, catch up without doubles or quit note.
    h = await startHarness({ dataDir, followPollMs: 25, openElsewhereCheckMs: 200 });
    wireClaude(h);
    h.claude.existing = [{ accountId: work, sessionId: sid, cwd: h.repo, title: 'Restart Chat', model: 'sonnet', lastUsedAt: '2026-12-20T12:00:04Z', openElsewhere: true }];
    // Trigger immediate catch-up now that sessionFile is wired on the fake adapter.
    await h.engine.outside.pollOne(chatId, { force: true });

    const itemsAfterRestart = (await h.cmd<{ item: { type: string; text?: string } }[]>({ type: 'get_transcript', chatId, afterSeq: 0 })).map((e) => e.item);
    expect(itemsAfterRestart.map((i) => i.type)).toEqual(['user_text', 'tool_call', 'tool_result', 'assistant_text']);
    expect(itemsAfterRestart.some((i) => i.type === 'note' && i.text?.includes('Stopped when the app quit'))).toBe(false);
    expect(h.chat('Restart Chat')).toMatchObject({ openElsewhere: true, state: 'idle', unread: false });

    // Outside chat writes one final message and closes: app drains it, unlocks, stops watching, and goes on inside without doubles or cost double-counting.
    fs.appendFileSync(
      file,
      line({ type: 'user', uuid: 'r-u3', cwd: h.repo, timestamp: '2026-12-20T12:00:06Z', message: { role: 'user', content: 'last outside note' } }) +
        line({ type: 'assistant', uuid: 'r-a3', timestamp: '2026-12-20T12:00:07Z', message: { model: 'sonnet', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Bye outside.' }] } }),
    );
    h.claude.existing = [{ accountId: work, sessionId: sid, cwd: h.repo, title: 'Restart Chat', model: 'sonnet', lastUsedAt: '2026-12-20T12:00:07Z', openElsewhere: false }];
    await h.waitFor(() => !h.chat('Restart Chat').openElsewhere, 'unlocked once closed outside');
    expect(h.engine.outside.watchedCount).toBe(0);

    h.claude.turnUsage = { costUsd: 0.1, sessionCostUsd: 2.6 };
    await h.cmd({ type: 'send', chatId, text: 'now inside' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Restart Chat' && t.result), 'in-app turn finished');
    expect(h.claude.started.at(-1)!.options).toMatchObject({ resumeSessionId: sid, sessionCostUsd: 2.5 });
    const finalItems = (await h.cmd<{ item: { type: string; text?: string } }[]>({ type: 'get_transcript', chatId, afterSeq: 0 })).map((e) => e.item);
    expect(finalItems.filter((i) => i.type === 'user_text').map((i) => i.text)).toEqual(['first prompt', 'last outside note', 'now inside']);
    expect(finalItems.filter((i) => i.type === 'assistant_text').map((i) => i.text)).toEqual(['Found a.ts.', 'Bye outside.']);

    // Removing a watched chat stops watching immediately, and re-importing adds no duplicates.
    const sid2 = 'reimport-claude-1';
    const file2 = path.join(srcDir, `${sid2}.jsonl`);
    fs.writeFileSync(file2, line({ type: 'user', uuid: 'ri-1', cwd: h.repo, timestamp: '2026-12-20T13:00:00Z', message: { role: 'user', content: 'one' } }));
    h.claude.existing = [{ accountId: work, sessionId: sid2, cwd: h.repo, title: 'Reimport', model: 'sonnet', lastUsedAt: '2026-12-20T13:00:00Z', openElsewhere: true }];
    const r1 = await h.cmd<{ imported: Chat[] }>({ type: 'import_chats', projectId, taskId: null, items: [{ accountId: work, sessionId: sid2 }] });
    expect(h.engine.outside.watchedCount).toBe(1);
    await h.cmd({ type: 'remove_chat', chatId: r1.imported[0]!.id });
    expect(h.engine.outside.watchedCount).toBe(0);
    // Append a line with the exact same timestamp while removed -> re-import adds only the new line, never 'one' again.
    fs.appendFileSync(file2, line({ type: 'user', uuid: 'ri-2', cwd: h.repo, timestamp: '2026-12-20T13:00:00Z', message: { role: 'user', content: 'two' } }));
    const r2 = await h.cmd<{ imported: Chat[] }>({ type: 'import_chats', projectId, taskId: null, items: [{ accountId: work, sessionId: sid2 }] });
    expect(r2.imported[0]!.id).toBe(r1.imported[0]!.id);
    const reItems = (await h.cmd<{ item: { type: string; text?: string } }[]>({ type: 'get_transcript', chatId: r2.imported[0]!.id, afterSeq: 0 }))
      .filter((e) => e.item.type === 'user_text')
      .map((e) => e.item.text);
    expect(reItems).toEqual(['one', 'two']);
  });

  it('follows a chat again each time it is opened outside, never writes while it is open there, and keeps what waits', async () => {
    h = await startHarness({ followPollMs: 25, openElsewhereCheckMs: 30 });
    const { projectId } = await h.setup({});
    const work = h.account('Claude Work').id;
    const sid = 'again-claude-1';
    const file = path.join(claudeConfigRoot({ configDir: null }, h.dataDir), 'projects', encodeClaudeFolder(h.repo), `${sid}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let n = 0;
    // As the CLI writes them: a prompt and its answer, at the time they happen.
    const said = (prompt: string, answer: string) =>
      [
        { type: 'user', uuid: `ag-${++n}`, cwd: h.repo, timestamp: new Date().toISOString(), message: { role: 'user', content: prompt } },
        { type: 'assistant', uuid: `ag-${++n}`, timestamp: new Date().toISOString(), message: { model: 'sonnet', stop_reason: 'end_turn', content: [{ type: 'text', text: answer }] } },
      ]
        .map((l) => JSON.stringify(l) + '\n')
        .join('');
    fs.writeFileSync(file, said('p1', 'a1'));
    h.claude.onReadTranscript = (acc, id) => readClaudeTranscript(acc, h.dataDir, id);
    h.claude.onSessionFile = (acc, id, cwd) => findTranscript(claudeConfigRoot(acc, h.dataDir), id, cwd)?.file ?? null;
    const open = (openElsewhere: boolean) => {
      h.claude.existing = [{ accountId: work, sessionId: sid, cwd: h.repo, title: 'Again', model: 'sonnet', lastUsedAt: '2026-12-20T12:00:00Z', openElsewhere }];
    };
    open(false);
    const chatId = (await h.cmd<{ imported: Chat[] }>({ type: 'import_chats', projectId, taskId: null, items: [{ accountId: work, sessionId: sid }] })).imported[0]!.id;
    const texts = async () =>
      (await h.cmd<{ item: { type: string; text?: string } }[]>({ type: 'get_transcript', chatId, afterSeq: 0 })).filter((e) => ['user_text', 'assistant_text'].includes(e.item.type)).map((e) => e.item.text);

    // A run that started and ended between two checks.
    fs.appendFileSync(file, said('p2', 'a2'));
    await h.waitFor(() => h.events.some((e) => e.type === 'transcript' && e.event.item.type === 'assistant_text' && e.event.item.text === 'a2'), 'the run nobody saw');
    expect(h.chat('Again')).toMatchObject({ openElsewhere: false, state: 'idle', unread: false });

    // Opened outside: no message starts the CLI here, also right after it was opened.
    open(true);
    await expect(h.cmd({ type: 'send', chatId, text: 'too early' })).rejects.toThrow('open elsewhere');
    expect(h.chat('Again').openElsewhere).toBe(true);
    fs.appendFileSync(file, said('p3', 'a3'));
    await h.waitFor(() => h.events.some((e) => e.type === 'transcript' && e.event.item.type === 'assistant_text' && e.event.item.text === 'a3'), 'followed again');
    expect(h.claude.started).toHaveLength(0);

    // Closed there: it goes on in the app, which has its own turn in the same file then.
    open(false);
    h.scripts.set('Again', (p) => {
      fs.appendFileSync(file, said(p, `app: ${p}`));
      h.proc('Again').emit({ type: 'item', item: { type: 'assistant_text', text: `app: ${p}` } });
      return `app: ${p}`;
    });
    await h.waitFor(() => !h.chat('Again').openElsewhere, 'free');
    await h.cmd({ type: 'send', chatId, text: 'p4' });
    await h.waitFor(() => h.turns.some((t) => t.prompt === 'p4' && t.result) && h.chat('Again').state !== 'working', 'turn in the app');

    // Opened outside while the app's own CLI idles: that one ends, and the copy goes on in order.
    open(true);
    await h.waitFor(() => h.chat('Again').openElsewhere, 'noticed again');
    expect(h.proc('Again').stopCalls).toBe(1);
    fs.appendFileSync(file, said('p5', 'a5'));
    await h.waitFor(() => h.events.some((e) => e.type === 'transcript' && e.event.item.type === 'assistant_text' && e.event.item.text === 'a5'), 'followed after the turn in the app');
    expect(await texts()).toEqual(['p1', 'a1', 'p2', 'a2', 'p3', 'a3', 'p4', 'app: p4', 'p5', 'a5']);

    // Opened outside in the middle of a turn of the app: the turn ends, what waits behind it goes once it is closed there.
    open(false);
    await h.waitFor(() => !h.chat('Again').openElsewhere, 'free again');
    const turn = gate();
    h.scripts.set('Again', async (p) => {
      await turn.promise;
      fs.appendFileSync(file, said(p, `app: ${p}`));
      h.proc('Again').emit({ type: 'item', item: { type: 'assistant_text', text: `app: ${p}` } });
      return `app: ${p}`;
    });
    await h.cmd({ type: 'send', chatId, text: 'p6' });
    await h.waitFor(() => h.turns.some((t) => t.prompt === 'p6'), 'p6 runs');
    await h.cmd({ type: 'send', chatId, text: '/p7' });
    open(true);
    turn.open();
    await h.waitFor(() => h.chat('Again').openElsewhere, 'read only after the turn');
    fs.appendFileSync(file, said('p8', 'a8'));
    await h.waitFor(() => h.events.some((e) => e.type === 'transcript' && e.event.item.type === 'assistant_text' && e.event.item.text === 'a8'), 'outside goes on');
    expect(h.turns.some((t) => t.prompt === '/p7')).toBe(false);
    open(false);
    await h.waitFor(() => h.turns.some((t) => t.prompt === '/p7' && t.result), 'what waited goes');
    expect((await texts()).filter((t) => t !== '/p7').slice(-5)).toEqual(['p6', 'app: p6', 'p8', 'a8', 'app: /p7']);
    expect((await texts()).filter((t) => t === '/p7')).toHaveLength(1);
  });

  it('brings a removed chat on a local model back whole, and an unknown session of that folder in a mode it can run in', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-local-import-')));
    const configDir = path.join(home, '.claude-local-ollama');
    h = await startHarness({ home, accounts: WITH_OLLAMA.map((a) => (a.provider === 'local' ? { ...a, configDir } : a)) });
    const { listExisting, readTranscript } = createLocalAdapter({ home, command: 'false' });
    Object.assign(h.local, { listExisting, readTranscript });
    const { projectId } = await h.setup({ Reader: 'Ollama' });
    const accountId = h.account('Ollama').id;
    // As its CLI writes them, in the account's own folder.
    const wrote = (sid: string, prompt: string, answer: string) => {
      const file = path.join(configDir, 'projects', encodeClaudeFolder(h.repo), `${sid}.jsonl`);
      const at = { timestamp: new Date().toISOString() };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const said = [
        { type: 'user', uuid: `${sid}-u`, cwd: h.repo, ...at, message: { role: 'user', content: prompt } },
        { type: 'assistant', uuid: `${sid}-a`, ...at, message: { model: 'qwen', stop_reason: 'end_turn', content: [{ type: 'text', text: answer }] } },
      ];
      fs.appendFileSync(file, said.map((l) => JSON.stringify(l) + '\n').join(''));
    };
    h.scripts.set('Reader', (p) => {
      wrote(h.chat('Reader').sessionId!, p, `Read: ${p}`);
      h.proc('Reader').emit({ type: 'item', item: { type: 'assistant_text', text: `Read: ${p}` } });
      return `Read: ${p}`;
    });
    const { id } = h.chat('Reader');
    const items = async () => (await h.cmd<{ item: TranscriptItem }[]>({ type: 'get_transcript', chatId: id, afterSeq: 0 })).map((e) => e.item);
    await h.cmd({ type: 'send', chatId: id, text: 'the parser' });
    await h.waitFor(() => h.chat('Reader').state === 'finished_unread', 'its turn');
    const before = h.chat('Reader');
    const said = await items();

    await h.cmd({ type: 'remove_chat', chatId: id });
    wrote('not-of-the-app', 'Name the tests', 'Done.');
    const list = await h.cmd<{ sessionId: string; removedChat: string | null }[]>({ type: 'list_existing_chats', accountId });
    expect(list.map((e) => [e.sessionId, e.removedChat]).sort()).toEqual([[before.sessionId, 'Reader'], ['not-of-the-app', null]].sort());
    const { imported } = await h.cmd<{ imported: Chat[] }>({ type: 'import_chats', projectId, taskId: null, items: list.map(({ sessionId }) => ({ accountId, sessionId })) });
    expect(imported.map((c) => c.permissionMode)).toEqual(['manual', 'manual']); // a local model has no Auto
    const { sessionId, model, permissionMode, card } = before;
    expect(h.chat('Reader')).toMatchObject({ id, sessionId, model, permissionMode, card, state: 'idle' });
    expect(await items()).toEqual(said);
    await h.cmd({ type: 'send', chatId: id, text: 'go on' });
    await h.waitFor(() => h.turns.some((t) => t.prompt.includes('go on') && t.result), 'its next turn');
    expect(h.local.started.at(-1)!.options.resumeSessionId).toBe(sessionId);
    fs.rmSync(home, { recursive: true, force: true });
  });
});

describe('account models', () => {
  it('one label per model id across accounts, and the context window a turn reports fills the model', async () => {
    h = await startHarness();
    h.claude.probeModel = (account, id) => ({ label: account.configDir ? `${id} 5.5` : id, contextWindow: null });
    await h.engine.probeAccounts();
    const sonnet = (name: string) => h.account(name).models.find((m) => m.id === 'sonnet')!;
    expect([sonnet('Claude Work').label, sonnet('Claude Personal').label]).toEqual(['sonnet 5.5', 'sonnet 5.5']);
    expect(sonnet('Claude Work').contextWindow).toBeNull();
    await h.setup({ Chat: 'Claude Work' });
    h.claude.turnUsage = { contextWindow: 200_000 };
    await h.cmd({ type: 'send', chatId: h.chat('Chat').id, text: 'go' });
    await h.waitFor(() => sonnet('Claude Work').contextWindow === 200_000, 'context window filled');
    expect(sonnet('Claude Personal').contextWindow).toBeNull(); // another account, not known there yet
  });

  it('each account shows as soon as its own probe ends', async () => {
    h = await startHarness();
    const slow = gate();
    h.gemini.probeGate = slow.promise;
    const before = h.events.length;
    const probing = h.engine.probeAccounts();
    const shown = () => h.events.slice(before).flatMap((e) => (e.type === 'account' ? [e.account.name] : []));
    await h.waitFor(() => shown().includes('Claude Work') && shown().includes('Claude Personal'), 'Claude accounts shown');
    expect(shown()).not.toContain('Gemini');
    slow.open();
    await probing;
    expect(shown()).toContain('Gemini');
  });

  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
  });

  const select = (id: string, currentValue: string, values: string[]) => ({
    id,
    name: id,
    type: 'select',
    currentValue,
    options: values.map((value) => ({ value, name: value })),
  });
  const claudeTurn = (text: string) => [
    { echo: true },
    { out: { type: 'assistant', message: { model: 'claude-sonnet-5-5', content: [{ type: 'text', text }] } } },
    { out: { type: 'result', subtype: 'success', is_error: false, result: text, usage: {}, total_cost_usd: 0 } },
  ];
  const agyTurn = (text: string) => [
    { update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text } } },
    { respond: { stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1 } } },
  ];
  const agyModelsOutput =
    'Fetching available models...\n' +
    'gemini-4-neon-high\tGemini 4 Neon (High)\n' +
    'gemini-4-neon-low\tGemini 4 Neon (Low)\n' +
    'gemini-pro-orchestrator\tOrchestrator (Carbon)\n';
  const agyConfig = [
    select('model', 'gemini-pro-orchestrator', ['gemini-4-neon', 'gemini-pro-orchestrator']),
    select('thought_level', 'low', ['low', 'high']),
    select('mode', 'auto', ['default', 'auto']),
  ];
  const claudeInit = {
    account: { email: 'claude@example.com', subscriptionType: 'max', organization: 'Test Org', tokenSource: 'oauth' },
    models: [
      { value: 'sonnet', displayName: 'Sonnet', description: 'Sonnet 5.5 · Most efficient', supportedEffortLevels: ['low', 'medium', 'high'] },
      { value: 'haiku', displayName: 'Haiku', description: 'Haiku 4.5 · Fastest', supportsEffort: false },
    ],
  };

  async function startRealEngine(opts: { claudeBody: Record<string, unknown>; geminiBody: Record<string, unknown>; geminiModelsBody?: Record<string, unknown> }) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-rules-models-'));
    let server: Awaited<ReturnType<typeof startServer>> | undefined;
    let engine: Engine | undefined;
    let store: Store | undefined;
    cleanups.push(async () => {
      await engine?.shutdown();
      await server?.close();
      store?.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    });
    const gitRoot = path.join(dataDir, 'git');
    fs.mkdirSync(gitRoot, { recursive: true });
    const { repo } = makeRepo(gitRoot);
    const claudeSc = scenario(dataDir, opts.claudeBody);
    const geminiSc = scenario(dataDir, { sessionId: 'gem-1', configOptions: agyConfig, brain: geminiBrainDir({ configDir: null }, dataDir), ...opts.geminiBody });
    const agyWrapper = path.join(dataDir, 'agy-wrapper.mjs');
    fs.writeFileSync(
      agyWrapper,
      `import fs from 'node:fs';\nimport path from 'node:path';\nimport { pathToFileURL } from 'node:url';\nconst [fakeAgy, scFile] = process.argv.slice(2);\nconst sc = JSON.parse(fs.readFileSync(scFile, 'utf8'));\nconst copy = path.join(path.dirname(scFile), \`sc-\${process.pid}.json\`);\nfs.writeFileSync(copy, JSON.stringify({ ...sc, sessionId: \`gem-\${process.pid}\` }));\nprocess.argv.splice(2, 2, copy);\nawait import(pathToFileURL(fakeAgy).href);\n`,
    );
    const claude = createClaudeAdapter({
      command: process.execPath,
      commandArgs: [FAKE_CLAUDE, claudeSc.file],
      home: dataDir,
      configDir: path.join(dataDir, 'claude-cfg'),
    });
    const gemini = createGeminiAdapter({
      command: process.execPath,
      commandArgs: [agyWrapper, FAKE_AGY, geminiSc.file],
      home: dataDir,
      configDir: path.join(dataDir, 'gemini-cfg'),
    });
    store = new Store(dataDir);
    engine = new Engine({
      store,
      adapters: { claude, gemini },
      accounts: [
        { name: 'Claude', provider: 'claude', configDir: null, look: { color: 'blue', icon: 'briefcase' } },
        { name: 'Gemini', provider: 'gemini', configDir: null, look: { color: 'green', icon: 'star' } },
      ],
      worktreesDir: path.join(dataDir, 'worktrees'),
      home: dataDir,
      processes: async () => [], // no chats of other terminals here
      imagesDir: path.join(dataDir, 'images'),
    });
    server = await startServer({ engine, token: randomUUID(), allowedOrigins: [] });
    engine.setMcpBase(`http://127.0.0.1:${server.port}`);
    const liveEngine = engine;
    const cmd = async <T = unknown>(body: WindowCommandBody) => (await liveEngine.handleCommand({ id: randomUUID(), ...body } as never)) as T;
    await cmd({ type: 'set_own_screen', provider: 'claude', on: false });
    await cmd({ type: 'set_own_screen', provider: 'gemini', on: false });
    const project = await cmd<{ id: string }>({ type: 'create_project', name: 'Demo', repoPath: repo, baseBranch: 'main' });
    await liveEngine.handleCommand({ id: 't', type: 'trust_project', projectId: project.id, on: true }, {} as never);
    const account = (name: string) => liveEngine.snapshot().accounts.find((a) => a.name === name)!;
    const chat = (id: string) => liveEngine.snapshot().chats.find((c) => c.id === id)!;
    const waitFor = async <T>(fn: () => T | undefined | null | false, what: string | (() => string), timeoutMs = 45_000): Promise<T> => {
      const until = Date.now() + timeoutMs;
      for (;;) {
        const v = fn();
        if (v) return v;
        if (Date.now() > until) throw new Error(`Timed out waiting for ${typeof what === 'function' ? what() : what}`);
        await new Promise((r) => setTimeout(r, 10));
      }
    };
    const claudeStarts = () => claudeSc.records().filter((r) => r.kind === 'start' && Array.isArray(r.args) && r.args.includes('--permission-prompt-tool'));
    const agyConfigSets = () => geminiSc.records().filter((r) => r.kind === 'request' && r.method === 'session/set_config_option').map((r) => [r.params.configId, r.params.value]);
    const argOf = (args: string[], flag: string): string | null => {
      const idx = args.indexOf(flag);
      return idx >= 0 ? (args[idx + 1] ?? null) : null;
    };
    const transcriptOf = async (chatId: string) =>
      (await cmd<{ item: TranscriptItem }[]>({ type: 'get_transcript', chatId, afterSeq: 0 })).map((e) => e.item);
    return { engine, claude, gemini, cmd, project, account, chat, waitFor, claudeStarts, agyConfigSets, argOf, transcriptOf, claudeSc, geminiSc };
  }

  it('opens Claude and Gemini chats cleanly before slow model probes finish', async () => {
    const t = await startRealEngine({
      claudeBody: {
        authStatus: { loggedIn: true, email: 'claude@example.com', subscriptionType: 'max', orgName: 'Test Org' },
        init: claudeInit,
        turns: [claudeTurn('claude ok')],
      },
      geminiBody: {
        loginStatus: 'Signed in as gem@example.com',
        modelsOutput: agyModelsOutput,
        turns: [agyTurn('gemini ok')],
      },
    });
    const slow = gate();
    const realClaudeProbe = t.claude.probe.bind(t.claude);
    t.claude.probe = async (account, opts) => {
      await slow.promise;
      return realClaudeProbe(account, opts);
    };
    const realGeminiProbe = t.gemini.probe.bind(t.gemini);
    t.gemini.probe = async (account, opts) => {
      await slow.promise;
      return realGeminiProbe(account, opts);
    };

    await t.cmd({
      type: 'set_rules',
      rules: rules({ scope: { level: 'app' }, defaults: { accountId: null, model: 'sonnet', effort: 'max' } }),
    });

    const probing = t.engine.probeAccounts();
    expect(t.account('Claude').models).toEqual([]);
    expect(t.account('Gemini').models).toEqual([]);

    const claudeChat = await t.cmd<Chat>({
      type: 'open_chat',
      projectId: t.project.id,
      taskId: null,
      parentId: null,
      name: 'ClaudeFirst',
      accountId: t.account('Claude').id,
      model: 'default',
      effort: 'max',
      permissionMode: 'auto',
      firstMessage: 'hi claude',
    });
    const geminiChat = await t.cmd<Chat>({
      type: 'open_chat',
      projectId: t.project.id,
      taskId: null,
      parentId: null,
      name: 'GeminiFirst',
      accountId: t.account('Gemini').id,
      model: 'default',
      effort: 'max',
      permissionMode: 'auto',
      firstMessage: 'hi gemini',
    });
    t.engine.toolOpenChat(claudeChat.id, { name: 'GemByTool', account: 'Gemini', purpose: 'check', reason: 'test' });
    const gemByTool = t.engine.snapshot().chats.find((c) => c.name === 'GemByTool')!;

    slow.open();
    await probing;

    await t.waitFor(
      () =>
        t.chat(claudeChat.id).state === 'finished_unread' &&
        t.chat(geminiChat.id).state === 'finished_unread' &&
        !['starting', 'working'].includes(t.chat(gemByTool.id).state),
      () => `all chats started and turns settled (${JSON.stringify([claudeChat.id, geminiChat.id, gemByTool.id].map((id) => ({ name: t.chat(id).name, state: t.chat(id).state, model: t.chat(id).model, effort: t.chat(id).effort })))})`,
    );
    const claudeItems = await t.transcriptOf(claudeChat.id);
    const geminiItems = await t.transcriptOf(geminiChat.id);
    const gemByToolItems = await t.transcriptOf(gemByTool.id);
    const claudeText = claudeItems.filter((i) => i.type === 'assistant_text').map((i) => i.text);
    const geminiText = geminiItems.filter((i) => i.type === 'assistant_text').map((i) => i.text);
    const summary = [
      { id: claudeChat.id, items: claudeItems },
      { id: geminiChat.id, items: geminiItems },
      { id: gemByTool.id, items: gemByToolItems },
    ].map(({ id, items }) => {
      const c = t.chat(id);
      return { name: c.name, state: c.state, model: c.model, effort: c.effort, errors: items.filter((i) => i.type === 'error').map((i) => i.text) };
    });

    expect(summary.filter((s) => s.state === 'crashed'), JSON.stringify(summary)).toEqual([]);
    expect(summary.flatMap((s) => s.errors), JSON.stringify(summary)).toEqual([]);
    expect(claudeText).toContain('claude ok');
    expect(geminiText).toContain('gemini ok');

    const claudeArgs = t.claudeStarts()[0]!.args as string[];
    expect(t.argOf(claudeArgs, '--model')).toBe('sonnet');
    expect(t.argOf(claudeArgs, '--effort')).toBe('high');

    expect(t.chat(geminiChat.id)).toMatchObject({ model: 'gemini-4-neon', effort: 'high' });
    expect(t.chat(gemByTool.id)).toMatchObject({ model: 'gemini-4-neon', effort: 'high' });
    const agySets = t.agyConfigSets();
    expect(agySets.filter(([id]) => id === 'model')).toEqual([
      ['model', 'gemini-4-neon'],
      ['model', 'gemini-4-neon'],
    ]);
    expect(agySets.filter(([id]) => id === 'thought_level')).toEqual([
      ['thought_level', 'high'],
      ['thought_level', 'high'],
    ]);
  });

  it('drops unsupported efforts, ignores cross-provider defaults before probe, and handles empty model lists', async () => {
    // Part 1: known models that offer no effort levels (haiku, gemini-pro-orchestrator) drop effort: 'high'.
    const t1 = await startRealEngine({
      claudeBody: {
        authStatus: { loggedIn: true, email: 'claude@example.com', subscriptionType: 'max', orgName: 'Test Org' },
        init: claudeInit,
        turns: [claudeTurn('claude ok')],
      },
      geminiBody: {
        loginStatus: 'Signed in as gem@example.com',
        modelsOutput: agyModelsOutput,
        turns: [agyTurn('gemini ok')],
      },
    });
    await t1.engine.probeAccounts();
    const lead = await t1.cmd<Chat>({
      type: 'open_chat',
      projectId: t1.project.id,
      taskId: null,
      parentId: null,
      name: 'Lead',
      accountId: t1.account('Claude').id,
      model: 'sonnet',
      effort: 'high',
      permissionMode: 'auto',
      firstMessage: null,
    });
    t1.engine.toolOpenChat(lead.id, { name: 'HaikuNoEffort', account: 'Claude', model: 'haiku', effort: 'high' as Effort, purpose: 'quick', reason: 'test' });
    t1.engine.toolOpenChat(lead.id, { name: 'OrchNoEffort', account: 'Gemini', model: 'gemini-pro-orchestrator', effort: 'high' as Effort, purpose: 'quick', reason: 'test' });
    const opusReply = t1.engine.toolOpenChat(lead.id, { name: 'OpusUnlisted', account: 'Claude', model: 'opus', effort: 'high' as Effort, purpose: 'deep', reason: 'test' });
    const crossReply = t1.engine.toolOpenChat(lead.id, { name: 'GemCrossModel', account: 'Gemini', model: 'sonnet', purpose: 'check', reason: 'test' });
    const haikuChat = t1.engine.snapshot().chats.find((c) => c.name === 'HaikuNoEffort')!;
    const orchChat = t1.engine.snapshot().chats.find((c) => c.name === 'OrchNoEffort')!;
    const opusChat = t1.engine.snapshot().chats.find((c) => c.name === 'OpusUnlisted')!;
    const crossChat = t1.engine.snapshot().chats.find((c) => c.name === 'GemCrossModel')!;
    await t1.waitFor(
      () => [haikuChat.id, orchChat.id, opusChat.id, crossChat.id].every((id) => t1.chat(id).state === 'idle'),
      'part 1 chats idle',
    );
    expect(t1.chat(haikuChat.id).effort).toBeNull();
    expect(t1.chat(orchChat.id)).toMatchObject({ model: 'gemini-pro-orchestrator', effort: null });
    expect(t1.chat(opusChat.id)).toMatchObject({ model: 'opus', effort: 'high' });
    expect(opusReply.text).not.toContain('was used');
    expect(t1.chat(crossChat.id).model).toBe('gemini-4-neon');
    expect(crossReply.text).toContain('sonnet');
    expect(crossReply.text).toContain('gemini-4-neon');
    const haikuStart = t1.claudeStarts().find((s) => t1.argOf(s.args as string[], '--model') === 'haiku')!;
    expect(t1.argOf(haikuStart.args as string[], '--effort')).toBeNull();
    expect(t1.agyConfigSets().some(([id]) => id === 'thought_level')).toBe(false);

    // Part 2: cross-provider default model while Claude probe is still pending, and Gemini probe returning models: [].
    const t2 = await startRealEngine({
      claudeBody: {
        authStatus: { loggedIn: true, email: 'claude@example.com', subscriptionType: 'max', orgName: 'Test Org' },
        init: claudeInit,
        turns: [claudeTurn('claude ok')],
      },
      geminiBody: {
        loginStatus: 'Signed in as gem@example.com',
        modelsFail: 'temporarily unavailable',
        turns: [agyTurn('gemini ok')],
      },
    });
    const slowClaude = gate();
    const realClaudeProbe = t2.claude.probe.bind(t2.claude);
    t2.claude.probe = async (account, opts) => {
      await slowClaude.promise;
      return realClaudeProbe(account, opts);
    };
    await t2.cmd({
      type: 'set_rules',
      rules: rules({ scope: { level: 'app' }, defaults: { accountId: null, model: 'gemini-4-neon', effort: 'high' } }),
    });
    const probing = t2.engine.probeAccounts();
    await t2.waitFor(() => t2.account('Gemini').signedIn === true, 'Gemini probe finished with empty models');
    expect(t2.account('Gemini').models).toEqual([]);
    expect(t2.account('Claude').models).toEqual([]);

    const claudeLead = await t2.cmd<Chat>({
      type: 'open_chat',
      projectId: t2.project.id,
      taskId: null,
      parentId: null,
      name: 'ClaudeLead',
      accountId: t2.account('Claude').id,
      model: 'default',
      effort: null,
      permissionMode: 'auto',
      firstMessage: null,
    });
    t2.engine.toolOpenChat(claudeLead.id, { name: 'ClaudeByTool', account: 'Claude', purpose: 'check', reason: 'test' });
    const claudeByTool = t2.engine.snapshot().chats.find((c) => c.name === 'ClaudeByTool')!;
    const gemEmpty = await t2.cmd<Chat>({
      type: 'open_chat',
      projectId: t2.project.id,
      taskId: null,
      parentId: null,
      name: 'GemEmptyModels',
      accountId: t2.account('Gemini').id,
      model: 'default',
      effort: 'high',
      permissionMode: 'auto',
      firstMessage: 'hi gemini',
    });
    slowClaude.open();
    await probing;
    await t2.waitFor(
      () =>
        !['starting', 'working'].includes(t2.chat(claudeLead.id).state) &&
        !['starting', 'working'].includes(t2.chat(claudeByTool.id).state) &&
        t2.chat(gemEmpty.id).state === 'finished_unread' &&
        t2.claudeStarts().length >= 2,
      'part 2 chats settled',
    );
    expect(t2.chat(claudeLead.id).model).toBe('sonnet');
    expect(t2.chat(claudeByTool.id).model).toBe('sonnet');
    const t2ClaudeModels = t2.claudeStarts().map((s) => t2.argOf(s.args as string[], '--model'));
    expect(t2ClaudeModels.length).toBeGreaterThanOrEqual(2);
    expect(t2ClaudeModels.every((m) => m === 'sonnet')).toBe(true);
    expect(t2.chat(gemEmpty.id).state).not.toBe('crashed');
    expect(t2.chat(gemEmpty.id).effort).toBeNull();
    expect(t2.agyConfigSets().some(([id]) => id === 'model' || id === 'thought_level')).toBe(false);
    expect((await t2.transcriptOf(gemEmpty.id)).filter((i) => i.type === 'assistant_text').map((i) => i.text)).toContain('gemini ok');
  });
});

describe('moving a chat to another account', () => {
  const TWO_CLAUDES = [
    { name: 'Claude Work', provider: 'claude' as const, configDir: null, look: { color: 'blue' as const, icon: 'briefcase' as const } },
    { name: 'Claude Personal', provider: 'claude' as const, configDir: '~/.claude-personal', look: { color: 'orange' as const, icon: 'person' as const } },
  ];
  const writeClaudeTranscript = (home: string, configDir: string | null, cwd: string, sessionId: string, content = '{"type":"user","message":{"role":"user","content":"hi"}}\n') => {
    const dir = path.join(claudeConfigRoot({ configDir }, home), 'projects', encodeClaudeFolder(cwd));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${sessionId}.jsonl`);
    fs.writeFileSync(file, content);
    return file;
  };

  it('Claude to Claude stages a fork copy, suppresses the screen-switch note, deletes only the staged copy on fork, and survives restart', async () => {
    h = await startHarness({
      accounts: [
        { name: 'Claude Work', provider: 'claude', configDir: null, look: { color: 'blue', icon: 'briefcase' } },
        { name: 'Claude Personal', provider: 'claude', configDir: '~/.claude-personal', look: { color: 'orange', icon: 'person' } },
        { name: 'Gemini', provider: 'gemini', configDir: null, look: { color: 'green', icon: 'star' } },
      ],
    });
    await h.setup({ Chat: 'Claude Work' });
    await h.cmd({ type: 'send', chatId: h.chat('Chat').id, text: 'first turn' });
    const oldSessionId = await h.waitFor(() => (h.chat('Chat').lastTurnAt ? h.chat('Chat').sessionId : null), 'first turn done');
    const chatId = h.chat('Chat').id;
    const srcFile = writeClaudeTranscript(h.dataDir, null, h.chat('Chat').cwd, oldSessionId);

    const moved = await h.cmd<Chat>({ type: 'move_chat_account', chatId, accountId: h.account('Claude Personal').id });
    expect(moved.accountId).toBe(h.account('Claude Personal').id);
    expect(moved.sessionId).toBeNull();
    expect(moved.commands).toEqual([]);
    expect(moved.warmUntil).toBeNull();
    expect(moved.moved).toMatchObject({ fromAccountId: h.account('Claude Work').id, why: 'user', mode: 'fork' });

    const stagedFile = path.join(claudeConfigRoot({ configDir: '~/.claude-personal' }, h.dataDir), 'projects', encodeClaudeFolder(moved.cwd), `${oldSessionId}.jsonl`);
    expect(fs.existsSync(stagedFile)).toBe(true);
    expect(fs.existsSync(srcFile)).toBe(true);

    // Persisted in chat_handoff: survives an engine restart before the next turn.
    const dataDir = h.dataDir;
    await h.close(true);
    const checkStore = new Store(dataDir);
    expect(checkStore.handoff(chatId)?.fork?.stagedPath).toBe(stagedFile);
    checkStore.close();

    h = await startHarness({
      dataDir,
      accounts: [
        { name: 'Claude Work', provider: 'claude', configDir: null, look: { color: 'blue', icon: 'briefcase' } },
        { name: 'Claude Personal', provider: 'claude', configDir: '~/.claude-personal', look: { color: 'orange', icon: 'person' } },
        { name: 'Gemini', provider: 'gemini', configDir: null, look: { color: 'green', icon: 'star' } },
      ],
    });
    await h.cmd({ type: 'send', chatId, text: 'after move' });
    const newSessionId = await h.waitFor(() => h.chat('Chat').sessionId, 'forked session id');
    expect(newSessionId).not.toBe(oldSessionId);
    const startOpts = h.claude.started.at(-1)!.options;
    expect(startOpts.resumeSessionId).toBe(oldSessionId);
    expect(startOpts.forkSession).toBe(true);
    // Wait for turn end so the forked .jsonl is written and the staged copy is cleaned up.
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Chat' && t.prompt.includes('after move') && t.result), 'forked turn done');
    // Staged copy was deleted once the forked .jsonl existed; source was never touched.
    expect(fs.existsSync(stagedFile)).toBe(false);
    expect(fs.existsSync(srcFile)).toBe(true);
    const notes = (await h.cmd<{ item: { type: string; text?: string } }[]>({ type: 'get_transcript', chatId, afterSeq: 0 }))
      .filter((e) => e.item.type === 'note')
      .map((e) => e.item.text);
    expect(notes.some((t) => t?.includes('Moved from Claude Work to Claude Personal') && t.includes('Session copied.') && t.includes('Now on '))).toBe(true);
    expect(notes.some((t) => t?.includes('You went to another session on its screen'))).toBe(false);
  });

  it('a forked chat killed before its new .jsonl is on disk forks again, and cleans up staged copy across restart', async () => {
    const accounts = [
      { name: 'Claude Work', provider: 'claude' as const, configDir: null, look: { color: 'blue' as const, icon: 'briefcase' as const } },
      { name: 'Claude Personal', provider: 'claude' as const, configDir: '~/.claude-personal', look: { color: 'orange' as const, icon: 'person' as const } },
    ];
    h = await startHarness({ accounts });
    await h.setup({ Chat: 'Claude Work' });
    const chatId = h.chat('Chat').id;
    h.claude.turnUsage = { costUsd: 0.02988, sessionCostUsd: 0.02988 };
    await h.cmd({ type: 'send', chatId, text: 'first' });
    const oldSessionId = await h.waitFor(() => (h.chat('Chat').lastTurnAt ? h.chat('Chat').sessionId : null), 'first turn');
    writeClaudeTranscript(h.dataDir, null, h.chat('Chat').cwd, oldSessionId);

    await h.cmd({ type: 'move_chat_account', chatId, accountId: h.account('Claude Personal').id });
    const stagedFile = path.join(claudeConfigRoot({ configDir: '~/.claude-personal' }, h.dataDir), 'projects', encodeClaudeFolder(h.chat('Chat').cwd), `${oldSessionId}.jsonl`);
    expect(fs.existsSync(stagedFile)).toBe(true);

    // Hold the first forked turn AFTER the session event and BEFORE turn_end writes the new .jsonl.
    const hold = gate();
    h.scripts.set('Chat', async () => {
      await hold.promise;
      return 'never';
    });
    await h.cmd({ type: 'send', chatId, text: 'second' });
    const killedSessionId = await h.waitFor(() => h.chat('Chat').sessionId, 'fork session event');
    expect(killedSessionId).not.toBe(oldSessionId);
    // Fault 2: forked start must receive the source session's stored cost total.
    expect(h.claude.started.at(-1)!.options.sessionCostUsd).toBe(0.02988);
    // Fault 1: new .jsonl is not on disk yet, so staged copy must still exist.
    expect(fs.existsSync(stagedFile)).toBe(true);

    // Hard kill before the CLI writes the new .jsonl.
    h.proc('Chat').emit({ type: 'exit', code: null, signal: 'SIGKILL', error: 'killed' });
    await h.waitFor(() => h.chat('Chat').state === 'crashed', 'crashed');
    expect(fs.existsSync(stagedFile)).toBe(true);

    // Next start must fork again from oldSessionId instead of resuming the nonexistent killedSessionId.
    h.scripts.set('Chat', () => 'recovered');
    await h.cmd({ type: 'send', chatId, text: 'try again' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Chat' && t.result === 'recovered'), 'recovered turn');
    const retryOpts = h.claude.started.at(-1)!.options;
    expect(retryOpts.resumeSessionId).toBe(oldSessionId);
    expect(retryOpts.forkSession).toBe(true);
    expect(retryOpts.sessionCostUsd).toBe(0.02988);
    // Now the new .jsonl IS on disk, so the staged copy is gone.
    expect(fs.existsSync(stagedFile)).toBe(false);

    // Also verify cleanup across an app restart when the new .jsonl appears on disk while closed.
    const latestSid = h.chat('Chat').sessionId!;
    await h.cmd({ type: 'move_chat_account', chatId, accountId: h.account('Claude Work').id });
    const stagedBack = path.join(claudeConfigRoot({ configDir: null }, h.dataDir), 'projects', encodeClaudeFolder(h.chat('Chat').cwd), `${latestSid}.jsonl`);
    expect(fs.existsSync(stagedBack)).toBe(true);
    const hold2 = gate();
    h.scripts.set('Chat', async () => {
      await hold2.promise;
      return 'later';
    });
    await h.cmd({ type: 'send', chatId, text: 'closing mid-fork' });
    const midSid = await h.waitFor(() => h.chat('Chat').sessionId, 'second fork session event');
    const dataDir = h.dataDir;
    await h.close(true);
    // CLI wrote the new .jsonl while ending cleanly; next engine startup cleans up stagedBack.
    writeClaudeTranscript(dataDir, null, h.repo, midSid);
    h = await startHarness({ dataDir, accounts });
    expect(fs.existsSync(stagedBack)).toBe(false);
  });

  it('cross-provider move injects the handover brief once on success, keeps it on failure, and falls back when fork target already exists', async () => {
    h = await startHarness({
      accounts: [
        { name: 'Claude Work', provider: 'claude', configDir: null, look: { color: 'blue', icon: 'briefcase' } },
        { name: 'Claude Personal', provider: 'claude', configDir: '~/.claude-personal', look: { color: 'orange', icon: 'person' } },
        { name: 'Gemini', provider: 'gemini', configDir: null, look: { color: 'green', icon: 'star' } },
      ],
    });
    await h.setup({ Chat: 'Claude Work' });
    const chatId = h.chat('Chat').id;
    await h.cmd({ type: 'send', chatId, text: 'remember the token bug' });
    const sid = await h.waitFor(() => (h.chat('Chat').lastTurnAt ? h.chat('Chat').sessionId : null), 'first turn');
    const srcFile = writeClaudeTranscript(h.dataDir, null, h.chat('Chat').cwd, sid);

    // Pre-existing file at destination: prepareFork refuses to overwrite and falls back to brief without deleting it.
    const existingDst = writeClaudeTranscript(h.dataDir, '~/.claude-personal', h.chat('Chat').cwd, sid, 'do not touch\n');
    const fallback = await h.cmd<Chat>({ type: 'move_chat_account', chatId, accountId: h.account('Claude Personal').id });
    expect(fallback.moved?.mode).toBe('brief');
    expect(fs.readFileSync(existingDst, 'utf8')).toBe('do not touch\n');

    // Move to Gemini: cross-provider brief with factual summary, cleared only after the model takes up the turn.
    const moved = await h.cmd<Chat>({ type: 'move_chat_account', chatId, accountId: h.account('Gemini').id });
    expect(moved.accountId).toBe(h.account('Gemini').id);
    expect(moved.contextTokens).toBeNull();
    expect(moved.imageInput).toBeNull();
    expect(moved.moved).toMatchObject({ fromAccountId: h.account('Claude Personal').id, why: 'user', mode: 'brief' });

    // A turn that fails before works keeps the brief for the retry.
    h.gemini.silent = true;
    h.scripts.set('Chat', (_p, ctx) => {
      ctx.emit({ type: 'item', item: { type: 'error', text: 'transient error' } });
      return '';
    });
    await h.cmd({ type: 'send', chatId, text: 'try 1' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Chat' && t.prompt.includes('try 1') && t.result !== null), 'failed turn');
    expect(h.turns.at(-1)!.prompt).toContain('Summary made by Flockwork');
    expect(h.turns.at(-1)!.prompt).toContain('remember the token bug');

    // Next turn succeeds: brief is delivered and then cleared so the following turn does not repeat it.
    h.gemini.silent = false;
    h.scripts.set('Chat', () => 'ok');
    await h.cmd({ type: 'send', chatId, text: 'try 2' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Chat' && t.prompt.includes('try 2') && t.result === 'ok'), 'second turn');
    expect(h.turns.at(-1)!.prompt).toContain('Summary made by Flockwork');

    await h.cmd({ type: 'send', chatId, text: 'try 3' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Chat' && t.prompt.includes('try 3') && t.result === 'ok'), 'third turn');
    expect(h.turns.at(-1)!.prompt).not.toContain('Summary made by Flockwork');
    expect(fs.existsSync(srcFile)).toBe(true);
    expect(fs.readFileSync(existingDst, 'utf8')).toBe('do not touch\n');
  });

  it('guards in-turn, rules and openElsewhere; allows starting, stopped and account_limit chats; cleans up staged copy on move back', async () => {
    h = await startHarness({
      accounts: [
        { name: 'Claude Work', provider: 'claude', configDir: null, look: { color: 'blue', icon: 'briefcase' } },
        { name: 'Claude Personal', provider: 'claude', configDir: '~/.claude-personal', look: { color: 'orange', icon: 'person' } },
        { name: 'Gemini', provider: 'gemini', configDir: null, look: { color: 'green', icon: 'star' } },
      ],
    });
    const { projectId } = await h.setup({ Chat: 'Claude Work' });
    const chatId = h.chat('Chat').id;

    // Refuses during an active turn, including while a question to the user is open.
    const hold = gate();
    h.scripts.set('Chat', async (_p, ctx) => {
      ctx.emit({
        type: 'item',
        item: { type: 'question', requestId: 'q1', questions: [{ question: 'Pick one?', header: 'Q', options: [{ label: 'A', description: '' }], multiSelect: false }] },
      });
      await hold.promise;
      return 'done';
    });
    await h.cmd({ type: 'send', chatId, text: 'busy' });
    await h.waitFor(() => h.chat('Chat').state === 'asked_you', 'question open');
    await expect(h.cmd({ type: 'move_chat_account', chatId, accountId: h.account('Claude Personal').id })).rejects.toThrow('Wait for its turn to end');
    hold.open();
    await h.waitFor(() => h.chat('Chat').state === 'finished_unread', 'turn ended');

    // Refuses when target account is disallowed by project rules.
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'project', projectId }, allowedProviders: ['claude'] }) });
    await expect(h.cmd({ type: 'move_chat_account', chatId, accountId: h.account('Gemini').id })).rejects.toThrow('project rules allow only claude');

    // Moving a chat at account_limit clears the limit and preserves open needs.
    h.scripts.set('Chat', (_p, ctx) => {
      ctx.emit({ type: 'account_limit', resetsAt: '2099-01-01T00:00:00Z' });
      return '';
    });
    await h.cmd({ type: 'send', chatId, text: 'hit limit' });
    await h.waitFor(() => h.chat('Chat').state === 'account_limit', 'hit limit');
    await h.engine.toolNeedUser(chatId, { what: 'Sign in on staging' });
    const rescued = await h.cmd<Chat>({ type: 'move_chat_account', chatId, accountId: h.account('Claude Personal').id });
    expect(rescued.state).toBe('finished_unread');
    expect(rescued.limitResetsAt).toBeNull();
    expect(rescued.needs).toMatchObject([{ what: 'Sign in on staging' }]);
    // Move back to Claude Work for the stopped / staged-cleanup check.
    h.scripts.set('Chat', () => 'ok');
    await h.cmd({ type: 'send', chatId, text: 'fresh turn' });
    await h.waitFor(() => h.chat('Chat').sessionId, 'new session on personal');
    await h.cmd({ type: 'move_chat_account', chatId, accountId: h.account('Claude Work').id });
    await h.cmd({ type: 'send', chatId, text: 'back on work' });
    await h.waitFor(() => h.chat('Chat').sessionId, 'session on work');

    // Refuses when open elsewhere.
    h.claude.existing = [
      { accountId: h.account('Claude Work').id, sessionId: 'ext-open', cwd: h.repo, title: 'Open', model: 'sonnet', lastUsedAt: '2026-12-20T10:00:00Z', openElsewhere: true },
    ];
    const openExt = await h.cmd<Chat>({ type: 'continue_chat', projectId, taskId: null, accountId: h.account('Claude Work').id, sessionId: 'ext-open' });
    await expect(h.cmd({ type: 'move_chat_account', chatId: openExt.id, accountId: h.account('Claude Personal').id })).rejects.toThrow('open elsewhere');

    // Allows moving a stopped chat and keeps it stopped; moving away and back before any turn restores the original sessionId and deletes staged copy.
    const sid = h.chat('Chat').sessionId!;
    writeClaudeTranscript(h.dataDir, null, h.chat('Chat').cwd, sid);
    await h.cmd({ type: 'stop_chat', chatId });
    const toPersonal = await h.cmd<Chat>({ type: 'move_chat_account', chatId, accountId: h.account('Claude Personal').id });
    expect(toPersonal.state).toBe('stopped');
    const staged = path.join(claudeConfigRoot({ configDir: '~/.claude-personal' }, h.dataDir), 'projects', encodeClaudeFolder(toPersonal.cwd), `${sid}.jsonl`);
    expect(fs.existsSync(staged)).toBe(true);
    const backToWork = await h.cmd<Chat>({ type: 'move_chat_account', chatId, accountId: h.account('Claude Work').id });
    expect(backToWork.state).toBe('stopped');
    expect(backToWork.sessionId).toBe(sid);
    expect(fs.existsSync(staged)).toBe(false);

    // Allows moving a chat whose CLI is still starting (detaches old start and starts on the new account for queued work).
    const slow = gate();
    h.claude.startGate = slow.promise;
    const starter = await h.cmd<Chat>({
      type: 'open_chat',
      projectId,
      taskId: null,
      parentId: null,
      name: 'Starter',
      accountId: h.account('Claude Work').id,
      model: 'sonnet',
      effort: null,
      permissionMode: 'auto',
      firstMessage: 'hello after start',
    });
    expect(h.chat('Starter').state).toBe('starting');
    const moving = h.cmd<Chat>({ type: 'move_chat_account', chatId: starter.id, accountId: h.account('Claude Personal').id });
    h.claude.startGate = null;
    slow.open();
    const movedStarter = await moving;
    expect(movedStarter.accountId).toBe(h.account('Claude Personal').id);
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Starter' && t.prompt.includes('hello after start') && t.result), 'queued message delivered on new account');
    expect(h.claude.started.at(-1)!.options.account.id).toBe(h.account('Claude Personal').id);
  });

  it('the first turn after a move, with a copied session or a summary, is in the transcript once, and its idle CLI stays', async () => {
    h = await startHarness({ openElsewhereCheckMs: 20, accounts: TWO_CLAUDES });
    await h.setup({ Chat: 'Claude Work' });
    const [work, personal] = ['Claude Work', 'Claude Personal'].map((n) => h.account(n));
    h.claude.skipForkFile = true; // the script writes what the CLI would
    h.claude.onSessionFile = (acc, id, cwd) => findTranscript(claudeConfigRoot(acc, h.dataDir), id, cwd)?.file ?? null;
    let n = 0;
    const file = () => path.join(claudeConfigRoot(h.chat('Chat').accountId === work!.id ? work! : personal!, h.dataDir), 'projects', encodeClaudeFolder(h.chat('Chat').cwd), `${h.chat('Chat').sessionId}.jsonl`);
    h.scripts.set('Chat', (p, ctx) => {
      const prompt = p.split('\n').at(-1)!;
      if (prompt === 'p3' && h.chat('Chat').accountId === personal!.id) {
        fs.rmSync(file()); // nothing to copy: the move makes a summary
        return (ctx.emit({ type: 'account_limit', resetsAt: '2099-01-01T00:00:00Z' }), '');
      }
      const line = (l: object) => `${JSON.stringify({ uuid: `mv-${++n}`, timestamp: new Date().toISOString(), ...l })}\n`;
      fs.mkdirSync(path.dirname(file()), { recursive: true });
      fs.appendFileSync(file(), line({ type: 'user', message: { role: 'user', content: prompt } }) + line({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: `re ${prompt}` }] } }));
      ctx.emit({ type: 'item', item: { type: 'assistant_text', text: `re ${prompt}` } });
      return `re ${prompt}`;
    });
    const chatId = h.chat('Chat').id;
    const turn = async (text: string, mode?: string) => {
      await h.cmd({ type: 'send', chatId, text });
      await h.waitFor(() => h.turns.some((t) => t.result === `re ${text}`) && h.chat('Chat').state === 'finished_unread', text);
      if (mode) expect(h.chat('Chat').moved?.mode).toBe(mode);
      await new Promise((r) => setTimeout(r, 200)); // some looks at the session file
      expect(h.proc('Chat').stopCalls).toBe(0);
    };
    await turn('p1');
    await h.cmd({ type: 'move_chat_account', chatId, accountId: personal!.id });
    await turn('p2', 'fork');
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, handover: { mode: 'order', accounts: [work!.id] } }) });
    await turn('p3', 'brief');
    const said = (await h.cmd<{ item: TranscriptItem }[]>({ type: 'get_transcript', chatId, afterSeq: 0 })).flatMap(({ item }) => (item.type === 'user_text' || item.type === 'assistant_text' ? [item.text] : []));
    expect(said).toEqual(['p1', 're p1', 'p2', 're p2', 'p3', 're p3']);
  });

  it('turning the rule on moves the chats whose work waits at the limit, and says no more than happened', async () => {
    h = await startHarness({ accounts: TWO_CLAUDES });
    await h.setup({ Cut: 'Claude Work', Early: 'Claude Work', Idle: 'Claude Work', Fresh: 'Claude Work' });
    const [work, personal] = ['Claude Work', 'Claude Personal'].map((n) => h.account(n).id);
    const limit = { type: 'account_limit' as const, resetsAt: '2099-01-01T00:00:00Z' };
    for (const name of ['Cut', 'Early']) {
      h.scripts.set(name, (_p, ctx) => {
        if (h.chat(name).accountId !== work) return 'finished';
        if (name === 'Cut') ctx.emit({ type: 'works' });
        return (ctx.emit(limit), '');
      });
    }
    h.claude.silent = true;
    h.proc('Fresh').emit({ type: 'session', sessionId: 'never-used' }); // as a CLI on a screen says before any turn
    h.proc('Idle').emit(limit);
    for (const name of ['Cut', 'Early']) await h.cmd({ type: 'send', chatId: h.chat(name).id, text: `the job of ${name}` });
    await h.waitFor(() => ['Cut', 'Early', 'Idle'].every((n) => h.chat(n).state === 'account_limit') && h.turns.every((t) => t.result !== null), 'all at the limit');

    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, handover: { mode: 'order', accounts: [personal!] } }) });
    const done = (name: string) => h.turns.filter((t) => t.chat === name && t.result === 'finished').map((t) => t.prompt);
    await h.waitFor(() => done('Cut').length && done('Early').length, 'both go on');
    expect(done('Cut')).toEqual([expect.stringContaining('Continue from where you left off without repeating work you already finished')]);
    expect(done('Early')).toEqual([expect.stringMatching(/the job of Early$/)]);
    expect(h.turns).toHaveLength(4);
    expect(h.chat('Idle')).toMatchObject({ state: 'account_limit', accountId: work });

    // Never had a turn: no session to copy, and nothing to sum up.
    h.scripts.set('Fresh', () => 'finished');
    await h.cmd({ type: 'send', chatId: h.chat('Fresh').id, text: 'your first job' });
    await h.waitFor(() => done('Fresh').length, 'the fresh one');
    const notes = (await h.cmd<{ item: TranscriptItem }[]>({ type: 'get_transcript', chatId: h.chat('Fresh').id, afterSeq: 0 })).flatMap(({ item }) => (item.type === 'note' ? [item.text] : []));
    expect(notes[0]).toMatch(/^Moved from Claude Work to Claude Personal \(Claude Work hit its limit\)\. Now on [^.]*5\.5\.$/);
    expect(h.events.find((e) => e.type === 'notify' && e.chatId === h.chat('Fresh').id)).toMatchObject({ body: 'Claude Work hit its limit. Continuing there.' });
  });

  describe('work that waits at a limit goes on by itself', () => {
    const NAMES = ['Claude Work', 'Claude Personal'] as const;
    const at = (name: string) => h.engine.snapshot().accounts.find((a) => a.id === h.chat(name).accountId)!.name;
    const turnsOf = (name: string) => h.turns.filter((t) => t.chat === name);
    const doneBy = (name: string) => turnsOf(name).filter((t) => t.result?.startsWith('done')).map((t) => `${t.result!.slice(8)}: ${t.prompt}`);
    const told = () => h.events.flatMap((e) => (e.type === 'notify' ? [`${e.title} | ${e.body}`] : []));
    const said = async (name: string) => (await h.cmd<{ item: TranscriptItem }[]>({ type: 'get_transcript', chatId: h.chat(name).id, afterSeq: 0 })).flatMap(({ item }) => (item.type === 'user_text' ? [item.text] : []));
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const soon = (ms: number) => new Date(Date.now() + ms).toISOString();
    // A clock that the test moves: a reset time does not pass while a slow machine still sets the scene.
    let clock: number;
    const stillClock = () => ((clock = Date.now()), () => clock);
    const inClock = (ms: number) => new Date(clock + ms).toISOString();
    const FAR = '2099-01-01T00:00:00Z';
    // Each account is full until its entry here is taken away: a turn on it hits the limit, after some work when `after` has its chat.
    let full: Record<string, string | null>;
    let after: Set<string>;
    let model: string | undefined; // only this model is full
    const limited = (name: string) =>
      h.scripts.set(name, (_p, ctx) => {
        const account = at(name);
        if (!(account in full)) return `done on ${account}`;
        if (after.delete(name)) ctx.emit({ type: 'works' });
        ctx.emit({ type: 'account_limit', resetsAt: full[account]!, model });
        return '';
      });
    const read = (name: string) => (h.engine as unknown as { readings: { refreshLimits(a: unknown): Promise<void> } }).readings.refreshLimits(h.account(name));
    // The chats write their job to full accounts, and wait at the limit.
    const start = async (names: string[], limits: Record<string, string | null>, opts: Parameters<typeof startHarness>[0] = {}, cut: string[] = []) => {
      h = await startHarness({ accounts: TWO_CLAUDES, ...opts });
      await h.setup(Object.fromEntries(names.map((n) => [n, 'Claude Work'])));
      full = limits;
      after = new Set(cut);
      names.forEach(limited);
      await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, handover: { mode: 'order', accounts: NAMES.map((n) => h.account(n).id) } }) });
      await Promise.all(names.map((n) => h.cmd({ type: 'send', chatId: h.chat(n).id, text: `job of ${n}` })));
      await h.waitFor(() => names.every((n) => h.chat(n).state === 'account_limit') && h.turns.every((t) => t.result !== null), 'all wait');
      h.events.length = 0;
    };

    it('at the reset: on its own account, or on the one that is free first; the user hears it once, and a chat without work or stopped stays', async () => {
      // Cut is cut in its turn on Work, moves, and is refused on Personal; Early is refused on both.
      const now = stillClock();
      const reset = inClock(700);
      await start(['Cut', 'Early', 'Stopped'], { 'Claude Work': reset, 'Claude Personal': FAR }, { now }, ['Cut']);
      await h.cmd({ type: 'open_chat', projectId: h.chat('Cut').projectId, taskId: null, parentId: null, name: 'Idle', accountId: h.account('Claude Personal').id, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null });
      await h.waitFor(() => h.chat('Idle').state === 'idle', 'Idle');
      h.proc('Idle').emit({ type: 'account_limit', resetsAt: reset });
      await h.cmd({ type: 'stop_chat', chatId: h.chat('Stopped').id });
      expect(['Cut', 'Early'].map(at)).toEqual(['Claude Personal', 'Claude Personal']);
      const before = h.turns.length;
      h.events.length = 0;
      delete full['Claude Work'];
      clock = Date.parse(reset) + 1_000;
      await h.waitFor(() => doneBy('Cut').length && doneBy('Early').length, 'both go on');
      expect(doneBy('Cut')).toEqual([expect.stringMatching(/^Claude Work: .*moved you to Claude Work\. Continue from where you left off without repeating/s)]);
      expect(doneBy('Early')).toEqual([expect.stringMatching(/^Claude Work: .*job of Early$/s)]);
      expect(await said('Early')).toEqual(['job of Early']);
      await wait(50);
      expect(h.turns.length).toBe(before + 2);
      expect(h.chat('Stopped').state).toBe('stopped');
      expect(told().filter((t) => !t.includes('finished'))).toEqual(['Claude Work can work again | Cut (cut off in its turn), Early (1 message) go on by themselves on Claude Work.']);

      // Its own account is free first: nothing moves. The turn it goes on with is cut once more, and goes on again.
      await h.close();
      await start(['Own'], { 'Claude Work': FAR, 'Claude Personal': inClock(300) }, { now }, ['Own']);
      after.add('Own');
      full = { 'Claude Personal': inClock(1_600), 'Claude Work': FAR };
      clock += 1_300;
      await h.waitFor(() => turnsOf('Own').length === 3 && h.chat('Own').state === 'account_limit', 'cut on Personal');
      full = {};
      clock += 1_300;
      await h.waitFor(() => doneBy('Own').length, 'it goes on');
      expect(doneBy('Own')).toEqual([expect.stringMatching(/^Claude Personal: \[From the app\] Your account \(Claude Personal\) hit its limit in the middle of your turn, and has room again\. Continue/)]);
    });

    it('when a fresh reading shows room, all that wait, and once also when two readings come together', async () => {
      const used: Record<string, number> = { 'Claude Work': 100, 'Claude Personal': 100 };
      await start(['A', 'B'], { 'Claude Work': FAR, 'Claude Personal': FAR });
      h.claude.readLimits = async (a) => ({ fiveHour: { usedPct: used[a.name]!, resetsAt: FAR }, weekly: { usedPct: 10, resetsAt: FAR } });
      const before = h.turns.length;
      await wait(5); // a reading counts when it began after the rejection
      await read('Claude Work');
      expect(h.turns).toHaveLength(before);
      used['Claude Work'] = 20;
      full = { 'Claude Personal': FAR };
      await Promise.all([read('Claude Work'), read('Claude Work')]);
      await h.waitFor(() => doneBy('A').length && doneBy('B').length, 'both go on');
      expect([doneBy('A'), doneBy('B')].flat()).toEqual(['A', 'B'].map((n) => expect.stringMatching(new RegExp(`^Claude Work: .*job of ${n}$`, 's'))));
      expect(h.turns).toHaveLength(before + 2);
      expect(told().filter((t) => t.includes('by themselves'))).toHaveLength(1);
    });

    it('at the limit of one model only when that model has room, on the same model', async () => {
      model = 'sonnet';
      await start(['One'], { 'Claude Work': FAR, 'Claude Personal': FAR });
      model = undefined;
      let used = 100;
      h.claude.readLimits = async () => ({ fiveHour: { usedPct: 5, resetsAt: FAR }, weekly: { usedPct: 5, resetsAt: FAR }, models: { sonnet: { usedPct: used, resetsAt: FAR } } });
      const before = h.turns.length;
      await wait(5);
      await read('Claude Personal');
      expect([h.turns.length, h.chat('One').state]).toEqual([before, 'account_limit']);
      used = 20;
      full = {};
      await read('Claude Work');
      await h.waitFor(() => doneBy('One').length, 'it goes on');
      expect([at('One'), h.chat('One').model]).toEqual(['Claude Work', 'sonnet']);
    });

    it('never in a loop: a try that hits the limit again waits limitRetryMs, whatever the CLI and a reading say', async () => {
      for (const resetsAt of [null, new Date(Date.now() - 60_000).toISOString(), soon(300)]) {
        await start(['Loop'], { 'Claude Work': resetsAt, 'Claude Personal': resetsAt }, { limitRetryMs: 300 }, ['Loop']);
        // The accounts say they have room, and refuse every turn.
        h.claude.readLimits = async () => ({ fiveHour: { usedPct: 1, resetsAt: FAR }, weekly: { usedPct: 1, resetsAt: FAR } });
        const refresh = () => Promise.all(NAMES.map(read));
        const times: number[] = []; // when each turn begins, not when this test sees it
        const refuses = h.scripts.get('Loop')!;
        h.scripts.set('Loop', (p, ctx) => (times.push(Date.now()), refuses(p, ctx)));
        for (const until = Date.now() + 1_100; Date.now() < until; await wait(10)) await refresh();
        expect(times.length, String(resetsAt)).toBeGreaterThan(1);
        for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!, String(resetsAt)).toBeGreaterThanOrEqual(285);
        // The user knows after the first refused try, and its cut turn is not lost in them.
        expect(told().filter((t) => t.startsWith('Loop hit')).length).toBeLessThanOrEqual(2); // once for each account
        full = {};
        await h.waitFor(() => doneBy('Loop').length, 'it goes on in the end');
        expect(doneBy('Loop')).toEqual([expect.stringContaining('Continue from where you left off')]);
        await h.close();
      }
      h = undefined!;
    });

    it('never in a loop of short turns either: work in each try does not end the wait', async () => {
      after = new Set();
      await start(['Loop'], { 'Claude Work': FAR, 'Claude Personal': FAR }, { limitRetryMs: 60_000 });
      const before = h.turns.length;
      h.claude.readLimits = async () => ({ fiveHour: { usedPct: 60, resetsAt: FAR }, weekly: { usedPct: 5, resetsAt: FAR } });
      for (const until = Date.now() + 700; Date.now() < until; await wait(5)) {
        after.add('Loop');
        await Promise.all(NAMES.map(read));
      }
      expect(h.turns.length - before).toBe(1);
      expect(told().length).toBeLessThanOrEqual(4);
    });

    it('never in a loop where each refusal names a reset that soon passes: one start before limitRetryMs is over, then none', async () => {
      const now = stillClock();
      after = new Set();
      await start(['Loop'], { 'Claude Work': inClock(2_000), 'Claude Personal': FAR }, { limitRetryMs: 60_000, now });
      const before = h.turns.length;
      h.claude.readLimits = async (a) => ({ fiveHour: { usedPct: a.name === 'Claude Work' ? 5 : 100, resetsAt: FAR }, weekly: { usedPct: 5, resetsAt: FAR } });
      for (const until = clock + 50_000; clock < until; clock += 1_000) {
        full['Claude Work'] = inClock(2_000);
        after.add('Loop');
        await read('Claude Work');
        await wait(15);
      }
      expect(h.turns.length - before).toBe(2);
    });

    it("a cut turn goes on in front of what another chat's message brings, and the reply to a tell comes from the turn that ends it", async () => {
      h = await startHarness({ accounts: [...TWO_CLAUDES, { ...TWO_CLAUDES[1]!, name: 'Third', configDir: '~/.claude-third' }], limitRetryMs: 60_000, now: stillClock() });
      await h.setup({ Boss: 'Third', Told: 'Claude Work' });
      full = { 'Claude Work': inClock(700), 'Claude Personal': FAR };
      after = new Set(['Told']);
      limited('Told');
      await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, handover: { mode: 'order', accounts: [h.account('Claude Work').id] } }) });
      h.scripts.set('Boss', async (p, ctx) => (p === 'go' ? (await ctx.call('tell', { chat: 'Told', message: 'do the job' })).text : 'read'));
      // The reset passes once Told waits for it, and never before, however slow the machine is.
      const waits = h.engine.onEvent((e) => {
        if (e.type !== 'chat' || e.chat.name !== 'Told' || e.chat.state !== 'account_limit') return;
        waits();
        queueMicrotask(() => ((full = {}), (clock += 1_700)));
      });
      await h.cmd({ type: 'send', chatId: h.chat('Boss').id, text: 'go' });
      const boss = () => [...turnsOf('Boss').map((t) => t.prompt), ...h.proc('Boss').sentNow].join('\n');
      await h.waitFor(() => /\[Reply to your message\][^]*done on Claude Work/.test(boss()), 'the reply');
      expect(boss()).toMatch(/\[No reply yet to your message to "Told"\][^]*goes on by itself/);

      // It is cut again, and room on the other account comes to light only while a message of another chat moves it.
      full = { 'Claude Work': FAR };
      after.add('Told');
      await h.cmd({ type: 'send', chatId: h.chat('Told').id, text: 'next job' });
      await h.waitFor(() => h.chat('Told').state === 'account_limit', 'cut again');
      const limits = (h.engine as unknown as { limits: Map<string, unknown> }).limits;
      limits.set(h.account('Claude Personal').id, { accountId: h.account('Claude Personal').id, fiveHour: null, weekly: null, updatedAt: new Date(0).toISOString(), blockedUntil: FAR, blockedAt: new Date(0).toISOString() });
      await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, handover: { mode: 'order', accounts: NAMES.map((n) => h.account(n).id) } }) });
      h.claude.readLimits = async (a) => ({ fiveHour: { usedPct: a.name === 'Claude Work' ? 100 : 5, resetsAt: FAR }, weekly: { usedPct: 5, resetsAt: FAR } });
      h.scripts.set('Boss', async (_p, ctx) => (await ctx.call('ask', { chat: 'Told', message: 'a question' })).text);
      const n = doneBy('Told').length;
      await h.cmd({ type: 'send', chatId: h.chat('Boss').id, text: 'ask' });
      await h.waitFor(() => doneBy('Told').length === n + 2, 'both turns');
      expect(doneBy('Told').slice(n)).toEqual([expect.stringMatching(/^Claude Personal: .*Continue from where you left off/s), expect.stringMatching(/a question$/)]);
    });

    it('after a restart: not at the start when the reset passed meanwhile, but when it passes with the app open, also for a cut turn', async () => {
      const now = stillClock();
      const restart = async (meanwhile: number) => {
        const { dataDir } = h;
        await h.close(true);
        clock += meanwhile;
        h = await startHarness({ dataDir, accounts: TWO_CLAUDES, now });
        limited('Chat');
      };
      await start(['Chat'], { 'Claude Work': FAR, 'Claude Personal': inClock(400) }, { now });
      full = {};
      await restart(500);
      await h.waitFor(() => told().length, 'the notification');
      expect(told()).toEqual(['Claude Personal can work again | Work waits in Chat (1 message). Write to it to go on.']);
      await wait(100);
      expect(h.turns).toEqual([]);
      await h.close();

      await start(['Chat'], { 'Claude Work': FAR, 'Claude Personal': inClock(400) }, { now }, ['Chat']);
      full = {};
      await restart(0);
      expect(h.chat('Chat').state).toBe('account_limit');
      clock += 1_400;
      await h.waitFor(() => doneBy('Chat').length, 'it goes on');
      expect(doneBy('Chat')).toEqual([expect.stringContaining('Continue from where you left off')]);
    });
  });

  describe('a message to a chat whose cut turn is just moving', () => {
    const FAR = '2099-01-01T00:00:00Z';
    const turnsOf = (name: string) => h.turns.filter((t) => t.chat === name);
    const texts = async () => (await h.cmd<{ item: TranscriptItem }[]>({ type: 'get_transcript', chatId: h.chat('A').id, afterSeq: 0 })).flatMap(({ item }) => (item.type === 'user_text' ? [item.text] : []));
    const told = () => h.events.flatMap((e) => (e.type === 'notify' && e.chatId === h.chat('A').id ? [e.body] : []));
    const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
    // What became of a message, once it is known.
    const fate = (sent: Promise<unknown>) => {
      const f: { got: string | null } = { got: null };
      sent.then((r) => (f.got = (r as ToolReply | null)?.text ?? 'sent'), (e: Error) => (f.got = e.message));
      return f;
    };
    const user = (text: string) => fate(h.cmd({ type: 'send', chatId: h.chat('A').id, text }));
    const by = (tool: 'toolAsk' | 'toolTell', from: string, message: string) => fate(h.engine[tool](h.chat(from).id, { chat: 'A', message, reason: 'test' }));
    // The user's and Lead's work in A is cut on Claude Work. The app looks at Claude Personal until the test opens the gate.
    const cut = async (usedPct: number, work = (ctx: Parameters<Script>[1]): unknown => ctx.emit({ type: 'works' }), opts: Parameters<typeof startHarness>[0] = {}, breaks?: (engine: { atLimit: { pickNextAccount: () => Promise<never> } }) => void) => {
      h = await startHarness({ accounts: TWO_CLAUDES, askWaitMs: 100, ...opts });
      breaks?.(h.engine as unknown as Parameters<typeof breaks>[0]);
      await h.setup({ Lead: 'Claude Work', Other: 'Claude Personal', A: 'Claude Work' });
      const looked = gate();
      h.claude.readLimits = async () => (await looked.promise, { fiveHour: { usedPct, resetsAt: FAR }, weekly: { usedPct: 5, resetsAt: FAR } });
      await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, handover: { mode: 'order', accounts: [h.account('Claude Personal').id] } }) });
      const from = h.account('Claude Work').id;
      h.scripts.set('A', async (_p, ctx) => {
        if (h.chat('A').accountId !== from) return 'done';
        await work(ctx);
        ctx.emit({ type: 'account_limit', resetsAt: FAR });
        return '';
      });
      by('toolTell', 'Lead', 'the big job');
      await h.waitFor(() => turnsOf('A')[0]?.result === '', 'the cut');
      await wait();
      return looked;
    };

    it('waits, and arrives once after the cut turn, in the order it came', async () => {
      const looked = await cut(5);
      const goesOn = gate();
      h.scripts.set('A', async () => (await goesOn.promise, 'done'));
      const sent = [by('toolAsk', 'Other', 'a question'), (await wait(), user('also this')), (await wait(), by('toolTell', 'Lead', 'some news'))];
      await wait();
      expect(sent.map((s) => s.got)).toEqual([null, null, null]);
      looked.open();
      await h.waitFor(() => turnsOf('A').length === 2, 'the cut turn goes on');
      await h.cmd({ type: 'send', chatId: h.chat('A').id, text: 'and that' });
      goesOn.open();
      await h.waitFor(() => turnsOf('A').filter((t) => t.result === 'done').length === 5, 'all of it');
      const came = [/Continue from where you left off/, /a question$/, /^also this$/, /^and that$/, /some news$/].map((r) => expect.stringMatching(r));
      expect(turnsOf('A').slice(1).map((t) => t.prompt.replace(/^\[Note from the app\][^]*\n\n/, ''))).toEqual(came);
      expect((await texts()).slice(1)).toEqual(came);
      expect(sent.map((s) => s.got)).toEqual([expect.any(String), 'sent', expect.stringMatching(/Delivered|gets your message/)]);
      expect(told().join()).not.toContain('No allowed account');
    });

    it('hears that no account has room, as at any limit, and starts nothing', async () => {
      const looked = await cut(100);
      const sent = [user('also this'), by('toolAsk', 'Other', 'a question'), by('toolTell', 'Other', 'some news')];
      await wait();
      expect(sent.map((s) => s.got)).toEqual([null, null, null]);
      looked.open();
      await h.waitFor(() => sent.every((s) => s.got), 'the answers');
      const full = expect.stringContaining("A's account (Claude Work) is at its limit until 2099");
      expect(sent.map((s) => s.got)).toEqual([expect.stringMatching(/^No allowed account has limit left \(earliest reset/), full, full]);
      await wait(100);
      expect(told()).toEqual([sent[0]!.got]);
      expect([h.chat('A').state, turnsOf('A').length]).toEqual(['account_limit', 1]);
    });

    it.each([['stop_chat', 'stopped "A"'], ['remove_chat', 'removed "A"']] as const)('hears of a %s meanwhile', async (type, why) => {
      const looked = await cut(5);
      const sent = [user('also this'), by('toolAsk', 'Other', 'a question')];
      await wait();
      expect(sent.map((s) => s.got)).toEqual([null, null]);
      await h.cmd({ type, chatId: h.chat('A').id });
      await h.waitFor(() => sent.every((s) => s.got), 'the answers');
      for (const s of sent) expect(s.got).toContain(why);
      looked.open();
      await wait(50);
      expect(turnsOf('A')).toHaveLength(1);
    });

    it('does not make the chat forget its cut turn when the next account refuses that too', async () => {
      const looked = await cut(5);
      h.scripts.set('A', (_p, ctx) => {
        if (turnsOf('A').length > 2) return 'done';
        ctx.emit({ type: 'account_limit', resetsAt: FAR });
        return '';
      });
      const sent = user('also this');
      looked.open();
      await h.waitFor(() => sent.got && h.chat('A').state === 'account_limit', 'refused there too');
      h.claude.readLimits = async () => ({ fiveHour: { usedPct: 5, resetsAt: FAR }, weekly: { usedPct: 5, resetsAt: FAR } });
      await (h.engine as unknown as { readings: { refreshLimits(a: unknown): Promise<void> } }).readings.refreshLimits(h.account('Claude Personal'));
      await h.waitFor(() => turnsOf('A').at(-1)?.result === 'done', 'it goes on');
      expect(turnsOf('A')).toHaveLength(3);
      expect((await texts()).filter((t) => t.includes('Continue from where you left off'))).toHaveLength(2);
    });

    it.each(['never answers', 'fails'])('does not wait for ever when the look for an account %s', async (how) => {
      const fails = gate();
      await cut(5, undefined, { limitsPoll: { timeoutMs: 100 }, stopTimeoutMs: 200 }, (engine) => {
        if (how === 'fails') engine.atLimit.pickNextAccount = async () => (await fails.promise, Promise.reject(new Error('disk full')));
      });
      const sent = user('also this');
      await wait();
      expect(sent.got).toBeNull();
      fails.open();
      await h.waitFor(() => sent.got, 'an outcome');
      if (how === 'fails') {
        expect(sent.got).toContain('"A" could not move to another account: disk full');
        expect([h.chat('A').state, turnsOf('A').length]).toEqual(['account_limit', 1]);
      } else {
        await h.waitFor(() => turnsOf('A').filter((t) => t.result === 'done').length === 2, 'both turns');
      }
    });

    it('goes nowhere when its sender was stopped meanwhile', async () => {
      const looked = await cut(5);
      const sent = by('toolAsk', 'Other', 'a question');
      await wait();
      await h.cmd({ type: 'stop_chat', chatId: h.chat('Other').id });
      looked.open();
      await h.waitFor(() => sent.got && turnsOf('A').at(-1)?.result === 'done', 'the cut turn');
      expect(sent.got).toContain('The user stopped you');
      expect((await texts()).join()).not.toContain('a question');
    });

    it('does not cross a wall that the move puts between them', async () => {
      const looked = await cut(5);
      const sent = by('toolAsk', 'Lead', 'a question');
      await wait();
      expect(sent.got).toBeNull();
      await h.cmd({ type: 'apply_sharing', plans: [], chatsCrossAccount: false });
      looked.open();
      await h.waitFor(() => sent.got, 'the answer');
      expect(sent.got).toContain('Refused: cannot reach that chat because chats talking across accounts is off');
      await h.waitFor(() => turnsOf('A').at(-1)?.result === 'done', 'the cut turn');
      expect((await texts()).join()).not.toContain('a question');
    });

    it('is an answer it waited for: that starts no turn on the full account either', async () => {
      const answer = gate();
      const looked = await cut(5, async (ctx) => {
        h.scripts.set('Other', async () => (await answer.promise, 'forty-two'));
        await ctx.call('ask', { chat: 'Other', message: 'how many?' });
      });
      answer.open();
      await h.waitFor(() => turnsOf('Other').at(-1)?.result, 'the answer');
      await wait();
      expect(turnsOf('A')).toHaveLength(1);
      looked.open();
      await h.waitFor(() => turnsOf('A').some((t) => t.result === 'done' && t.prompt.includes('forty-two')), 'it reads the answer');
      expect(turnsOf('A')[1]!.prompt).toContain('Continue from where you left off');
      expect(turnsOf('A').filter((t) => t.prompt.includes('forty-two'))).toHaveLength(1);
    });
  });

  it('a message to a stopped chat on a full account moves it and runs, or hears that no account has room; one that nobody writes to stays', async () => {
    const FAR = '2099-01-01T00:00:00Z';
    h = await startHarness({ accounts: [...TWO_CLAUDES, WITH_OLLAMA.find((x) => x.name === 'Gemini')!] });
    await h.setup({ Lead: 'Gemini', Cut: 'Claude Work', Fresh: 'Claude Work', Quiet: 'Claude Work' });
    const [work, personal] = [h.account('Claude Work').id, h.account('Claude Personal').id];
    const turnsOf = (name: string) => h.turns.filter((t) => t.chat === name);
    const user = (name: string, text: string) => h.cmd({ type: 'send', chatId: h.chat(name).id, text });
    for (const name of ['Cut', 'Fresh', 'Quiet']) {
      h.scripts.set(name, (_p, ctx) => {
        if (h.chat(name).accountId === personal) return 'done';
        ctx.emit({ type: 'works' });
        ctx.emit({ type: 'account_limit', resetsAt: FAR });
        return '';
      });
    }
    await Promise.all(['Cut', 'Quiet'].map((name) => user(name, 'old work')));
    await h.waitFor(() => ['Cut', 'Quiet'].every((name) => h.chat(name).state === 'account_limit' && turnsOf(name)[0]?.result === ''), 'both cut');
    for (const name of ['Cut', 'Fresh', 'Quiet']) await h.cmd({ type: 'stop_chat', chatId: h.chat(name).id });
    await new Promise((r) => setTimeout(r, 5)); // the user speaks to Lead after the stop
    let room = false;
    h.claude.readLimits = async (a) => (a.id === personal ? { fiveHour: { usedPct: room ? 5 : 100, resetsAt: FAR }, weekly: { usedPct: 5, resetsAt: FAR } } : null);
    const look = () => (h.engine as unknown as { readings: { refreshLimits(a: unknown): Promise<void> } }).readings.refreshLimits(h.account('Claude Personal'));
    await look();
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, handover: { mode: 'order', accounts: [personal] } }) });
    // Lead's user tells it to use the stopped chats.
    const ask = async (chat: string) => (await calls('Lead', [['ask', { chat, message: 'new work' }]]))[0]!;

    await expect(user('Cut', 'new work')).rejects.toThrow(/^No allowed account has limit left/);
    expect(await ask('Fresh')).toMatchObject({ isError: true, text: expect.stringContaining('No allowed account has limit left') });
    expect(['Cut', 'Fresh'].map((name) => h.chat(name).state)).toEqual(['stopped', 'stopped']);

    room = true;
    await look();
    expect(await ask('Cut')).toMatchObject({ isError: false, text: 'done' });
    await user('Fresh', 'new work');
    await h.waitFor(() => turnsOf('Fresh').at(-1)?.result === 'done', 'its turn');
    expect(['Cut', 'Fresh', 'Quiet'].map((name) => turnsOf(name).length)).toEqual([2, 1, 1]);
    expect(turnsOf('Cut')[1]!.prompt).toMatch(/new work$/); // not the prompt to go on: the user stopped that work
    expect(h.chat('Quiet')).toMatchObject({ state: 'stopped', accountId: work });
  });

  it('a stopped chat stays stopped when its model is full and nothing may move', async () => {
    h = await startHarness({ accounts: TWO_CLAUDES });
    await h.setup({ Lead: 'Claude Personal', A: 'Claude Work', Full: 'Claude Work' });
    h.proc('Full').emit({ type: 'account_limit', resetsAt: '2099-01-01T00:00:00Z', model: 'sonnet' });
    await h.cmd({ type: 'stop_chat', chatId: h.chat('A').id });
    await new Promise((r) => setTimeout(r, 5)); // the user speaks to Lead after the stop
    const [reply] = await calls('Lead', [['ask', { chat: 'A', message: 'new work' }]]);
    expect(reply).toMatchObject({ isError: true, text: expect.stringMatching(/^A's model \(.*\) on Claude Work is at its limit until 2099/) });
    expect(h.chat('A').state).toBe('stopped');
  });

  it('a stopped chat stays stopped when its account refuses a message: later room starts nothing, also after a restart', async () => {
    const FAR = '2099-01-01T00:00:00Z';
    h = await startHarness({ accounts: TWO_CLAUDES });
    await h.setup({ Lead: 'Claude Personal', A: 'Claude Work' });
    const personal = h.account('Claude Personal').id;
    const read = (usedPct: number) => {
      h.claude.readLimits = async (a) => (a.id === personal ? { fiveHour: { usedPct, resetsAt: FAR }, weekly: { usedPct: 5, resetsAt: FAR } } : null);
      return (h.engine as unknown as { readings: { refreshLimits(a: unknown): Promise<void> } }).readings.refreshLimits(h.account('Claude Personal'));
    };
    h.scripts.set('A', (_p, ctx) => (ctx.emit({ type: 'account_limit', resetsAt: FAR }), ''));
    const user = (text: string) => h.cmd({ type: 'send', chatId: h.chat('A').id, text });
    await user('old work');
    await h.waitFor(() => h.chat('A').state === 'account_limit' && h.turns[0]?.result === '', 'the limit');
    await h.cmd({ type: 'stop_chat', chatId: h.chat('A').id });
    await read(100);
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, handover: { mode: 'order', accounts: [personal] } }) });
    await expect(user('new work')).rejects.toThrow(/^No allowed account has limit left/);

    const { dataDir } = h;
    await h.close(true);
    h = await startHarness({ dataDir, accounts: TWO_CLAUDES });
    await read(5);
    await new Promise((r) => setTimeout(r, 100));
    expect(h.turns).toEqual([]);
    expect(h.chat('A').state).toBe('stopped');
  });

  it('auto-handover continues a cut turn without user input or duplicate work, bounces once on stale limits without looping, and respects app < project rules', async () => {
    const accounts = [
      { name: 'Claude Work', provider: 'claude' as const, configDir: null, look: { color: 'blue' as const, icon: 'briefcase' as const } },
      { name: 'Claude Personal', provider: 'claude' as const, configDir: '~/.claude-personal', look: { color: 'orange' as const, icon: 'person' as const } },
      { name: 'Gemini', provider: 'gemini' as const, configDir: null, look: { color: 'green' as const, icon: 'star' as const } },
    ];
    h = await startHarness({ accounts });
    const { projectId } = await h.setup({ A: 'Claude Work', B: 'Claude Work', Idle: 'Claude Work' });
    const workId = h.account('Claude Work').id;
    const personalId = h.account('Claude Personal').id;
    const gemId = h.account('Gemini').id;

    // Handover OFF by default: hitting a limit does NOT move the chat.
    h.claude.silent = true;
    h.scripts.set('A', (_p, ctx) => {
      if (h.chat('A').accountId === workId) ctx.emit({ type: 'account_limit', resetsAt: '2099-01-01T00:00:00Z' });
      return '';
    });
    await h.cmd({ type: 'send', chatId: h.chat('A').id, text: 'before handover on' });
    await h.waitFor(() => h.chat('A').state === 'account_limit', 'stays at limit when off');
    expect(h.chat('A').accountId).toBe(workId);

    // Enable handover on app level (most_weekly across all three), with Gemini reporting 80% weekly left via readLimits.
    h.gemini.readLimits = async () => ({ fiveHour: { usedPct: 10, resetsAt: '2099-01-01T00:00:00Z' }, weekly: { usedPct: 20, resetsAt: '2099-01-07T00:00:00Z' } });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, handover: { mode: 'most_weekly', accounts: [personalId, gemId] } }) });

    // Cut BEFORE model work on B: auto-moves to Gemini (fresh 80% left beats unknown Personal), re-sends exact prompt once, logs in Messages, no duplicate user_text.
    h.scripts.set('B', (prompt, ctx) => {
      if (h.chat('B').accountId === workId) {
        ctx.emit({ type: 'account_limit', resetsAt: '2099-01-01T00:00:00Z' });
        return '';
      }
      return `finished on ${h.chat('B').accountId}: ${prompt}`;
    });
    h.gemini.silent = false;
    await h.cmd({ type: 'send', chatId: h.chat('B').id, text: 'do the report' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'B' && t.result?.startsWith(`finished on ${gemId}`)), 'B moved and finished on Gemini');
    expect(h.chat('B').accountId).toBe(gemId);
    expect(h.chat('B').moved).toMatchObject({ fromAccountId: workId, why: 'limit', mode: 'brief' });
    const bUserItems = (await h.cmd<{ item: { type: string; text?: string } }[]>({ type: 'get_transcript', chatId: h.chat('B').id, afterSeq: 0 })).filter(
      (e) => e.item.type === 'user_text' && e.item.text === 'do the report',
    );
    expect(bUserItems).toHaveLength(1);
    expect(h.engine.snapshot().messages.some((m) => m.to === h.chat('B').id && m.kind === 'note' && m.status === 'delivered' && m.text.includes('Claude Work hit its limit'))).toBe(true);

    // Idle chat on the now-blocked Claude Work account moves lazily on userSend!
    h.scripts.set('Idle', () => 'lazy ok');
    await h.cmd({ type: 'send', chatId: h.chat('Idle').id, text: 'wake up' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Idle' && t.result === 'lazy ok'), 'Idle moved lazily');
    expect(h.chat('Idle').accountId).toBe(gemId);

    // Cut MID-TURN (after works): sends continuation prompt without repeating finished work, NOT the original user prompt.
    h.gemini.silent = false;
    let gemHits = 0;
    h.scripts.set('B', (prompt, ctx) => {
      if (h.chat('B').accountId === gemId && gemHits++ === 0) {
        ctx.emit({ type: 'works' });
        ctx.emit({ type: 'account_limit', resetsAt: '2099-01-02T00:00:00Z' });
        return '';
      }
      return `continued: ${prompt}`;
    });
    h.claude.silent = false;
    await h.cmd({ type: 'send', chatId: h.chat('B').id, text: 'original mid-turn job' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'B' && t.result?.startsWith('continued:')), 'B continued mid-turn on Personal');
    expect(h.chat('B').accountId).toBe(personalId);
    const contPrompt = h.turns.at(-1)!.prompt;
    expect(contPrompt).toContain('Continue from where you left off without repeating work you already finished');
    expect(contPrompt).not.toContain('\n\noriginal mid-turn job');
    // Its trail is one order, with the move in it.
    await h.waitFor(() => h.chat('B').state !== 'working', 'B done');
    expect((await h.cmd<Trail>({ type: 'get_trail', of: { chatId: h.chat('B').id } })).steps).toMatchObject([
      { kind: 'order', text: 'original mid-turn job', state: 'done' },
      { kind: 'note', text: expect.stringContaining('Moved from Gemini to Claude Personal'), tags: expect.arrayContaining(['decision']) },
    ]);

    // Anti-bounce: when Personal ALSO rejects, all 3 accounts are now blocked/tried -> stops cleanly with "No allowed account has limit left." and never loops!
    const turnsBefore = h.turns.length;
    h.claude.silent = true;
    h.scripts.set('B', (_p, ctx) => {
      ctx.emit({ type: 'account_limit', resetsAt: '2099-01-03T00:00:00Z' });
      return '';
    });
    await h.cmd({ type: 'send', chatId: h.chat('B').id, text: 'all full now' });
    await h.waitFor(() => h.chat('B').state === 'account_limit', 'B stopped cleanly when all full');
    expect(h.turns.length).toBe(turnsBefore + 1); // no loop!
    expect(h.events.some((e) => e.type === 'notify' && e.chatId === h.chat('B').id && e.body.includes('No allowed account has limit left'))).toBe(true);

    // Project-level override blocks spillover even when app-level handover is on.
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'project', projectId }, handover: { mode: 'off', accounts: [] } }) });
    // Even if we open a chat on a fresh account and hit limit, project handover: off stops it without moving.
    h.gemini.silent = true;
    h.scripts.set('Idle', (_p, ctx) => {
      ctx.emit({ type: 'account_limit', resetsAt: '2099-01-04T00:00:00Z' });
      return '';
    });
    await h.cmd({ type: 'send', chatId: h.chat('Idle').id, text: 'stay put' });
    await h.waitFor(() => h.chat('Idle').state === 'account_limit', 'project off prevents move');
    expect(h.chat('Idle').accountId).toBe(gemId);
  });

  it('keeps an asking master waiting while its child auto-moves, moves two chats at once, stops cleanly if user stops mid-handover, and steers toolOpenChat off a full default', async () => {
    const accounts = [
      { name: 'Claude Work', provider: 'claude' as const, configDir: null, look: { color: 'blue' as const, icon: 'briefcase' as const } },
      { name: 'Claude Personal', provider: 'claude' as const, configDir: '~/.claude-personal', look: { color: 'orange' as const, icon: 'person' as const } },
      { name: 'Gemini', provider: 'gemini' as const, configDir: null, look: { color: 'green' as const, icon: 'star' as const } },
    ];
    h = await startHarness({ accounts });
    await h.setup({ Master: 'Gemini', Worker1: 'Claude Work', Worker2: 'Claude Work' });
    const workId = h.account('Claude Work').id;
    const personalId = h.account('Claude Personal').id;
    await h.cmd({
      type: 'set_rules',
      rules: rules({
        scope: { level: 'app' },
        defaults: { accountId: workId, model: null, effort: null },
        handover: { mode: 'order', accounts: [personalId] },
      }),
    });

    // Two chats on Claude Work hit its limit at the same moment; Master waits on Worker1's live ask and gets its answer without failing.
    h.claude.silent = true;
    h.scripts.set('Worker1', (_p, ctx) => {
      if (h.chat('Worker1').accountId === workId) {
        ctx.emit({ type: 'account_limit', resetsAt: '2099-01-01T00:00:00Z' });
        return '';
      }
      return 'worker1 answer after move';
    });
    h.scripts.set('Worker2', (_p, ctx) => {
      if (h.chat('Worker2').accountId === workId) {
        ctx.emit({ type: 'account_limit', resetsAt: '2099-01-01T00:00:00Z' });
        return '';
      }
      return 'worker2 answer after move';
    });
    const ask1 = h.engine.toolAsk(h.chat('Master').id, { chat: 'Worker1', message: 'do job 1', reason: 'test' });
    const send2 = h.cmd({ type: 'send', chatId: h.chat('Worker2').id, text: 'do job 2' });
    const [reply1] = await Promise.all([ask1, send2]);
    expect(reply1.isError).toBeFalsy();
    expect(reply1.text).toContain('worker1 answer after move');
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Worker2' && t.result === 'worker2 answer after move'), 'Worker2 moved and finished');
    expect([h.chat('Worker1').accountId, h.chat('Worker2').accountId]).toEqual([personalId, personalId]);

    // toolOpenChat without explicit account picks Personal instead of the full Work default; explicit account is not overridden.
    const openedAuto = h.engine.toolOpenChat(h.chat('Master').id, { name: 'Helper', purpose: 'helps', reason: 'test' });
    expect(openedAuto.isError).toBeFalsy();
    expect(h.chat('Helper').accountId).toBe(personalId);
    const openedExplicit = h.engine.toolOpenChat(h.chat('Master').id, { name: 'Explicit', account: 'Claude Work', purpose: 'explicit', reason: 'test' });
    expect(openedExplicit.isError).toBeFalsy();
    expect(h.chat('Explicit').accountId).toBe(workId);

    // Stopping a chat while its handover awaits a slow limit refresh cancels the move cleanly and keeps it stopped.
    const slow = gate();
    h.gemini.readLimits = async () => {
      await slow.promise;
      return { fiveHour: { usedPct: 10, resetsAt: '2099-01-01T00:00:00Z' }, weekly: { usedPct: 10, resetsAt: '2099-01-07T00:00:00Z' } };
    };
    await h.cmd({
      type: 'set_rules',
      rules: rules({ scope: { level: 'app' }, handover: { mode: 'most_weekly', accounts: [h.account('Gemini').id] } }),
    });
    h.scripts.set('Worker1', (_p, ctx) => {
      ctx.emit({ type: 'account_limit', resetsAt: '2099-01-01T00:00:00Z' });
      return '';
    });
    await h.cmd({ type: 'send', chatId: h.chat('Worker1').id, text: 'hits limit then stopped' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Worker1' && t.prompt.includes('hits limit then stopped') && t.result !== null), 'limit hit');
    await h.cmd({ type: 'stop_chat', chatId: h.chat('Worker1').id });
    slow.open();
    await new Promise((r) => setTimeout(r, 40));
    expect(h.chat('Worker1').state).toBe('stopped');
    expect(h.chat('Worker1').accountId).toBe(personalId);

    // blockedUntil persists across an engine restart.
    const dataDir = h.dataDir;
    await h.close(true);
    h = await startHarness({ dataDir, accounts });
    expect(h.engine.snapshot().limits.find((l) => l.accountId === workId)?.blockedUntil).toBe('2099-01-01T00:00:00Z');
  });

  it('a failed move ends at account_limit with the reason and keeps unread work; exit between account_limit and turn_end still hands over', async () => {
    const accounts = [
      { name: 'Claude Work', provider: 'claude' as const, configDir: null, look: { color: 'blue' as const, icon: 'briefcase' as const } },
      { name: 'Claude Personal', provider: 'claude' as const, configDir: '~/.claude-personal', look: { color: 'orange' as const, icon: 'person' as const } },
    ];
    h = await startHarness({ accounts });
    const { projectId } = await h.setup({ Master: 'Claude Personal', A: 'Claude Work', B: 'Claude Work' });
    const workId = h.account('Claude Work').id;
    const personalId = h.account('Claude Personal').id;
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, handover: { mode: 'order', accounts: [personalId] } }) });

    // Cause moveChatAccount to throw mid-move (during await r.killed): ban Personal while A's old proc is stopping.
    h.claude.silent = true;
    const procA = h.proc('A');
    const origStop = procA.stop.bind(procA);
    procA.stop = async () => {
      await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'project', projectId }, allowedAccounts: [workId] }) });
      return origStop();
    };
    h.scripts.set('A', (_p, ctx) => {
      ctx.emit({ type: 'account_limit', resetsAt: '2099-01-01T00:00:00Z' });
      return '';
    });
    const ask = h.engine.toolAsk(h.chat('Master').id, { chat: 'A', message: 'do important work', reason: 'test' });
    const reply = await ask;
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain('could not move to Claude Personal');
    // Must end in account_limit (NOT stuck in 'working'), with its reset time and unread message kept.
    await h.waitFor(() => h.chat('A').state === 'account_limit', 'A ends at account_limit after failed move');
    expect(h.chat('A').limitResetsAt).toBe('2099-01-01T00:00:00Z');
    const notesA = (await h.cmd<{ item: { type: string; text?: string } }[]>({ type: 'get_transcript', chatId: h.chat('A').id, afterSeq: 0 }))
      .filter((e) => e.item.type === 'note')
      .map((e) => e.item.text);
    expect(notesA.some((t) => t?.includes('Could not move to Claude Personal'))).toBe(true);

    // Re-allow Personal for B, then simulate a process that exits right after account_limit WITHOUT emitting turn_end.
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'project', projectId }, allowedAccounts: null }) });
    h.claude.silent = false;
    h.scripts.set('B', (_p, ctx) => {
      if (h.chat('B').accountId === workId) {
        ctx.emit({ type: 'account_limit', resetsAt: '2099-01-01T00:00:00Z' });
        ctx.emit({ type: 'exit', code: 1, error: 'exited early' });
        return new Promise<string>(() => {}); // never emits turn_end
      }
      return 'continued after early exit';
    });
    await h.cmd({ type: 'send', chatId: h.chat('B').id, text: 'survive early exit' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'B' && t.result === 'continued after early exit'), 'B handed over after early exit');
    expect(h.chat('B').accountId).toBe(personalId);
  });

  it('during a merge says the merge reason instead of no limit left, and moves the coder once the merge finishes', async () => {
    const accounts = [
      { name: 'Claude Work', provider: 'claude' as const, configDir: null, look: { color: 'blue' as const, icon: 'briefcase' as const } },
      { name: 'Claude Personal', provider: 'claude' as const, configDir: '~/.claude-personal', look: { color: 'orange' as const, icon: 'person' as const } },
      { name: 'Gemini', provider: 'gemini' as const, configDir: null, look: { color: 'green' as const, icon: 'star' as const } },
    ];
    h = await startHarness({ accounts });
    const { projectId, taskId } = await h.setup({}, { task: true });
    const workId = h.account('Claude Work').id;
    const personalId = h.account('Claude Personal').id;
    const gemId = h.account('Gemini').id;
    const coder = await h.cmd<Chat>({
      type: 'open_chat',
      projectId,
      taskId,
      parentId: null,
      name: 'Coder',
      accountId: workId,
      model: 'sonnet',
      effort: null,
      permissionMode: 'auto',
      firstMessage: null,
      coder: true,
    });
    await h.waitFor(() => h.chat('Coder').state === 'idle', 'coder started');
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, handover: { mode: 'most_weekly', accounts: [personalId, gemId] } }) });

    // Hold pickNextAccount on a slow Gemini readLimits while a merge starts on the task.
    const slow = gate();
    h.gemini.readLimits = async () => {
      await slow.promise;
      return { fiveHour: { usedPct: 10, resetsAt: '2099-01-01T00:00:00Z' }, weekly: { usedPct: 10, resetsAt: '2099-01-07T00:00:00Z' } };
    };
    h.claude.silent = true;
    h.scripts.set('Coder', (_p, ctx) => {
      if (h.chat('Coder').accountId !== workId) return 'went on';
      ctx.emit({ type: 'account_limit', resetsAt: '2099-01-01T00:00:00Z' });
      return '';
    });
    await h.cmd({ type: 'send', chatId: coder.id, text: 'hits limit' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Coder' && t.result !== null), 'coder hit limit');

    // Simulate an active merge on the task while handoverAfterCut is awaiting slow.promise.
    const mergeGate = gate();
    const landing = (h.engine as unknown as { landing: Map<string, { what: 'merge' | 'push'; stop: AbortController; done: Promise<void> }> }).landing;
    landing.set(taskId!, { what: 'merge', stop: new AbortController(), done: mergeGate.promise });
    slow.open();
    await h.waitFor(() => h.chat('Coder').state === 'account_limit', 'coder held at limit during merge');
    const notify = h.events.filter((e) => e.type === 'notify' && e.chatId === coder.id).at(-1) as { body: string } | undefined;
    expect(notify?.body).toContain('merged');
    expect(notify?.body).not.toContain('No allowed account has limit left');
    const notes = (await h.cmd<{ item: { type: string; text?: string } }[]>({ type: 'get_transcript', chatId: coder.id, afterSeq: 0 }))
      .filter((e) => e.item.type === 'note')
      .map((e) => e.item.text);
    expect(notes.some((t) => t?.includes('merged'))).toBe(true);
    expect(notes.some((t) => t?.includes('No allowed account has limit left'))).toBe(false);

    // End the merge via real land/cancel_merge: coder must automatically move, and go on, once the merge is done.
    landing.delete(taskId!);
    mergeGate.open();
    await h.cmd({ type: 'cancel_merge', taskId: taskId! }).catch(() => {});
    await h.waitFor(() => h.chat('Coder').accountId !== workId, 'coder moved after merge finished');
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Coder' && t.result === 'went on'), 'coder goes on');
    expect(h.turns.filter((t) => t.chat === 'Coder').map((t) => t.prompt)).toEqual(['hits limit', expect.stringMatching(/hits limit$/)]);

    // By what the app last knew no account has room at the end of the merge: new readings show it while the coder looks for one.
    const at = h.chat('Coder').accountId;
    const engine = h.engine as unknown as { limits: Map<string, unknown>; atLimit: { roomAgain(): void } };
    const FAR = '2099-01-01T00:00:00Z';
    const OLD = new Date(0).toISOString();
    h.gemini.readLimits = undefined;
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, handover: { mode: 'most_weekly', accounts: [workId, personalId, gemId] } }) });
    for (const accountId of [workId, personalId, gemId]) engine.limits.set(accountId, { accountId, fiveHour: null, weekly: null, updatedAt: OLD, blockedUntil: FAR, blockedAt: OLD });
    engine.limits.delete(at);
    h.scripts.set('Coder', (_p, ctx) => {
      if (h.chat('Coder').accountId !== at) return 'went on again';
      ctx.emit({ type: 'works' });
      ctx.emit({ type: 'account_limit', resetsAt: FAR });
      return '';
    });
    await h.cmd({ type: 'send', chatId: coder.id, text: 'cut in the turn' });
    await h.waitFor(() => h.chat('Coder').state === 'account_limit', 'cut');
    landing.set(taskId!, { what: 'merge', stop: new AbortController(), done: Promise.resolve() });
    engine.atLimit.roomAgain(); // as any reading during the merge does
    const read = (ms: number) => async () => {
      await new Promise((r) => setTimeout(r, ms));
      return { fiveHour: { usedPct: 5, resetsAt: FAR }, weekly: { usedPct: 5, resetsAt: FAR } };
    };
    h.claude.readLimits = read(5);
    h.gemini.readLimits = read(40);
    landing.delete(taskId!);
    await h.cmd({ type: 'cancel_merge', taskId: taskId! }).catch(() => {});
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Coder' && t.result === 'went on again'), 'its cut turn goes on');
    expect(h.turns.filter((t) => t.chat === 'Coder').slice(3).map((t) => t.prompt)).toEqual([expect.stringContaining('Continue from where you left off')]);
  });

  it('recordLimits clears blockedUntil only on a reading taken after the rejection, not one started before it', async () => {
    let now = Date.parse('2026-12-20T12:00:00Z');
    const accounts = [
      { name: 'Claude Work', provider: 'claude' as const, configDir: null, look: { color: 'blue' as const, icon: 'briefcase' as const } },
      { name: 'Gemini', provider: 'gemini' as const, configDir: null, look: { color: 'green' as const, icon: 'star' as const } },
    ];
    h = await startHarness({ accounts, now: () => now });
    await h.setup({ Gem: 'Gemini' });
    const gemId = h.account('Gemini').id;

    // Start a standalone readLimits BEFORE the rejection (at T0).
    const beforeRead = gate();
    let reads = 0;
    h.gemini.readLimits = async () => {
      reads++;
      if (reads === 1) await beforeRead.promise;
      return {
        fiveHour: { usedPct: 10, resetsAt: new Date(now + 3600_000).toISOString() },
        weekly: { usedPct: 20, resetsAt: new Date(now + 86_400_000).toISOString() },
      };
    };
    const staleRefresh = (h.engine as unknown as { readings: { refreshLimits(a: unknown): Promise<void> } }).readings.refreshLimits(h.account('Gemini'));

    // At T0 + 1s, Gemini hits account_limit while that earlier read is still in flight.
    now += 1_000;
    h.gemini.silent = true;
    h.scripts.set('Gem', (_p, ctx) => {
      ctx.emit({ type: 'account_limit', resetsAt: new Date(now + 5 * 3600_000).toISOString() });
      return '';
    });
    await h.cmd({ type: 'send', chatId: h.chat('Gem').id, text: 'hit limit' });
    await h.waitFor(() => h.chat('Gem').state === 'account_limit', 'Gem hit limit');
    const blockedUntil = h.engine.snapshot().limits.find((l) => l.accountId === gemId)?.blockedUntil;
    expect(blockedUntil).toBeTruthy();

    // Now the earlier read (started BEFORE the rejection) returns with room in both windows: must NOT clear blockedUntil.
    now += 1_000;
    beforeRead.open();
    await staleRefresh;
    expect(h.engine.snapshot().limits.find((l) => l.accountId === gemId)?.blockedUntil).toBe(blockedUntil);

    // A fresh read started AFTER the rejection shows room in both windows: MUST clear blockedUntil.
    now += 1_000;
    await (h.engine as unknown as { readings: { refreshLimits(a: unknown): Promise<void> } }).readings.refreshLimits(h.account('Gemini'));
    expect(h.engine.snapshot().limits.find((l) => l.accountId === gemId)?.blockedUntil ?? null).toBeNull();
  });

  it('reads an unused Claude account weekly limit before picking in most_weekly and skips post-turn standalone reads once turns report limits', async () => {
    const accounts = [
      { name: 'Claude Work', provider: 'claude' as const, configDir: null, look: { color: 'blue' as const, icon: 'briefcase' as const } },
      { name: 'Claude Personal', provider: 'claude' as const, configDir: '~/.claude-personal', look: { color: 'orange' as const, icon: 'person' as const } },
      { name: 'Gemini', provider: 'gemini' as const, configDir: null, look: { color: 'green' as const, icon: 'star' as const } },
    ];
    h = await startHarness({ accounts, limitsPoll: { afterTurnMs: 20, intervalMs: 60_000 } });
    await h.setup({ WorkChat: 'Claude Work' });
    const workId = h.account('Claude Work').id;
    const personalId = h.account('Claude Personal').id;
    const gemId = h.account('Gemini').id;

    let claudeReads = 0;
    h.claude.readLimits = async (acc) => {
      claudeReads++;
      if (acc.id === personalId) {
        return { fiveHour: { usedPct: 0, resetsAt: null }, weekly: { usedPct: 10, resetsAt: '2099-01-07T00:00:00Z' } };
      }
      return { fiveHour: { usedPct: 50, resetsAt: '2099-01-01T00:00:00Z' }, weekly: { usedPct: 50, resetsAt: '2099-01-07T00:00:00Z' } };
    };
    h.gemini.readLimits = async () => ({
      fiveHour: { usedPct: 10, resetsAt: '2099-01-01T00:00:00Z' },
      weekly: { usedPct: 60, resetsAt: '2099-01-07T00:00:00Z' },
    });

    // Enable most_weekly across Personal and Gemini: Claude Personal has 90% left (read via readLimits) vs Gemini 40% left -> picks Personal!
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, handover: { mode: 'most_weekly', accounts: [personalId, gemId] } }) });
    h.claude.silent = true;
    h.scripts.set('WorkChat', (_p, ctx) => {
      if (h.chat('WorkChat').accountId === workId) {
        ctx.emit({ type: 'account_limit', resetsAt: '2099-01-01T00:00:00Z' });
        return '';
      }
      // Turn reports fresh limits on Personal: should not trigger another standalone readLimits after afterTurnMs.
      ctx.emit({ type: 'limits', fiveHour: { usedPct: 5, resetsAt: '2099-01-01T00:00:00Z' }, weekly: { usedPct: 11, resetsAt: '2099-01-07T00:00:00Z' } });
      return 'done on personal';
    });
    await h.cmd({ type: 'send', chatId: h.chat('WorkChat').id, text: 'move to best weekly' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'WorkChat' && t.result === 'done on personal'), 'moved to Personal');
    expect(h.chat('WorkChat').accountId).toBe(personalId);
    const readsAfterPick = claudeReads;
    expect(readsAfterPick).toBeGreaterThanOrEqual(1);
    await new Promise((r) => setTimeout(r, 60));
    expect(claudeReads).toBe(readsAfterPick); // turn limits kept standalone poll quiet
  });

  it('treats a single-model limit as model-only: keeps other models on the account, moves only to accounts with room for the same model, avoids walling sibling chats, supports one-click model switch, and clears on reset or success', async () => {
    const accounts = [
      { name: 'Claude Work', provider: 'claude' as const, configDir: null, look: { color: 'blue' as const, icon: 'briefcase' as const } },
      { name: 'Claude Personal', provider: 'claude' as const, configDir: '~/.claude-personal', look: { color: 'orange' as const, icon: 'person' as const } },
      { name: 'Gemini', provider: 'gemini' as const, configDir: null, look: { color: 'green' as const, icon: 'star' as const } },
    ];
    let now = Date.parse('2026-12-20T12:00:00Z');
    h = await startHarness({ accounts, now: () => now });
    const claudeModels = [
      { id: 'default', label: 'Default (Opus 5.5)', efforts: ['low', 'medium', 'high'] as const, contextWindow: 1_000_000 },
      { id: 'opus', label: 'Opus 5.5', efforts: ['low', 'medium', 'high'] as const, contextWindow: 1_000_000 },
      { id: 'fable', label: 'Fable', efforts: ['low', 'medium', 'high'] as const, contextWindow: 200_000 },
      { id: 'sonnet', label: 'Sonnet 5.5', efforts: ['low', 'medium', 'high'] as const, contextWindow: 200_000 },
    ].map((m) => ({ ...m, efforts: [...m.efforts] }));
    h.claude.probeAs['Claude Work'] = { models: claudeModels };
    h.claude.probeAs['Claude Personal'] = { models: claudeModels };
    await h.cmd({ type: 'rescan_accounts' });

    await h.setup({ Master: 'Gemini' });
    const workId = h.account('Claude Work').id;
    const personalId = h.account('Claude Personal').id;
    const gemId = h.account('Gemini').id;
    const projectId = h.engine.snapshot().projects[0]!.id;

    const open = (name: string, accountId: string, model: string) =>
      h.cmd<{ id: string }>({
        type: 'open_chat',
        projectId,
        taskId: null,
        parentId: null,
        name,
        accountId,
        model,
        effort: 'high',
        permissionMode: 'auto',
        firstMessage: null,
      });

    await open('Fable1', workId, 'fable');
    await open('Fable2', workId, 'fable');
    await open('Sonnet1', workId, 'sonnet');

    // Handover ON (most_weekly across Personal and Gemini). Gemini has 95% weekly left, Personal has 50% weekly left.
    const future = new Date(now + 3 * 24 * 3600_000).toISOString();
    h.claude.readLimits = async (acc) =>
      acc.id === personalId
        ? { fiveHour: { usedPct: 10, resetsAt: future }, weekly: { usedPct: 50, resetsAt: future }, models: { fable: { usedPct: 20, resetsAt: future } } }
        : { fiveHour: { usedPct: 31, resetsAt: future }, weekly: { usedPct: 42, resetsAt: future } };
    h.gemini.readLimits = async () => ({ fiveHour: { usedPct: 5, resetsAt: future }, weekly: { usedPct: 5, resetsAt: future } });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, handover: { mode: 'most_weekly', accounts: [personalId, gemId] } }) });

    // 1) Fable1 hits Fable limit on Work (while 5h=31%, 7d=42%):
    //    - Must move to Personal (same model 'fable'), NOT Gemini (even though Gemini has 95% weekly left!).
    //    - Work must NOT have account-level blockedUntil set.
    h.claude.silent = true;
    h.scripts.set('Fable1', (p, ctx) => {
      if (h.chat('Fable1').accountId === workId) {
        ctx.emit({ type: 'limits', fiveHour: { usedPct: 31, resetsAt: future }, weekly: { usedPct: 42, resetsAt: future } });
        ctx.emit({ type: 'account_limit', resetsAt: future, model: 'fable' });
        return '';
      }
      return `fable1 on ${h.chat('Fable1').accountId}: ${p}`;
    });
    await h.cmd({ type: 'send', chatId: h.chat('Fable1').id, text: 'write part 3' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Fable1' && t.result?.startsWith(`fable1 on ${personalId}`)), 'Fable1 moved to Personal');
    expect(h.chat('Fable1').accountId).toBe(personalId);
    expect(h.chat('Fable1').model).toBe('fable');
    const workLim = h.engine.snapshot().limits.find((l) => l.accountId === workId);
    expect(workLim?.blockedUntil ?? null).toBeNull();
    expect(workLim?.models?.fable?.blockedUntil).toBe(future);

    // 2) Req 1: Sonnet1 on Work continues on Work without moving!
    h.claude.silent = false;
    h.scripts.set('Sonnet1', () => 'sonnet still on work');
    await h.cmd({ type: 'send', chatId: h.chat('Sonnet1').id, text: 'check types' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Sonnet1' && t.result === 'sonnet still on work'), 'Sonnet1 stayed on Work');
    expect(h.chat('Sonnet1').accountId).toBe(workId);

    // 3) Req 3: Fable2 (idle on Work, same model 'fable') moves lazily to Personal BEFORE hitting the wall on Work!
    const fable2WorkTurns = () => h.turns.filter((t) => t.chat === 'Fable2' && h.chat('Fable2').accountId === workId).length;
    h.scripts.set('Fable2', (p) => `fable2 ok: ${p}`);
    await h.cmd({ type: 'send', chatId: h.chat('Fable2').id, text: 'lazy fable' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Fable2' && t.result === 'fable2 ok: lazy fable'), 'Fable2 moved lazily');
    expect(h.chat('Fable2').accountId).toBe(personalId);
    expect(fable2WorkTurns()).toBe(0);

    // 4) Req 2 (no account with room for Fable): Personal ALSO hits Fable limit -> Fable1 stops (does NOT silently switch to Gemini!),
    //    says Fable on Personal is full until reset, and one-click set_model({ resume: true }) switches to Opus on Personal and continues!
    h.claude.silent = true;
    let personalHits = 0;
    h.scripts.set('Fable1', (p, ctx) => {
      if (h.chat('Fable1').model === 'fable' && personalHits++ === 0) {
        ctx.emit({ type: 'account_limit', resetsAt: future, model: 'fable' });
        return '';
      }
      return `resumed on ${h.chat('Fable1').model}: ${p}`;
    });
    await h.cmd({ type: 'send', chatId: h.chat('Fable1').id, text: 'needs fable or switch' });
    await h.waitFor(() => h.chat('Fable1').state === 'account_limit', 'Fable1 stopped when no account has Fable');
    expect(h.chat('Fable1').accountId).toBe(personalId);
    expect(h.chat('Fable1').limitModel).toBe('fable');
    expect(h.chat('Fable1').limitResetsAt).toBe(future);
    expect(h.events.some((e) => e.type === 'notify' && e.chatId === h.chat('Fable1').id && /Fable/i.test(e.title + ' ' + e.body))).toBe(true);

    // Sibling Fable2 (also on Personal, model 'fable'): asking it fails immediately without hitting the CLI wall, and a tell is not lost.
    const turnsBeforeAsk = h.turns.length;
    const askRes = await h.engine.toolAsk(h.chat('Master').id, { chat: 'Fable2', message: 'ping', reason: 'test' });
    expect(askRes.isError).toBe(true);
    expect(askRes.text).toMatch(/Fable/i);
    expect(h.turns.length).toBe(turnsBeforeAsk);

    // One-click switch to Opus on the same account clears account_limit and continues the cut message!
    h.claude.silent = false;
    await h.cmd({ type: 'set_model', chatId: h.chat('Fable1').id, model: 'opus', resume: true });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Fable1' && t.result?.startsWith('resumed on opus:')), 'Fable1 continued on Opus');
    expect(h.chat('Fable1').accountId).toBe(personalId);
    expect(h.chat('Fable1').model).toBe('opus');
    expect(h.chat('Fable1').state).not.toBe('account_limit');
    expect(h.chat('Fable1').limitModel ?? null).toBeNull();

    // 5) Req 4 (early clear on successful turn with that model):
    //    Fable2 is at account_limit (Fable on Personal). User retries Fable2 and the turn succeeds -> clears Personal's Fable block!
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, handover: { mode: 'off', accounts: [] } }) });
    h.scripts.set('Fable2', () => 'fable works again');
    await h.cmd({ type: 'send', chatId: h.chat('Fable2').id, text: 'try fable again' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Fable2' && t.result === 'fable works again'), 'Fable2 succeeded early');
    const persLimAfter = h.engine.snapshot().limits.find((l) => l.accountId === personalId);
    expect(persLimAfter?.models?.fable?.blockedUntil ?? null).toBeNull();

    // 6) Req 4 (auto-reset on time) & Req 5 (persists across engine restart):
    //    Work still has models.fable blocked until `future`; persists across restart and clears once `now` passes `future`.
    const dataDir = h.dataDir;
    await h.close(true);
    h = await startHarness({ accounts, dataDir, now: () => now });
    const reloaded = h.engine.snapshot().limits.find((l) => l.accountId === workId);
    expect(reloaded?.models?.fable?.blockedUntil).toBe(future);
    now = Date.parse(future) + 5_000;
    // After reset, Fable on Work is open again (no block).
    await open('Fable3', workId, 'fable');
    h.scripts.set('Fable3', () => 'after reset ok');
    await h.cmd({ type: 'send', chatId: h.chat('Fable3').id, text: 'go after reset' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Fable3' && t.result === 'after reset ok'), 'Fable3 ran on Work after reset');
    expect(h.chat('Fable3').accountId).toBe(workId);
  });

  it('at a limit, a chat that manages others never moves to a local account; one that manages nobody does when the user ticked it', async () => {
    h = await startHarness({ accounts: WITH_OLLAMA });
    const { projectId } = await h.setup({ Lead: 'Claude Work', Alone: 'Claude Work' });
    const [work, ollama, gem] = ['Claude Work', 'Ollama', 'Gemini'].map((n) => h.account(n).id) as [string, string, string];
    await h.cmd({ type: 'open_chat', projectId, taskId: null, parentId: h.chat('Lead').id, name: 'Kid', accountId: work, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, handover: { mode: 'order', accounts: [ollama, gem] } }) });
    for (const name of ['Lead', 'Alone']) {
      h.scripts.set(name, (_p, ctx) => {
        if (h.chat(name).accountId !== work) return 'done';
        ctx.emit({ type: 'account_limit', resetsAt: '2099-01-01T00:00:00Z' });
        return '';
      });
      await h.cmd({ type: 'send', chatId: h.chat(name).id, text: 'go' });
      await h.waitFor(() => h.turns.some((t) => t.chat === name && t.result === 'done'), `${name} moved`);
    }
    expect([h.chat('Lead').accountId, h.chat('Alone').accountId]).toEqual([gem, ollama]);
  });

  it('moves a Gemini chat to another Gemini account by copying its conversation (WAL included), falls back to summary if agy cannot open it, and skips duplicate-email siblings on 5h-limit handover', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const home = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'orch-gem-move-'));
    const dupDir = path.join(home, '.gemini-dup');
    const twoDir = path.join(home, '.gemini-two');
    const threeDir = path.join(home, '.gemini-three');
    for (const d of [home, dupDir, twoDir, threeDir]) {
      fs.mkdirSync(path.join(d, '.gemini', 'antigravity-cli', 'conversations'), { recursive: true });
      fs.mkdirSync(path.join(d, '.gemini', 'antigravity-cli', 'brain'), { recursive: true });
    }
    const accounts = [
      { name: 'Gemini', provider: 'gemini' as const, configDir: null, look: { color: 'green' as const, icon: 'star' as const } },
      { name: 'Gemini Dup', provider: 'gemini' as const, configDir: dupDir, look: { color: 'purple' as const, icon: 'circle' as const } },
      { name: 'Gemini 2', provider: 'gemini' as const, configDir: twoDir, look: { color: 'teal' as const, icon: 'diamond' as const } },
      { name: 'Gemini 3', provider: 'gemini' as const, configDir: threeDir, look: { color: 'orange' as const, icon: 'person' as const } },
    ];
    h = await startHarness({ home, accounts });
    h.gemini.probeAs['Gemini'] = { email: 'one@example.com' };
    h.gemini.probeAs['Gemini Dup'] = { email: 'ONE@example.com' };
    h.gemini.probeAs['Gemini 2'] = { email: 'two@example.com' };
    h.gemini.probeAs['Gemini 3'] = { email: 'three@example.com' };
    await h.cmd({ type: 'rescan_accounts' });

    await h.setup({ Gem: 'Gemini' });
    const gem1Id = h.account('Gemini').id;
    const gemDupId = h.account('Gemini Dup').id;
    const gem2Id = h.account('Gemini 2').id;
    const gem3Id = h.account('Gemini 3').id;

    // Run one turn on Gemini so it has a real sessionId, then populate its SQLite DB (in WAL mode) + brain log.
    h.scripts.set('Gem', (p) => `ok: ${p}`);
    await h.cmd({ type: 'send', chatId: h.chat('Gem').id, text: 'start here' });
    await h.waitFor(() => h.chat('Gem').state === 'finished_unread', 'first turn');
    const sid = h.chat('Gem').sessionId!;
    expect(sid).toBeTruthy();

    const srcDbPath = path.join(home, '.gemini', 'antigravity-cli', 'conversations', `${sid}.db`);
    const srcDb = new DatabaseSync(srcDbPath);
    srcDb.exec("PRAGMA journal_mode = WAL; CREATE TABLE notes (v TEXT); INSERT INTO notes VALUES ('wal-row');");
    const srcBrainLog = path.join(home, '.gemini', 'antigravity-cli', 'brain', sid, '.system_generated', 'logs', 'transcript_full.jsonl');
    fs.mkdirSync(path.dirname(srcBrainLog), { recursive: true });
    fs.writeFileSync(srcBrainLog, '{"type":"USER_INPUT","content":"start here"}\n');

    // 1. Automatic 5h-limit handover on Gemini: skips Gemini Dup (same email) and copies conversation to Gemini 2!
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, handover: { mode: 'order', accounts: [gemDupId, gem2Id] } }) });
    h.gemini.silent = true;
    h.scripts.set('Gem', (p, ctx) => {
      if (h.chat('Gem').accountId === gem1Id) {
        ctx.emit({ type: 'account_limit', resetsAt: '2099-01-01T00:00:00Z' });
        return '';
      }
      return `continued on gem2: ${p}`;
    });
    await h.cmd({ type: 'send', chatId: h.chat('Gem').id, text: 'after 5h limit' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Gem' && t.result === 'continued on gem2: after 5h limit'), 'moved to Gemini 2');
    srcDb.close();

    expect(h.chat('Gem').accountId).toBe(gem2Id);
    expect(h.chat('Gem').sessionId).toBe(sid);
    // Copied DB on Gemini 2 has the uncheckpointed WAL row and source stayed untouched.
    const dstDbPath = path.join(twoDir, '.gemini', 'antigravity-cli', 'conversations', `${sid}.db`);
    const verify = new DatabaseSync(dstDbPath, { readOnly: true });
    expect(verify.prepare('SELECT v FROM notes').all()).toEqual([{ v: 'wal-row' }]);
    verify.close();
    expect(fs.existsSync(srcDbPath)).toBe(true);
    expect(fs.readFileSync(path.join(twoDir, '.gemini', 'antigravity-cli', 'brain', sid, '.system_generated', 'logs', 'transcript_full.jsonl'), 'utf8')).toContain('start here');

    // 2. Manual move from Gemini 2 to Gemini 3:
    // (a) A non-session-load error (e.g. typo in mcp_config.json or timeout) does NOT delete the copy: chat crashes and keeps the copy for retry!
    // (b) A typed SessionLoadError from session/load DOES clean up the copy and fall back to Orchestrator summary!
    h.gemini.silent = false;
    const origStart = h.gemini.start.bind(h.gemini);
    let startAttempt = 0;
    h.gemini.start = async (opts) => {
      if (opts.account.id === gem3Id && opts.resumeSessionId === sid) {
        startAttempt++;
        if (startAttempt === 1) throw new Error('Cannot read ~/.gemini/config/mcp_config.json: it is not valid JSON.');
        if (startAttempt === 2) throw new SessionLoadError('agy could not open the chat: conversation not found');
      }
      return origStart(opts);
    };
    const moved = await h.cmd<Chat>({ type: 'move_chat_account', chatId: h.chat('Gem').id, accountId: gem3Id });
    expect(moved.accountId).toBe(gem3Id);
    expect(moved.moved).toMatchObject({ mode: 'fork', why: 'user' });
    const dst3Db = path.join(threeDir, '.gemini', 'antigravity-cli', 'conversations', `${sid}.db`);
    expect(fs.existsSync(dst3Db)).toBe(true);

    let receivedPrompt = '';
    h.scripts.set('Gem', (p) => {
      receivedPrompt = p;
      return 'answered from summary';
    });
    // Attempt 1 (non-SessionLoadError): crashes, KEEPS copy on disk, keeps sessionId!
    await h.cmd({ type: 'send', chatId: h.chat('Gem').id, text: 'first try' });
    await h.waitFor(() => h.chat('Gem').state === 'crashed', 'crashed on mcp typo');
    expect(fs.existsSync(dst3Db)).toBe(true);
    expect(h.chat('Gem').sessionId).toBe(sid);

    // Attempt 2 (SessionLoadError): deletes copy and falls back to Orchestrator summary!
    await h.cmd({ type: 'send', chatId: h.chat('Gem').id, text: 'keep going' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Gem' && t.result === 'answered from summary'), 'fallback completed');
    expect(startAttempt).toBe(2);
    expect(fs.existsSync(dst3Db)).toBe(false); // cleaned up failed copy
    expect(receivedPrompt).toContain('Summary made by Flockwork');
    expect(receivedPrompt).toContain(path.join(twoDir, '.gemini', 'antigravity-cli', 'brain', sid));
    expect(receivedPrompt).toContain('keep going');
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('returning a Gemini chat A -> B -> A carries forward work done on B, restores A on open failure, handles first-turn exit, crash-safe plans, removal and manual edits', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const home = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'orch-gem-aba-'));
    const bDir = path.join(home, '.gemini-b');
    const cDir = path.join(home, '.gemini-c');
    for (const d of [home, bDir, cDir]) {
      fs.mkdirSync(path.join(d, '.gemini', 'antigravity-cli', 'conversations'), { recursive: true });
      fs.mkdirSync(path.join(d, '.gemini', 'antigravity-cli', 'brain'), { recursive: true });
    }
    const accounts = [
      { name: 'Gemini A', provider: 'gemini' as const, configDir: null, look: { color: 'green' as const, icon: 'star' as const } },
      { name: 'Gemini B', provider: 'gemini' as const, configDir: bDir, look: { color: 'teal' as const, icon: 'diamond' as const } },
      { name: 'Gemini C', provider: 'gemini' as const, configDir: cDir, look: { color: 'orange' as const, icon: 'person' as const } },
    ];
    h = await startHarness({ home, accounts });
    h.gemini.probeAs['Gemini A'] = { email: 'a@example.com' };
    h.gemini.probeAs['Gemini B'] = { email: 'b@example.com' };
    h.gemini.probeAs['Gemini C'] = { email: 'c@example.com' };
    await h.cmd({ type: 'rescan_accounts' });

    await h.setup({ Gem: 'Gemini A', Manual: 'Gemini A', ExitFirst: 'Gemini A' });
    const aId = h.account('Gemini A').id;
    const bId = h.account('Gemini B').id;
    const cId = h.account('Gemini C').id;

    const dbPathOf = (dir: string, sid: string) => path.join(dir, '.gemini', 'antigravity-cli', 'conversations', `${sid}.db`);
    const brainLogOf = (dir: string, sid: string) => path.join(dir, '.gemini', 'antigravity-cli', 'brain', sid, '.system_generated', 'logs', 'transcript_full.jsonl');
    const readNotes = (file: string) => {
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        return (db.prepare('SELECT v FROM notes ORDER BY rowid').all() as { v: string }[]).map((r) => r.v);
      } finally {
        db.close();
      }
    };
    const asideFilesIn = (dir: string) => [
      ...fs.readdirSync(path.join(dir, '.gemini', 'antigravity-cli', 'conversations')).filter((f) => f.includes('.orchestrator-aside-')),
      ...fs.readdirSync(path.join(dir, '.gemini', 'antigravity-cli', 'brain')).filter((f) => f.includes('.orchestrator-aside-')),
    ];

    // The state alone does not say it: a chat that nobody read is still finished from the turn before.
    const turn = async (name: string, text: string) => {
      await h.cmd({ type: 'send', chatId: h.chat(name).id, text });
      await h.waitFor(() => h.turns.some((t) => t.chat === name && t.prompt.includes(text) && t.result) && h.chat(name).state === 'finished_unread', `the end of "${text}"`);
    };

    // 1. Work on A: creates session sid and writes "said-on-a".
    h.scripts.set('Gem', (p) => `ok: ${p}`);
    await turn('Gem', 'hello on A');
    const sid = h.chat('Gem').sessionId!;
    {
      const db = new DatabaseSync(dbPathOf(home, sid));
      db.exec("CREATE TABLE notes (v TEXT); INSERT INTO notes VALUES ('said-on-a');");
      db.close();
    }
    fs.mkdirSync(path.dirname(brainLogOf(home, sid)), { recursive: true });
    fs.writeFileSync(brainLogOf(home, sid), '{"type":"USER_INPUT","content":"said-on-a"}\n');

    // Move A -> B, work on B so B's copy advances with "said-on-b".
    await h.cmd({ type: 'move_chat_account', chatId: h.chat('Gem').id, accountId: bId });
    await turn('Gem', 'work on B');
    {
      const db = new DatabaseSync(dbPathOf(bDir, sid));
      db.exec("PRAGMA journal_mode = WAL; INSERT INTO notes VALUES ('said-on-b');");
      db.close();
    }
    fs.appendFileSync(brainLogOf(bDir, sid), '{"type":"USER_INPUT","content":"said-on-b"}\n');

    // Move B -> A: A's untouched older copy is set aside in the same folder, B's newer copy replaces it.
    const backToA = await h.cmd<Chat>({ type: 'move_chat_account', chatId: h.chat('Gem').id, accountId: aId });
    expect(backToA.moved).toMatchObject({ mode: 'fork' });
    expect(backToA.sessionId).toBe(sid);
    expect(asideFilesIn(home).length).toBeGreaterThanOrEqual(2);
    expect(readNotes(dbPathOf(home, sid))).toEqual(['said-on-a', 'said-on-b']);
    expect(fs.readFileSync(brainLogOf(home, sid), 'utf8')).toContain('said-on-b');

    // Once the chat takes up work back on A, the set-aside files are deleted and A knows what was said on B.
    await turn('Gem', 'back on A');
    expect(asideFilesIn(home)).toEqual([]);
    expect(readNotes(dbPathOf(home, sid))).toEqual(['said-on-a', 'said-on-b']);

    // 2. Move A -> B -> A again, where agy on A rejects session/load (SessionLoadError) -> old copy on A is put back intact, falls back to summary.
    await h.cmd({ type: 'move_chat_account', chatId: h.chat('Gem').id, accountId: bId });
    await turn('Gem', 'more on B');
    {
      const db = new DatabaseSync(dbPathOf(bDir, sid));
      db.exec("INSERT INTO notes VALUES ('said-on-b-round-2');");
      db.close();
    }
    const origStart = h.gemini.start.bind(h.gemini);
    let rejectOnce = true;
    h.gemini.start = async (opts) => {
      if (opts.account.id === aId && opts.resumeSessionId === sid && rejectOnce) {
        rejectOnce = false;
        throw new SessionLoadError('agy could not open the chat: incompatible session');
      }
      return origStart(opts);
    };
    await h.cmd({ type: 'move_chat_account', chatId: h.chat('Gem').id, accountId: aId });
    let fallbackPrompt = '';
    h.scripts.set('Gem', (p) => {
      fallbackPrompt = p;
      return 'recovered on A';
    });
    await h.cmd({ type: 'send', chatId: h.chat('Gem').id, text: 'continue after reject' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Gem' && t.result === 'recovered on A'), 'fallback on A');
    expect(asideFilesIn(home)).toEqual([]);
    expect(readNotes(dbPathOf(home, sid))).toEqual(['said-on-a', 'said-on-b']);
    expect(fallbackPrompt).toContain('Summary made by Flockwork');
    h.gemini.start = origStart;

    // 3. Exit inside the first turn on a copied session before sessionOpened (Fault #1 & #2):
    // First test a killed process (SIGKILL) keeps the copy; then a non-zero exit before opening clears r.given, falls back, and delivers the user's message with the summary!
    h.scripts.set('ExitFirst', (p) => `ok: ${p}`);
    await turn('ExitFirst', 'seed exit test');
    const sidExit = h.chat('ExitFirst').sessionId!;
    {
      const db = new DatabaseSync(dbPathOf(home, sidExit));
      db.exec("CREATE TABLE notes (v TEXT); INSERT INTO notes VALUES ('seed');");
      db.close();
    }
    await h.cmd({ type: 'move_chat_account', chatId: h.chat('ExitFirst').id, accountId: bId });
    // Killed process (SIGKILL) must NOT delete copy or fall back.
    h.gemini.silent = true;
    let firstPromptOnExit = true;
    let exitFallbackPrompt = '';
    h.scripts.set('ExitFirst', (p, ctx) => {
      if (firstPromptOnExit) {
        firstPromptOnExit = false;
        ctx.emit({ type: 'exit', code: null, signal: 'SIGKILL', error: 'killed' });
        return '';
      }
      if (h.chat('ExitFirst').sessionId === sidExit) {
        ctx.emit({ type: 'exit', code: 1, error: 'conversation not found' });
        return '';
      }
      exitFallbackPrompt = p;
      return 'delivered after exit fallback';
    });
    await h.cmd({ type: 'send', chatId: h.chat('ExitFirst').id, text: 'killed try' });
    await h.waitFor(() => h.chat('ExitFirst').state === 'crashed', 'crashed on SIGKILL');
    expect(fs.existsSync(dbPathOf(bDir, sidExit))).toBe(true); // copy kept!

    // Non-zero exit before session opened inside first turn -> clears r.given, restores owner's message, sends it with the summary!
    h.gemini.silent = false;
    await h.cmd({ type: 'send', chatId: h.chat('ExitFirst').id, text: 'must arrive with summary' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'ExitFirst' && t.result === 'delivered after exit fallback'), 'message arrived with summary');
    expect(fs.existsSync(dbPathOf(bDir, sidExit))).toBe(false);
    expect(exitFallbackPrompt).toContain('Summary made by Flockwork');
    expect(exitFallbackPrompt).toContain('must arrive with summary');

    // 4. Separate chat on A -> B -> second move B -> C before first turn deletes B's copy only after C commits,
    //    AND removing a chat after A -> B -> A before its first turn keeps B's newer copy on A and removes set-aside files;
    //    AND manual edit on A while chat is on B leaves A untouched and uses summary;
    //    AND an unfinished write-ahead geminiPlan in SQLite is undone on engine restart.
    h.scripts.set('Manual', (p) => `ok: ${p}`);
    await turn('Manual', 'start manual');
    const sid2 = h.chat('Manual').sessionId!;
    {
      const db = new DatabaseSync(dbPathOf(home, sid2));
      db.exec("CREATE TABLE notes (v TEXT); INSERT INTO notes VALUES ('before-leave');");
      db.close();
    }
    fs.mkdirSync(path.dirname(brainLogOf(home, sid2)), { recursive: true });
    fs.writeFileSync(brainLogOf(home, sid2), '{"type":"USER_INPUT","content":"before-leave"}\n');
    await h.cmd({ type: 'move_chat_account', chatId: h.chat('Manual').id, accountId: bId });
    expect(fs.existsSync(dbPathOf(bDir, sid2))).toBe(true);
    // Second move B -> C before first turn on B: C gets copy from A, B's unstarted copy is removed after commit.
    await h.cmd({ type: 'move_chat_account', chatId: h.chat('Manual').id, accountId: cId });
    expect(fs.existsSync(dbPathOf(cDir, sid2))).toBe(true);
    expect(fs.existsSync(dbPathOf(bDir, sid2))).toBe(false);
    await turn('Manual', 'work on C');
    {
      const db = new DatabaseSync(dbPathOf(cDir, sid2));
      db.exec("INSERT INTO notes VALUES ('from-c');");
      db.close();
    }
    // Simulate a crash mid-move back to A: write a pending geminiPlan with an already-set-aside file + partial copy into SQLite, restart engine -> undone cleanly!
    const dataDir = h.dataDir;
    const manualChatId = h.chat('Manual').id;
    const asideDb = path.join(home, '.gemini', 'antigravity-cli', 'conversations', `.orchestrator-aside-${sid2}-crash.db`);
    fs.renameSync(dbPathOf(home, sid2), asideDb);
    fs.writeFileSync(dbPathOf(home, sid2), 'partial-copy');
    await h.close(true);
    {
      const st = new Store(dataDir);
      const prev = st.handoff(manualChatId) ?? {};
      st.putHandoff(manualChatId, {
        ...prev,
        geminiPlan: {
          sourceAccountId: cId,
          sourceSessionId: sid2,
          sourceDbPath: dbPathOf(cDir, sid2),
          copiedDbPath: dbPathOf(home, sid2),
          copiedBrainPath: null,
          aside: [{ origPath: dbPathOf(home, sid2), asidePath: asideDb }],
        },
      });
      st.close();
    }
    h = await startHarness({ home, accounts, dataDir });
    // Startup undid the unfinished plan: partial copy gone, A's untouched original restored!
    expect(asideFilesIn(home)).toEqual([]);
    expect(readNotes(dbPathOf(home, sid2))).toEqual(['before-leave']);

    // Now move C -> A for real (sets A aside, puts C's newer copy on A) and REMOVE the chat before its first turn on A:
    // A MUST keep C's newer copy ('from-c') and delete the obsolete set-aside file (Fault #4)!
    await h.cmd({ type: 'move_chat_account', chatId: manualChatId, accountId: aId });
    expect(asideFilesIn(home).length).toBeGreaterThanOrEqual(1);
    await h.cmd({ type: 'remove_chat', chatId: manualChatId });
    expect(asideFilesIn(home)).toEqual([]);
    expect(readNotes(dbPathOf(home, sid2))).toEqual(['before-leave', 'from-c']);

    // Owner edits A's copy by hand while a fresh chat is on B -> returning B -> A leaves A untouched and uses summary.
    const projectId = h.engine.snapshot().projects[0]!.id;
    const editedChat = await h.cmd<Chat>({
      type: 'open_chat',
      projectId,
      taskId: null,
      parentId: null,
      name: 'Edited',
      accountId: aId,
      model: 'sonnet',
      effort: null,
      permissionMode: 'auto',
      firstMessage: null,
    });
    h.scripts.set('Edited', (p) => `ok: ${p}`);
    await turn('Edited', 'start edited');
    const sid3 = h.chat('Edited').sessionId!;
    {
      const db = new DatabaseSync(dbPathOf(home, sid3));
      db.exec("CREATE TABLE notes (v TEXT); INSERT INTO notes VALUES ('before-leave');");
      db.close();
    }
    await h.cmd({ type: 'move_chat_account', chatId: editedChat.id, accountId: bId });
    await turn('Edited', 'work on B');
    {
      const db = new DatabaseSync(dbPathOf(home, sid3));
      db.exec("INSERT INTO notes VALUES ('owner-manual-edit');");
      db.close();
    }
    const backManual = await h.cmd<Chat>({ type: 'move_chat_account', chatId: editedChat.id, accountId: aId });
    expect(backManual.moved).toMatchObject({ mode: 'brief' });
    expect(asideFilesIn(home)).toEqual([]);
    expect(readNotes(dbPathOf(home, sid3))).toEqual(['before-leave', 'owner-manual-edit']);

    fs.rmSync(home, { recursive: true, force: true });
  });
});

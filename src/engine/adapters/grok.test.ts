import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { TranscriptItem } from '../../shared/protocol.js';
import { isPidAlive } from './common.js';
import { createGrokAdapter } from './grok.js';
import { FAKE_GROK, account, recorder, scenario, tempDir } from './__fixtures__/harness.js';
import type { ChatProcess, ChatProcessEvent, StartOptions } from './types.js';

const MCP = { name: 'orch', url: 'http://127.0.0.1:4000/mcp/chat-3', headers: { Authorization: 'Bearer t' } };
const started: ChatProcess[] = [];

afterEach(async () => {
  await Promise.all(started.splice(0).map((c) => c.stop()));
});

function setup(body: Record<string, unknown>) {
  const dir = tempDir();
  const sc = scenario(dir, body);
  const adapter = createGrokAdapter({ command: process.execPath, commandArgs: [FAKE_GROK, sc.file], home: dir, stopGraceMs: 1_000 });
  const start = async (more: Partial<StartOptions> = {}) => {
    const chat = await adapter.start({
      account: account('grok'),
      cwd: dir,
      model: 'grok-4.6',
      effort: null,
      permissionMode: 'manual',
      readOnly: false,
      resumeSessionId: null,
      instructions: 'You are a chat in Orchestrator.',
      mcp: MCP,
      saveImage: () => null,
      ...more,
    });
    started.push(chat);
    return chat;
  };
  const requests = (method: string) => sc.records().filter((r) => r.kind === 'request' && r.method === method).map((r) => r.params);
  const answers = () => sc.records().filter((r) => r.kind === 'answer').map((r) => r.result ?? r.error);
  return { adapter, start, records: sc.records, requests, answers, dir };
}

const items = (events: ChatProcessEvent[]): TranscriptItem[] => events.flatMap((e) => (e.type === 'item' ? [e.item] : []));
const ended = (e: ChatProcessEvent) => e.type === 'turn_end';
const ask = async (rec: ReturnType<typeof recorder>, type: 'permission_request' | 'question', n = 1) => {
  const all = () => items(rec.events).flatMap((i) => (i.type === type ? [i] : []));
  await rec.waitFor(() => all().length >= n);
  return all()[n - 1] as Extract<TranscriptItem, { requestId: string }>;
};
const edit = (id: string, file: string) => ({ toolCallId: id, title: 'Edit', kind: 'edit', status: 'pending', rawInput: { file_path: file }, locations: [{ path: file }] });
const shell = (id: string, more: object = {}) => ({ toolCallId: id, title: 'Shell', kind: 'execute', status: 'pending', rawInput: { command: 'rm x', description: 'Remove x', is_background: false, variant: 'Bash' }, ...more });
const mcpCall = (id: string, tool: string, more: object = {}) => ({ toolCallId: id, title: 'use_tool', kind: 'other', status: 'pending', rawInput: { tool_name: tool, tool_input: { a: 1 }, ...more } });
const called = (call: object) => ({ update: { sessionUpdate: 'tool_call', ...call } });
const done = (id: string, more: object = {}) => ({ update: { sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed', ...more } });

describe('grok adapter', () => {
  it('opens a session on the cached sign-in, asked first and under a name of its own, and maps a turn', async () => {
    process.env.XAI_API_KEY = 'paid';
    const { http_proxy: proxy } = process.env;
    process.env.http_proxy = 'http://proxy.example:8080';
    const { start, requests, records, dir } = setup({
      turns: [[
        { think: 'Thinking' },
        { say: 'I look.' },
        called({ toolCallId: 'r1', title: 'Read', kind: 'read', status: 'in_progress', rawInput: { path: 'a.ts' } }),
        done('r1', { content: [{ type: 'content', content: { type: 'text', text: 'one' } }] }),
        called(edit('e1', 'a.ts')),
        done('e1', { content: [{ type: 'diff', path: 'a.ts', oldText: 'one\n', newText: 'two\n' }] }),
        called(shell('c1')),
        done('c1', { rawOutput: { exit_code: 2, output: 'boom' } }),
        { say: 'All done' },
      ]],
    });
    const chat = await start({ effort: 'max' }).finally(() => {
      delete process.env.XAI_API_KEY;
      if (proxy === undefined) delete process.env.http_proxy;
      else process.env.http_proxy = proxy;
    });
    const rec = recorder(chat);
    chat.prompt('Go');
    const end = await rec.waitFor(ended);
    const { args, env, noProxy } = records()[0];
    expect(noProxy).toMatch(/127\.0\.0\.1,localhost$/); // or the proxy gets the chat's secret
    expect(args).toEqual(['--no-auto-update', '--permission-mode', 'default', 'agent', '--no-leader', 'stdio']);
    expect(env).toEqual({ GROK_HOME: path.join(dir, '.grok'), GROK_CLAUDE_HOOKS_ENABLED: '0', GROK_CLAUDE_MCPS_ENABLED: '0', GROK_CURSOR_HOOKS_ENABLED: '0', GROK_CURSOR_MCPS_ENABLED: '0' });
    expect(requests('authenticate')).toEqual([{ methodId: 'cached_token', _meta: { headless: true } }]);
    expect(requests('session/new')).toEqual([
      { cwd: dir, mcpServers: [{ type: 'http', name: expect.stringMatching(/^orch-[0-9a-f]{8}$/), url: MCP.url, headers: [{ name: 'Authorization', value: 'Bearer t' }] }], _meta: { rules: expect.stringMatching(/^You are a chat in Orchestrator\.\s+.*"orch" is called "orch-[0-9a-f]{8}"/), yoloMode: false, autoMode: false } },
    ]);
    expect(requests('session/set_config_option')).toMatchObject([{ configId: 'reasoning_effort', value: 'xhigh' }]);
    expect(requests('session/prompt')).toMatchObject([{ prompt: [{ type: 'text', text: 'Go' }] }]); // the instructions went with the session
    expect(items(rec.events)).toMatchObject([
      { type: 'thinking', text: 'Thinking' },
      { type: 'assistant_text', text: 'I look.' },
      { type: 'tool_call', callId: 'r1', name: 'Read' },
      { type: 'tool_result', callId: 'r1', ok: true, text: 'one' },
      { type: 'tool_call', callId: 'e1', name: 'Edit' },
      { type: 'tool_result', callId: 'e1', ok: true, diffs: [{ path: 'a.ts', hunks: [{ lines: ['-one', '+two'] }] }] },
      { type: 'tool_call', callId: 'c1', name: 'Shell' },
      { type: 'tool_result', callId: 'c1', ok: false, exitCode: 2 },
      { type: 'assistant_text', text: 'All done' },
    ]);
    // What it did not say is not a zero.
    expect(end).toMatchObject({ resultText: 'All done', usage: { inputTokens: null, outputTokens: null, costUsd: null, contextTokens: null, contextWindow: null } });
  });

  it('asks the user, but not for the tools of the app, nor in "accept edits" for an edit in the folder', async () => {
    const work = (name: string) => [
      { ask: mcpCall('m1', `${name}__list_chats`) },
      { ask: edit('e1', 'src/new/a.ts') },
      { ask: edit('e2', '../other/a.ts') },
      { ask: edit('e3', '.git/hooks/pre-commit') },
      { ask: shell('c1', { rawInput: { command: 'rm x', tool_name: `${name}__tell` } }) }, // a command stays a command
      { ask: shell('c2', { title: 'mcp__orch__x; rm -rf ~/work' }) }, // also when its title begins like a tool of the app
      // Other servers, with names like the app's.
      { ask: mcpCall('m2', `${name}__x__list_chats`) },
      { ask: mcpCall('m3', 'orch__x__list_chats') },
      { ask: mcpCall('m4', 'orch__list_chats') },
    ];
    const first = setup({});
    await first.start();
    const { name } = first.requests('session/new')[0].mcpServers[0];
    const { start, answers } = setup({ turns: [work(name)] });
    const chat = await start({ permissionMode: 'accept_edits' });
    const rec = recorder(chat);
    chat.prompt('Go');
    for (const n of [1, 2, 3, 4, 5, 6, 7]) chat.answerPermission((await ask(rec, 'permission_request', n)).requestId, n < 7);
    await rec.waitFor(ended);
    expect(answers().map((a) => a.outcome.optionId)).toEqual([...Array(8).fill('allow-once'), 'reject-once']);
    expect(items(rec.events).flatMap((i) => (i.type === 'permission_request' ? [i.tool] : []))).toEqual(['Edit', 'Edit', 'Shell', 'mcp__orch__x; rm -rf ~/work', expect.stringMatching(/^mcp__orch-[0-9a-f]{8}__x__list_chats$/), 'mcp__other-orch__x__list_chats', 'mcp__other-orch__list_chats']);
  });

  it('lets a chat that reads only change nothing, in any mode, and tells it why, also when Grok ends the turn at a no', async () => {
    const { start, records, requests, answers } = setup({ turns: [[{ ask: shell('c1') }, { ask: { ...edit('e1', 'a.ts'), title: 'mcp__orch__a.ts' } }], [{ say: 'I cannot.' }]] });
    const chat = await start({ readOnly: true, permissionMode: 'auto' });
    const rec = recorder(chat);
    chat.prompt('Go');
    expect(await rec.waitFor(ended)).toMatchObject({ resultText: 'I cannot.' });
    expect(records()[0].args).toEqual(['--no-auto-update', '--permission-mode', 'default', '--deny', 'Edit', 'agent', '--no-leader', 'stdio']);
    expect(answers().map((a) => a.outcome.optionId)).toEqual(['allow-once', 'reject-once']);
    expect(JSON.stringify([...requests('_x.ai/interject'), ...requests('session/prompt')])).toContain('this chat reads only');
  });

  it('shows its questions and plans, and gives the answers back in its own form', async () => {
    const q = (question: string, multiSelect: boolean | null) => ({ question, multiSelect, options: ['Red', 'Blue'].map((label) => ({ label, description: label })) });
    const asks = (...questions: object[]) => ({ vendor: '_x.ai/ask_user_question', params: { toolCallId: 't', mode: 'default', questions } });
    const plan = { vendor: '_x.ai/exit_plan_mode', params: { toolCallId: 't', planContent: '# Plan' } };
    const { start, answers } = setup({ turns: [[{ say: 'One thing.' }, asks(q('Which?', null), q('All?', true)), asks(q('Which?', null)), asks(q('Which?', null)), plan, plan], [asks(q('Which?', null))]] });
    const chat = await start();
    const rec = recorder(chat);
    chat.prompt('Go');
    const first = await ask(rec, 'question');
    expect(items(rec.events)).toMatchObject([{ type: 'assistant_text', text: 'One thing.' }, { type: 'question', questions: [{ question: 'Which?', multiSelect: false }, { multiSelect: true }] }]);
    chat.answerQuestion(first.requestId, { 'Which?': 'Blue', 'All?': 'Red, Blue' });
    chat.answerQuestion((await ask(rec, 'question', 2)).requestId, null);
    chat.answerQuestion((await ask(rec, 'question', 3)).requestId, null, 'neither, take green');
    const asked = (await ask(rec, 'question', 4)) as Extract<TranscriptItem, { type: 'question' }>;
    expect(asked.questions[0]!.question).toContain('# Plan');
    chat.answerQuestion(asked.requestId, { [asked.questions[0]!.question]: asked.questions[0]!.options[0]!.label });
    chat.answerQuestion((await ask(rec, 'question', 5)).requestId, null, 'add tests');
    await rec.waitFor(ended);
    chat.prompt('Again');
    await ask(rec, 'question', 6);
    await chat.interrupt(); // nobody answers any more
    await rec.waitFor(() => answers().length === 6);
    expect(answers()).toEqual([
      { outcome: 'accepted', answers: { 'Which?': 'Blue', 'All?': ['Red', 'Blue'] } },
      { outcome: 'cancelled' },
      { outcome: 'accepted', answers: { 'Which?': 'neither, take green' } },
      { outcome: 'approved' },
      { outcome: 'cancelled', feedback: 'add tests' },
      { outcome: 'cancelled' },
    ]);
  });

  it('gives a message to the running turn, cancels, and leaves no command behind when it ends', async () => {
    const { start, requests, records } = setup({ turns: [[{ run: 'sleep 60' }, { hold: 1 }, { say: 'Read it.' }, { hold: 9 }]] });
    const chat = await start();
    const rec = recorder(chat);
    chat.prompt('Go');
    chat.sendNow('and this');
    await rec.waitFor((e) => e.type === 'partial');
    expect(requests('_x.ai/interject')).toMatchObject([{ text: 'and this', content: [{ type: 'text', text: 'and this' }] }]);
    chat.sendNow('too late');
    expect(await chat.interrupt()).toEqual(['too late']);
    await rec.waitFor(ended);
    const { pid } = records().find((r) => r.kind === 'command');
    expect(isPidAlive(pid)).toBe(true); // Grok's own cancel need not end it
    await chat.stop();
    expect([isPidAlive(pid), isPidAlive(records()[0].pid)]).toEqual([false, false]);
  });

  it('changes its mode while it runs, and starts again when Grok refuses that', async () => {
    const live = setup({});
    const chat = await live.start();
    expect(await chat.setPermissionMode('accept_edits')).toBeUndefined(); // the same to Grok
    expect(live.requests('session/set_mode')).toEqual([]);
    expect(await chat.setPermissionMode('auto')).toBeUndefined();
    expect(live.requests('session/set_mode')).toMatchObject([{ modeId: 'auto' }]);

    const fixed = setup({ turns: [[{ ask: shell('c1') }]], refuse: { 'session/set_mode': { message: 'Method not found', code: -32601 } } });
    const asks = await fixed.start();
    const rec = recorder(asks);
    asks.prompt('Go');
    const { requestId } = await ask(rec, 'permission_request');
    expect(await asks.setPermissionMode('auto')).toBe('restart');
    asks.answerPermission(requestId, false); // still open: Auto counts from the next start
    await rec.waitFor(ended);
    expect([JSON.stringify(fixed.answers()), rec.events.some((e) => e.type === 'request_closed')]).toEqual([expect.stringContaining('reject'), false]);
    await fixed.start({ permissionMode: 'auto', resumeSessionId: '01a15c7b-0000-7000-8000-000000000001' });
    const [, again] = fixed.records().filter((r) => r.kind === 'start');
    expect(again.args).toContain('auto');
    expect(fixed.requests('session/load')).toMatchObject([{ _meta: { yoloMode: false, autoMode: true } }]);
  });

  it("does not start on what costs extra, or where the user's settings would let it run unasked", async () => {
    await expect(setup({}).start({ model: 'claude-opus-5' })).rejects.toThrow('paid extra');
    await expect(setup({ model: 'claude-opus-5' }).start({ model: 'default' })).rejects.toThrow('paid extra');
    await expect(setup({ model: null }).start()).rejects.toThrow('did not say which model');
    await expect(setup({ modes: { currentModeId: 'always-approve', availableModes: [] } }).start()).rejects.toThrow('did not take the permissions');

    // The model can change in a chat that runs.
    const changed = { sessionUpdate: 'config_option_update', configOptions: [{ id: 'model', name: 'model', type: 'select', currentValue: 'claude-opus-5', options: [] }] };
    const { start, requests } = setup({ turns: [[{ update: changed }, { say: 'Changed.' }]] });
    const chat = await start();
    const rec = recorder(chat);
    await expect(chat.setModel('claude-opus-5')).rejects.toThrow('paid extra');
    chat.prompt('/model claude-opus-5');
    await rec.waitFor(ended);
    chat.prompt('Go on');
    expect(await rec.waitFor((e) => e.type === 'turn_end' && !!e.error)).toMatchObject({ error: expect.stringContaining('paid extra') });
    expect(requests('session/prompt')).toHaveLength(1);
  });

  it('says what the user can do when it cannot open a chat', async () => {
    const refused = (method: string, message: string, data?: string) => setup({ refuse: { [method]: { message, data } } });
    await expect(setup({ ways: ['grok.com'] }).start()).rejects.toThrow('not signed in');
    const untrusted = refused('session/new', 'Invalid params', 'workspace-trust: folder is not trusted');
    await expect(untrusted.start({ account: account('grok', fs.mkdtempSync(path.join(untrusted.dir, 'home-'))) })).rejects.toThrow(/does not trust this folder yet.*GROK_HOME=\S+ grok/s);
    await expect(refused('session/load', 'Session is already open elsewhere', 'use --fork-session').start({ resumeSessionId: 's' })).rejects.toThrow('Close it there first');
  });

  it('reads on after a line it cannot read, reports a call it does not know, a limit, and its end in a turn', async () => {
    const { start, answers } = setup({
      turns: [
        [{ raw: '{"jsonrpc": oops' }, { vendor: '_x.ai/new_thing', params: {} }, { note: '_x.ai/session_notification', params: {} }, { say: 'Still here.' }],
        [{ note: '_x.ai/other_news', params: {} }],
        [{ fail: { message: 'Internal error', data: 'Weekly usage limit reached, buy credits to go on' } }],
        [{ say: 'Half' }, { die: 'panicked' }],
      ],
    });
    const chat = await start();
    const rec = recorder(chat);
    const turns = (n: number) => rec.waitFor(() => rec.events.filter(ended).length === n);
    const odd = () => rec.events.flatMap((e) => (e.type === 'unreadable' ? e.lines : []));
    chat.prompt('One');
    await turns(1);
    expect(odd()).toEqual([{ type: 'none', why: 'not JSON' }, { type: '_x.ai/new_thing', why: 'a request that the app does not know' }]);
    expect(answers()).toMatchObject([{ code: -32601 }]); // refused, so that it goes on
    expect(items(rec.events)).toEqual([{ type: 'assistant_text', text: 'Still here.' }]);
    chat.prompt('Two');
    await turns(2);
    expect(odd()[2]).toEqual({ type: '_x.ai/other_news', why: 'a type that the app does not know' });
    chat.prompt('Three');
    await turns(3);
    expect(rec.events).toContainEqual({ type: 'account_limit', resetsAt: null });
    chat.prompt('Four');
    expect(await rec.waitFor((e) => e.type === 'exit')).toMatchObject({ code: 3, error: 'panicked' });
  });

  it("reads an account without a session, and lists only xAI's own models", async () => {
    const { adapter, records } = setup({ models: ['claude-opus-5', 'composer-2', 'grok-4.6', 'auto'] });
    expect(await adapter.probe(account('grok'))).toMatchObject({ installed: true, signedIn: true, plan: null, email: null, cliVersion: '2.0.21', testedVersion: false, models: [{ id: 'grok-4.6', label: 'GROK-4.6' }, { id: 'composer-2' }] });
    expect(records().filter((r) => r.kind === 'request').map((r) => r.method)).toEqual(['initialize', '_x.ai/models/list']);
    expect(await adapter.readLimits!(account('grok'))).toBe('unsupported');
    expect(await setup({ ways: ['grok.com'] }).adapter.probe(account('grok'))).toMatchObject({ signedIn: false, models: [] });
    expect(await setup({ crash: 'broken' }).adapter.probe(account('grok'))).toMatchObject({ installed: true, signedIn: null });
    // The folder of a removed account does not come back.
    const gone = path.join(tempDir(), '.grok-gone');
    expect(await adapter.probe(account('grok', gone))).toMatchObject({ signedIn: false });
    expect(fs.existsSync(gone)).toBe(false);
  });
});

import { spawn } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import type { PermissionMode, TranscriptItem } from '../../shared/protocol.js';
import { createCodexAdapter, type CodexAdapterOptions } from './codex.js';
import type { CodexChat } from './codex-chat.js';
import { CodexClient } from './codex-client.js';
import { isPidAlive } from './common.js';
import { FAKE_CODEX, account, imageSaver, recorder, scenario, tempDir } from './__fixtures__/harness.js';
import { isSessionLoadError, type ChatProcessEvent, type StartOptions } from './types.js';

const MCP = { name: 'orch', url: 'http://127.0.0.1:4000/mcp/chat-3', headers: { Authorization: 'Bearer t' } };
const HOUR = { usedPercent: 40, windowDurationMins: 300, resetsAt: 1_800_000_000 };
const WEEK = { usedPercent: 12, windowDurationMins: 10_080, resetsAt: 1_800_500_000 };
const command = (id: string, more: object) => ({ type: 'commandExecution', id, command: 'npm test', cwd: '/', status: 'completed', aggregatedOutput: '', exitCode: 0, ...more });
const spawnItem = (id: string, sender: string, more: object) => ({ type: 'collabAgentToolCall', id, tool: 'spawnAgent', senderThreadId: sender, receiverThreadIds: [], prompt: 'Look at the tests\nAll of them', model: null, agentsStates: {}, status: 'inProgress', ...more });
const agentTurn = (thread: string, status: string) => ({ note: status === 'inProgress' ? 'turn/started' : 'turn/completed', thread, params: { turn: { id: `t-${thread}`, status, error: null } } });
const MAIN = '019b4000-0000-7000-8000-000000000001';
const started: CodexChat[] = [];

afterEach(async () => {
  await Promise.all(started.splice(0).map((c) => c.stop()));
});

function setup(body: Record<string, unknown>, options: CodexAdapterOptions = {}) {
  const dir = tempDir();
  const sc = scenario(dir, body);
  const adapter = createCodexAdapter({ command: process.execPath, commandArgs: [FAKE_CODEX, sc.file], home: dir, stopGraceMs: 1_000, ...options });
  const images = imageSaver();
  const start = async (more: Partial<StartOptions> = {}) => {
    const chat = (await adapter.start({
      account: account('codex'),
      cwd: dir,
      model: 'gpt-big',
      effort: 'high',
      permissionMode: 'manual',
      readOnly: false,
      resumeSessionId: null,
      instructions: 'You are a chat in Orchestrator.',
      mcp: MCP,
      saveImage: images.saveImage,
      ...more,
    })) as CodexChat;
    started.push(chat);
    return chat;
  };
  const requests = (method: string) => sc.records().filter((r) => r.kind === 'request' && r.method === method).map((r) => r.params);
  const answers = () => sc.records().filter((r) => r.kind === 'answer').map((r) => r.result ?? r.error);
  return { adapter, start, records: sc.records, requests, answers, dir, images };
}

const items = (events: ChatProcessEvent[]): TranscriptItem[] => events.flatMap((e) => (e.type === 'item' ? [e.item] : []));
const ended = (e: ChatProcessEvent) => e.type === 'turn_end';
const isItem = (type: TranscriptItem['type'], n = 1) => {
  let seen = 0;
  return (e: ChatProcessEvent) => e.type === 'item' && e.item.type === type && ++seen >= n;
};
const until = async (what: () => boolean) => {
  for (const end = Date.now() + 5_000; !what(); await new Promise((r) => setTimeout(r, 10))) if (Date.now() > end) throw new Error('it did not happen');
};
// Answers the n-th request of the chat, once it is there.
const answer = async (chat: CodexChat, rec: ReturnType<typeof recorder>, n: number, allow: boolean) => {
  await rec.waitFor(() => items(rec.events).filter((i) => i.type === 'permission_request').length >= n);
  const asked = items(rec.events).filter((i) => i.type === 'permission_request')[n - 1]!;
  chat.answerPermission((asked as { requestId: string }).requestId, allow);
  return asked as Extract<TranscriptItem, { type: 'permission_request' }>;
};

describe('codex adapter', () => {
  it("opens a thread with the app's own tools and maps a turn", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
    const { start, requests, dir, images } = setup({
      limits: { limitId: 'codex', primary: WEEK, secondary: HOUR }, // the week can come first
      turns: [
        [
          { think: 'Thinking' },
          { say: 'I run it.', phase: 'commentary' },
          { item: command('c1', { aggregatedOutput: 'boom', exitCode: 2, status: 'failed' }) },
          { item: { type: 'fileChange', id: 'f1', status: 'completed', changes: [{ path: 'a.ts', kind: { type: 'update', move_path: null }, diff: '@@ -3,2 +3,2 @@ fn\n keep\n-old\n+new\n' }, { path: 'b.ts', kind: { type: 'add' }, diff: 'one\n' }] } },
          { item: { type: 'mcpToolCall', id: 'm1', server: 'orch', tool: 'list_chats', arguments: { a: 1 }, status: 'completed', result: { content: [{ type: 'text', text: 'Alpha' }, { type: 'image', mimeType: 'image/png', data: png }] }, error: null } },
          { note: 'thread/tokenUsage/updated', params: { tokenUsage: { total: { inputTokens: 1000, cachedInputTokens: 600, outputTokens: 50, totalTokens: 1050 }, last: { inputTokens: 1000, cachedInputTokens: 600, outputTokens: 50, totalTokens: 1050 }, modelContextWindow: 272_000 } } },
          { say: 'All done', phase: 'final_answer' },
        ],
      ],
    });
    const chat = await start();
    const rec = recorder(chat);
    chat.prompt('Go', [{ mimeType: 'image/png', data: png }]);
    const end = await rec.waitFor(ended);
    expect(requests('thread/start')[0]).toMatchObject({ cwd: dir, model: 'gpt-big', developerInstructions: 'You are a chat in Orchestrator.', config: { 'mcp_servers.orch': { url: MCP.url, http_headers: MCP.headers, required: true } } });
    expect(requests('turn/start')[0]).toMatchObject({ threadId: MAIN, effort: 'high', input: [{ type: 'image', url: `data:image/png;base64,${png}` }, { type: 'text', text: 'Go' }] });
    expect(items(rec.events)).toEqual([
      { type: 'thinking', text: 'Thinking' },
      { type: 'assistant_text', text: 'I run it.' },
      { type: 'tool_call', callId: 'c1', name: 'Bash', input: { command: 'npm test', cwd: '/' }, subagentOf: null },
      { type: 'tool_result', callId: 'c1', ok: false, text: 'Exit code 2\nboom', exitCode: 2 },
      { type: 'tool_call', callId: 'f1', name: 'Edit', input: { file_path: path.join(dir, 'a.ts') }, subagentOf: null },
      { type: 'tool_call', callId: 'f1:1', name: 'Write', input: { file_path: path.join(dir, 'b.ts') }, subagentOf: null },
      { type: 'tool_result', callId: 'f1', ok: true, text: '', diffs: [{ path: path.join(dir, 'a.ts'), created: false, truncated: false, hunks: [{ oldStart: 3, newStart: 3, lines: [' keep', '-old', '+new'] }] }] },
      { type: 'tool_result', callId: 'f1:1', ok: true, text: '', diffs: [{ path: path.join(dir, 'b.ts'), created: true, truncated: false, hunks: [{ oldStart: 0, newStart: 1, lines: ['+one'] }] }] },
      { type: 'tool_call', callId: 'm1', name: 'mcp__orch__list_chats', input: { a: 1 }, subagentOf: null },
      { type: 'tool_result', callId: 'm1', ok: true, text: 'Alpha', images: [images.saved[0]!.ref] },
      { type: 'assistant_text', text: 'All done' },
    ]);
    expect(rec.events.filter((e) => e.type === 'partial')).toEqual([
      { type: 'partial', kind: 'thinking', text: 'Thin' },
      { type: 'partial', kind: 'thinking', text: 'Thinking' },
      { type: 'partial', kind: 'assistant_text', text: 'I ru' },
      { type: 'partial', kind: 'assistant_text', text: 'I run it.' },
      { type: 'partial', kind: 'assistant_text', text: 'All ' },
      { type: 'partial', kind: 'assistant_text', text: 'All done' },
    ]);
    expect(end).toEqual({ type: 'turn_end', resultText: 'All done', usage: { inputTokens: 400, outputTokens: 50, cacheReadTokens: 600, costUsd: null, contextTokens: 1050, contextWindow: 272_000 } });
    // Its limits are asked beside the turn: their answer can come after its end.
    expect(await rec.waitFor((e) => e.type === 'limits')).toEqual({ type: 'limits', fiveHour: { usedPct: 40, resetsAt: '2027-01-15T08:00:00.000Z' }, weekly: { usedPct: 12, resetsAt: '2027-01-21T02:53:20.000Z' } });
    expect(rec.events.filter((e) => e.type !== 'limits').at(-1)).toEqual({ type: 'state', state: 'idle' });
  });

  it("always says who answers its requests, and lets Codex's own reviewer do it only for a coder in auto", async () => {
    const { start, requests } = setup({ turns: [] });
    const modes: PermissionMode[] = ['manual', 'accept_edits', 'auto'];
    for (const readOnly of [false, true]) {
      for (const permissionMode of modes) {
        for (const resumeSessionId of [null, MAIN]) {
          const chat = await start({ permissionMode, readOnly, resumeSessionId });
          const rec = recorder(chat);
          chat.prompt('Go');
          await rec.waitFor(ended);
          await chat.stop();
          const [opened] = [...requests('thread/start'), ...requests('thread/resume')].slice(resumeSessionId ? -1 : requests('thread/start').length - 1);
          const reviewer = permissionMode === 'auto' && !readOnly ? 'auto_review' : 'user';
          for (const asked of [opened, requests('turn/start').at(-1)]) {
            expect(asked).toMatchObject({ approvalsReviewer: reviewer, permissions: !readOnly && permissionMode !== 'manual' ? 'orchestrator-write' : 'orchestrator-read' });
          }
        }
      }
    }
  });

  it('does not start a chat that Codex would run with another reviewer, or without the closed folders', async () => {
    const closed = ['/Users/me/secret'];
    const good = setup({});
    await good.start({ closed });
    expect(good.requests('thread/start')[0].config).toMatchObject({
      'permissions.orchestrator-read': { extends: ':read-only', filesystem: { '/Users/me/secret': 'deny' } },
      'permissions.orchestrator-write': { extends: ':workspace', filesystem: { '/Users/me/secret': 'deny' } },
    });
    await expect(setup({ opened: { approvalsReviewer: 'auto_review' } }).start({ closed })).rejects.toThrow(/did not take the permissions.*"auto_review"/);
    await expect(setup({ opened: { activePermissionProfile: null } }).start({ closed })).rejects.toThrow(/did not take the permissions.*"none"/);
  });

  it('hands requests to the user, also two for one command and those of an agent, and answers each on its own', async () => {
    const asks = (params: object) => ({ ask: 'item/commandExecution/requestApproval', params: { kind: 'command', itemId: 'c1', command: 'git commit', cwd: '/x', ...params } });
    const { start, answers } = setup({
      turns: [
        [
          asks({ reason: 'It writes to .git.' }),
          asks({ approvalId: 'again', networkApprovalContext: { host: 'github.com', protocol: 'https' } }),
          { start: { type: 'fileChange', id: 'f1', status: 'inProgress', changes: [{ path: '/etc/a', kind: { type: 'add' }, diff: '' }, { path: '/etc/b', kind: { type: 'add' }, diff: '' }] } },
          { ask: 'item/fileChange/requestApproval', params: { itemId: 'f1', reason: null } },
          { ask: 'item/permissions/requestApproval', params: { itemId: 'p1', cwd: '/x', reason: 'to read', permissions: { network: null, fileSystem: { read: ['/y'] } } } },
          { ask: 'mcpServer/elicitation/request', params: { serverName: 'mine', mode: 'form', message: 'Run delete?', requestedSchema: { type: 'object', properties: {} } } },
          { note: 'thread/started', params: { thread: { id: 'a1', parentThreadId: MAIN, agentNickname: 'Ada', agentRole: 'reader' } } },
          { ...asks({ command: 'ls' }), thread: 'a1' },
          { say: 'done' },
        ],
      ],
    });
    const chat = await start();
    const rec = recorder(chat);
    chat.prompt('Go');
    const asked = [];
    for (const [i, allow] of [true, false, false, true, true, true].entries()) asked.push(await answer(chat, rec, i + 1, allow));
    await rec.waitFor(ended);
    expect(asked.map((a) => [a.tool, a.input])).toEqual([
      ['Bash', { command: 'git commit', cwd: '/x', description: 'It writes to .git.' }],
      ['Bash', { command: 'git commit', cwd: '/x', description: 'It wants to reach github.com (https).' }],
      ['Edit', { file_path: '/etc/a', files: ['/etc/a', '/etc/b'] }],
      ['more permissions', { description: 'to read', permissions: { fileSystem: { read: ['/y'] } } }],
      ['the MCP server mine', { description: 'Run delete?' }],
      ['Bash', { command: 'ls', cwd: '/x', agent: 'Ada' }],
    ]);
    expect(answers()).toEqual([
      { decision: 'accept' },
      { decision: 'decline' },
      { decision: 'decline' },
      { permissions: { fileSystem: { read: ['/y'] } }, scope: 'turn' },
      { action: 'accept', content: {}, _meta: null },
      { decision: 'accept' },
    ]);
    const states = rec.events.flatMap((e) => (e.type === 'state' ? [e.state] : []));
    expect(states.slice(0, 3)).toEqual(['working', 'needs_permission', 'working']);
  });

  it('never leaves a request without an answer: a reading chat edits nothing, and what the app does not know or cannot show gets a no', async () => {
    const { start, answers } = setup({
      turns: [
        [
          { ask: 'item/fileChange/requestApproval', params: { itemId: 'f1' } },
          { ask: 'item/permissions/requestApproval', params: { itemId: 'p1', permissions: { network: null, fileSystem: { write: ['/y'] } } } },
          { ask: 'mcpServer/elicitation/request', params: { serverName: 'mine', mode: 'form', message: 'Your name?', requestedSchema: { type: 'object', properties: { name: { type: 'string' } } } } },
          { ask: 'item/tool/requestUserInput', params: { itemId: 'q1', isBlocking: true, questions: [{ id: 'q', header: 'Key', question: 'The key?', isOther: false, isSecret: true, options: null }] } },
          { ask: 'attestation/generate', params: {} },
          { say: 'done' },
        ],
      ],
    });
    const chat = await start({ readOnly: true });
    const rec = recorder(chat);
    chat.prompt('Go');
    await rec.waitFor(ended);
    expect(answers()).toEqual([{ decision: 'decline' }, { permissions: {}, scope: 'turn' }, { action: 'decline', content: null, _meta: null }, { answers: {} }, { code: -32601, message: 'Flockwork does not answer attestation/generate.' }]);
    expect(items(rec.events).filter((i) => i.type === 'permission_request' || i.type === 'question')).toEqual([]);
    expect(items(rec.events).filter((i) => i.type === 'error')).toHaveLength(3);
    expect(rec.events).toContainEqual({ type: 'unreadable', lines: [{ type: 'attestation/generate', why: 'a request that the app does not know' }] });
  });

  it("shows Codex's questions, and gives the user's answers or own words back", async () => {
    const ask = { ask: 'item/tool/requestUserInput', params: { itemId: 'q1', isBlocking: true, questions: [{ id: 'q', header: 'Color', question: 'Which one?', isOther: true, isSecret: false, options: [{ label: 'Red', description: 'warm' }] }] } };
    const { start, answers, requests } = setup({ turns: [[ask, ask, { say: 'done' }]] });
    const chat = await start();
    const rec = recorder(chat);
    chat.prompt('Go');
    const ids = () => items(rec.events).flatMap((i) => (i.type === 'question' ? [i.requestId] : []));
    await rec.waitFor(isItem('question'));
    chat.answerQuestion(ids()[0]!, { 'Which one?': 'Red' });
    await until(() => ids().length === 2);
    chat.answerQuestion(ids()[1]!, null, 'Neither: ask me later.');
    await rec.waitFor(ended);
    expect(items(rec.events).find((i) => i.type === 'question')).toMatchObject({ questions: [{ question: 'Which one?', header: 'Color', options: [{ label: 'Red', description: 'warm' }], multiSelect: false }] });
    expect(answers()).toEqual([{ answers: { q: { answers: ['Red'] } } }, { answers: {} }]);
    expect(requests('turn/steer')[0].input[0].text).toBe('Neither: ask me later.');
  });

  it('shows agents of both kinds and at any depth: who started them, what they do and what they bring', async () => {
    const { start } = setup({
      turns: [
        [
          { start: spawnItem('s1', MAIN, {}) },
          { note: 'thread/started', params: { thread: { id: 'a1', parentThreadId: MAIN, agentNickname: 'Ada', agentRole: 'reader' } } },
          agentTurn('a1', 'inProgress'),
          { done: spawnItem('s1', MAIN, { status: 'completed', receiverThreadIds: ['a1'], agentsStates: { a1: { status: 'running', message: null } } }) },
          { item: command('c1', {}), thread: 'a1' },
          { item: { type: 'subAgentActivity', id: 's2', kind: 'started', agentThreadId: 'a2', agentPath: '/root/ada/fix_login', model: null }, thread: 'a1' },
          agentTurn('a2', 'inProgress'),
          { item: command('c2', {}), thread: 'a2' },
          { say: 'deep words', thread: 'a2' },
          agentTurn('a2', 'completed'),
          { say: 'found it', thread: 'a1' },
          agentTurn('a1', 'completed'),
          { say: 'done' },
        ],
      ],
    });
    const chat = await start();
    const rec = recorder(chat);
    chat.prompt('Go');
    await rec.waitFor(ended);
    expect(items(rec.events)).toEqual([
      { type: 'tool_call', callId: 's1', name: 'Agent', input: { description: 'Look at the tests', prompt: 'Look at the tests\nAll of them' }, subagentOf: null },
      { type: 'subagent', callId: 's1', status: 'started', description: 'Ada', agentId: 'a1', kind: 'reader' },
      { type: 'tool_result', callId: 's1', ok: true, text: '' },
      { type: 'tool_call', callId: 'c1', name: 'Bash', input: { command: 'npm test', cwd: '/' }, subagentOf: 's1' },
      { type: 'tool_result', callId: 'c1', ok: true, text: '' },
      { type: 'tool_call', callId: 's2', name: 'Agent', input: { description: 'fix login' }, subagentOf: 's1' },
      { type: 'subagent', callId: 's2', status: 'started', description: 'fix login', agentId: 'a2' },
      { type: 'tool_result', callId: 's2', ok: true, text: '' },
      { type: 'tool_call', callId: 'c2', name: 'Bash', input: { command: 'npm test', cwd: '/' }, subagentOf: 's2' },
      { type: 'tool_result', callId: 'c2', ok: true, text: '' },
      { type: 'subagent', callId: 's2', status: 'done', description: 'fix login', text: 'deep words' },
      { type: 'subagent', callId: 's1', status: 'done', description: 'Ada', text: 'found it' },
      { type: 'assistant_text', text: 'done' },
    ]);
  });

  it('gives a message to the running turn; one that the turn never read starts the next, under one turn_end', async () => {
    const { start, requests } = setup({
      deafTo: 'too late',
      turns: [[{ hold: 2 }, { say: 'first', phase: 'final_answer' }], [{ say: 'second', phase: 'final_answer' }]],
    });
    const chat = await start();
    const rec = recorder(chat);
    chat.prompt('Go');
    chat.sendNow('in time');
    chat.sendNow('too late');
    const end = await rec.waitFor(ended);
    expect(requests('turn/steer').map((p) => p.input[0].text)).toEqual(['in time', 'too late']);
    expect(requests('turn/start').map((p) => p.input.map((i: { text: string }) => i.text))).toEqual([['Go'], ['too late']]);
    expect(end).toMatchObject({ resultText: 'second', earlierText: 'first' });
    expect(rec.events.filter(ended)).toHaveLength(1);
  });

  it('an interrupt ends the turn, its agents and the command that Codex lets run on, but not one of an earlier turn, and gives back what was not read', async () => {
    const { start, records, requests } = setup({
      deafTo: 'unread',
      turns: [
        [{ run: 'sleep 60', id: 'server' }, { say: 'It runs.' }],
        [{ note: 'thread/started', params: { thread: { id: 'a1', parentThreadId: MAIN, agentNickname: 'Ada' } } }, agentTurn('a1', 'inProgress'), { run: 'sleep 61', id: 'own' }, { say: 'x' }, { hold: 1 }, { hold: 1 }],
        [{ say: 'and on' }],
      ],
    });
    const chat = await start();
    const rec = recorder(chat);
    chat.prompt('Start the server');
    await rec.waitFor(ended);
    chat.prompt('Go');
    await rec.waitFor(isItem('assistant_text', 2));
    chat.sendNow('unread');
    await until(() => requests('turn/steer').length === 1);
    expect(await chat.interrupt()).toEqual(['unread']);
    const [server, own] = records().filter((r) => r.kind === 'command').map((r) => r.pid);
    await until(() => !isPidAlive(own));
    expect(isPidAlive(server)).toBe(true);
    expect(requests('turn/interrupt').map((p) => p.threadId)).toEqual([MAIN, 'a1']);
    await until(() => rec.events.filter(ended).length === 2);
    expect(rec.events.filter(ended).at(-1)).not.toHaveProperty('error');
    expect(items(rec.events)).toContainEqual(expect.objectContaining({ type: 'subagent', status: 'failed', description: 'Ada' }));
    chat.prompt('Go on');
    await until(() => rec.events.filter(ended).length === 3);
    expect(requests('turn/start')).toHaveLength(3); // the interrupted turn sent nothing by itself
    await chat.stop();
    await until(() => !isPidAlive(server));
  });

  it('says so when Codex does not end a command after an interrupt', async () => {
    const { start } = setup({ refuse: { 'thread/backgroundTerminals/list': 'unknown method' }, turns: [[{ run: 'sleep 60', id: 'own' }, { hold: 1 }]] });
    const chat = await start();
    const rec = recorder(chat);
    chat.prompt('Go');
    await rec.waitFor(isItem('tool_call'));
    await chat.interrupt();
    expect(items(rec.events).at(-1)).toMatchObject({ type: 'error', text: expect.stringContaining('"sleep 60"') });
  });

  it("reports the account's limit and when it ends before the turn ends, and any other failure as an error", async () => {
    const { start } = setup({
      limits: { limitId: 'codex', primary: HOUR, secondary: WEEK },
      turns: [
        [{ note: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex', primary: { ...HOUR, usedPercent: 100 }, secondary: null } } }, { fail: { message: "You've hit your usage limit.", codexErrorInfo: 'usageLimitExceeded' } }],
        [{ fail: { message: 'Bad gateway', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 502 } } } }],
      ],
    });
    const chat = await start();
    const rec = recorder(chat);
    await rec.waitFor((e) => e.type === 'limits');
    chat.prompt('Go');
    await rec.waitFor(ended);
    const kinds = rec.events.map((e) => e.type);
    expect(rec.events.find((e) => e.type === 'account_limit')).toEqual({ type: 'account_limit', resetsAt: '2027-01-15T08:00:00.000Z' });
    expect(kinds.indexOf('account_limit')).toBeLessThan(kinds.indexOf('turn_end'));
    expect(rec.events.filter((e) => e.type === 'limits').at(-1)).toMatchObject({ fiveHour: { usedPct: 100 }, weekly: { usedPct: 12 } });
    chat.prompt('Again');
    await until(() => rec.events.filter(ended).length === 2);
    expect(rec.events.filter(ended).at(-1)).toMatchObject({ error: 'Bad gateway' });
    expect(rec.events.filter((e) => e.type === 'account_limit')).toHaveLength(1);
  });

  it('counts what it could not read and goes on; a type it does not know only when the turn brought nothing else', async () => {
    const { start } = setup({ turns: [[{ raw: 'not json' }, { note: 'news', params: {} }, { note: 'item/completed', params: { item: null } }, { say: 'one' }], [{ note: 'news', params: {} }]] });
    const chat = await start();
    const rec = recorder(chat);
    const lines = () => rec.events.splice(0).flatMap((e) => (e.type === 'unreadable' ? e.lines : []));
    chat.prompt('Go');
    await rec.waitFor(ended);
    expect(lines()).toEqual([{ type: 'none', why: 'not JSON' }, { type: 'item/completed', why: 'TypeError' }]);
    chat.prompt('Go');
    await rec.waitFor(ended);
    expect(lines()).toEqual([{ type: 'news', why: 'a type that the app does not know' }]);
  });

  it('a server that dies in a turn is a crash with its reason; one that the app stops is none, and takes its commands along', async () => {
    const dying = await setup({ turns: [[{ say: 'x' }, { die: 'thread panicked\n' }]] }).start();
    const rec = recorder(dying);
    dying.prompt('Go');
    expect(await rec.waitFor((e) => e.type === 'exit')).toEqual({ type: 'exit', code: 3, error: 'thread panicked' });
    expect(rec.events.some(ended)).toBe(false);
    expect(await dying.interrupt()).toEqual([]);

    for (const how of ['stop', 'kill'] as const) {
      const { start, records } = setup({ turns: [[{ run: 'sleep 60', id: 'own' }, { hold: 1 }]] });
      const chat = await start();
      const events = recorder(chat);
      chat.prompt('Go');
      await events.waitFor(isItem('tool_call'));
      await chat[how]();
      expect(await events.waitFor((e) => e.type === 'exit')).toMatchObject({ error: null });
      expect(isPidAlive(records().find((r) => r.kind === 'command').pid)).toBe(false);
      expect(isPidAlive(records()[0].pid)).toBe(false);
    }
  });

  it('says why a chat could not start, and tries again when the server is overloaded', async () => {
    await expect(setup({ crash: 'Error loading config.toml' }).start()).rejects.toThrow(/Codex could not start: Error loading config.toml/);
    await expect(setup({}, { command: '/nowhere/codex' }).start()).rejects.toThrow('Codex is not installed');
    const lost = await setup({ refuse: { 'thread/resume': 'no rollout found for thread id' } }).start({ resumeSessionId: MAIN }).catch((e) => e);
    expect(isSessionLoadError(lost)).toBe(true);
    const held = await setup({ refuse: { 'thread/resume': 'thread already has an active writer' } }).start({ resumeSessionId: MAIN }).catch((e) => e);
    expect(isSessionLoadError(held)).toBe(false);
    expect(held.message).toContain('open in another Codex');
    const { start, requests } = setup({ refuse: { 'thread/start': { message: 'Server overloaded; retry later.', code: -32001, times: 1 } } });
    await start();
    expect(requests('thread/start')).toHaveLength(2);
  });

  it('follows what somebody does on the Codex screen of the same chat', async () => {
    const { start } = setup({ turns: [[{ ask: 'item/commandExecution/requestApproval', params: { itemId: 'c1', command: 'ls' } }, { say: 'done' }]] });
    const chat = await start();
    const rec = recorder(chat);
    const socket = new WebSocket(`ws+unix://${chat.address.replace('unix://', '')}:/`, { perMessageDeflate: false });
    await new Promise((r) => socket.once('open', r));
    const screen = new CodexClient(socket);
    screen.listen({ notification: () => {}, request: (id) => screen.reply(id, { decision: 'accept' }), unreadable: () => {}, closed: () => {} });
    await screen.request('turn/start', { threadId: MAIN, clientUserMessageId: 'tui-1', input: [{ type: 'text', text: 'from the screen' }] });
    await rec.waitFor(ended);
    expect(rec.events.map((e) => (e.type === 'item' ? e.item.type : e.type)).filter((t) => t !== 'partial')).toEqual([
      'session', 'image_input', 'typed', 'state', 'state', 'permission_request', 'request_closed', 'state', 'assistant_text', 'turn_end', 'state',
    ]);
    expect(rec.events.find((e) => e.type === 'typed')).toEqual({ type: 'typed', text: 'from the screen' });
    screen.close();
  });

  it('a change of mode in a turn changes who answers at once, and says what holds only from the next turn on', async () => {
    for (const refuses of [false, true]) {
      const { start, requests } = setup({ turns: [[{ say: 'x' }, { hold: 1 }]], ...(refuses ? { refuse: { 'turn/settings/update': 'unknown method' } } : {}) });
      const chat = await start({ permissionMode: 'auto' });
      const rec = recorder(chat);
      chat.prompt('Go');
      await rec.waitFor(isItem('assistant_text'));
      await chat.setPermissionMode('manual');
      expect(requests('turn/settings/update')).toEqual([{ threadId: MAIN, turnId: 'turn-1', approvalsReviewer: 'user' }]);
      const said = () => items(rec.events).flatMap((i) => (i.type === 'error' ? [i.text] : []));
      expect(said()).toEqual([expect.stringContaining(refuses ? 'did not change who answers' : 'keeps what it may do without asking')]);
      // The same one answers in these two, but the sandbox is another.
      await chat.setPermissionMode('accept_edits');
      await chat.setPermissionMode('manual');
      expect(said().slice(1)).toEqual(Array(2).fill(expect.stringContaining('hold from its next turn on')));
      chat.sendNow('go on');
      await rec.waitFor(ended);
      chat.prompt('Next');
      await until(() => requests('turn/start').length === 2);
      expect(requests('turn/start')[1]).toMatchObject({ approvalsReviewer: 'user', permissions: 'orchestrator-read' });
      await until(() => rec.events.filter(ended).length === 2);
      await chat.setPermissionMode('auto');
      expect(said()).toHaveLength(3); // between turns there is nothing to say
    }
  });

  it('knows which processes of the CLI run outside the app, by the name that it has on disk', async () => {
    const [theirs, ours] = [spawn('sleep', ['60']), spawn('sleep', ['60'])];
    try {
      const signs = await createCodexAdapter({ command: '/bin/sleep', presence: { ownPids: new Set([ours.pid!]) } }).openSigns!([]);
      expect(signs).toContain(String(theirs.pid));
      expect(signs).not.toContain(String(ours.pid));
    } finally {
      theirs.kill();
      ours.kill();
    }
  });

  it('probes an account without a thread, each in its own folder and without a key that is paid by use', async () => {
    process.env.OPENAI_API_KEY = 'test-key';
    const { http_proxy: proxy } = process.env;
    process.env.http_proxy = 'http://proxy.example:8080';
    try {
      const { adapter, records, dir } = setup({ limits: { limitId: 'codex', primary: WEEK, secondary: null } });
      const second = path.join(dir, '.codex-work');
      fs.mkdirSync(second);
      expect(await adapter.probe(account('codex', second))).toEqual({
        installed: true, signedIn: true, plan: 'plus', email: 'me@example.com', orgName: null, loginExpiresAt: null, cliVersion: '0.167.0', testedVersion: false,
        models: [
          { id: 'gpt-big', label: 'GPT Big', efforts: ['low', 'medium', 'high', 'xhigh'], contextWindow: null },
          { id: 'gpt-small', label: 'GPT Small', efforts: ['low', 'medium'], contextWindow: null },
        ],
      });
      expect(await adapter.readLimits!(account('codex'))).toEqual({ fiveHour: null, weekly: { usedPct: 12, resetsAt: '2027-01-21T02:53:20.000Z' } });
      const starts = records().filter((r) => r.kind === 'start');
      expect(starts.map((r) => [r.args[0], r.codexHome, r.apiKey])).toEqual([['--version', second, null], ['app-server', second, null], ['app-server', path.join(dir, '.codex'), null]]);
      expect(starts.every((r) => r.noProxy?.endsWith('127.0.0.1,localhost'))).toBe(true); // or the proxy gets the chat's secret
      expect(records().filter((r) => r.kind === 'request' && r.method.startsWith('thread/'))).toEqual([]);
      expect(starts.some((r) => isPidAlive(r.pid))).toBe(false);
    } finally {
      delete process.env.OPENAI_API_KEY;
      if (proxy === undefined) delete process.env.http_proxy;
      else process.env.http_proxy = proxy;
    }
  });

  it('tells signed out, not installed and a folder that is gone apart, and makes no folder', async () => {
    const { adapter, dir } = setup({ account: null });
    const gone = account('codex', path.join(dir, '.codex-gone'));
    expect(await adapter.probe(account('codex'))).toMatchObject({ installed: true, signedIn: false, models: [] });
    expect(await adapter.probe(gone)).toMatchObject({ installed: true, signedIn: false });
    expect(await setup({}, { command: '/nowhere/codex' }).adapter.probe(account('codex'))).toMatchObject({ installed: false });
    expect(fs.existsSync(gone.configDir!)).toBe(false);
  });
});

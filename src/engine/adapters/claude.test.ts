import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLAUDE_SHARED_ITEMS, createClaudeAccountFolder } from '../accounts.js';
import { NOTES_END } from '../../shared/own-words.js';
import { claudeArgs, claudeEnv, encodeClaudeFolder, prepareFork, removeStagedFork } from './claude-common.js';
import { HookServer, writeSettings } from './claude-hooks.js';
import { BLANK, listClaudeChats, parseClaudeLines, readClaudeSessionCost, readClaudeTranscript } from './claude-history.js';
import { parseClaudeLimit, parseClaudeReset, parseClaudeUsageJson } from './claude-usage.js';
import { ScreenChat } from './claude-screen.js';
import { createClaudeAdapter, type ClaudeAdapterOptions } from './claude.js';
import { isPidAlive, runsPrint } from './common.js';
import { FAKE_CLAUDE, account, imageSaver, recorder, scenario, tempDir } from './__fixtures__/harness.js';
import { TOOL_TIMEOUT_MS, type ChatProcess, type StartOptions } from './types.js';

const SID = '6f1c2a0e-1111-4222-8333-944455556666';
const THROTTLE = 'API Error: Server is temporarily limiting requests (not your usage limit)';
const MCP = { name: 'orch', url: 'http://127.0.0.1:4000/mcp/chat-1', headers: { Authorization: 'Bearer t' } };
const started: ChatProcess[] = [];

afterEach(async () => {
  await Promise.all(started.splice(0).map((c) => c.stop()));
});

function setup(body: Record<string, unknown>, home = tempDir(), options: ClaudeAdapterOptions = {}) {
  const sc = scenario(home, body);
  const adapter = createClaudeAdapter({ command: process.execPath, commandArgs: [FAKE_CLAUDE, sc.file], home, configDir: path.join(home, 'mcp'), ...options });
  const images = imageSaver();
  const start = async (options: Partial<StartOptions> = {}) => {
    const chat = await adapter.start({
      account: account('claude'),
      cwd: home,
      model: 'haiku',
      effort: 'low',
      permissionMode: 'manual',
      readOnly: false,
      resumeSessionId: SID,
      instructions: 'You are a chat in Orchestrator.',
      mcp: MCP,
      saveImage: images.saveImage,
      ...options,
    });
    started.push(chat);
    return chat;
  };
  return { adapter, start, records: sc.records, home, images };
}

const assistant = (content: unknown[], parent: string | null = null, usage?: object) => ({
  out: { type: 'assistant', parent_tool_use_id: parent, session_id: SID, message: { model: 'claude-haiku-5-5', content, usage } },
});
// What --include-partial-messages adds: each block of the reply as it is written, before its 'assistant' message.
const streamed = (kind: 'text' | 'thinking', parts: string[], parent: string | null = null) =>
  [{ type: 'content_block_start', index: 0, content_block: { type: kind } }, ...parts.map((p) => ({ type: 'content_block_delta', index: 0, delta: { type: `${kind}_delta`, [kind]: p } }))].map(
    (event) => ({ out: { type: 'stream_event', parent_tool_use_id: parent, session_id: SID, event } }),
  );
const toolResult = (id: string, text: string, parent: string | null = null) => ({
  out: { type: 'user', parent_tool_use_id: parent, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } },
});
const result = (extra: object = {}) => ({
  out: {
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'Hello',
    session_id: SID,
    total_cost_usd: 0.01,
    usage: { input_tokens: 20, cache_creation_input_tokens: 100, cache_read_input_tokens: 2000, output_tokens: 50 },
    modelUsage: { 'claude-haiku-5-5': { contextWindow: 1_000_000 } },
    ...extra,
  },
});

describe('claude adapter', () => {
  it('an agent that went to the background while its call ran outlives the turn, and its end is told', async () => {
    const task = (subtype: string, extra: object) => ({ out: { type: 'system', subtype, task_id: 't1', tool_use_id: 'toolu_A', ...extra } });
    const { start } = setup({
      turns: [
        [
          assistant([{ type: 'tool_use', id: 'toolu_A', name: 'Agent', input: { description: 'Look around' } }]),
          task('task_started', { description: 'Look around', subagent_type: 'Explore', is_backgrounded: false }),
          task('task_updated', { patch: { is_backgrounded: true } }),
          toolResult('toolu_A', 'Async agent launched successfully.'),
          result(),
          assistant([{ type: 'tool_use', id: 'toolu_B', name: 'Read', input: { file_path: 'a' } }], 'toolu_A'),
          task('task_notification', { status: 'completed', handback_report: { text: 'found it' } }),
        ],
      ],
    });
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    chat.prompt('Hi');
    await waitFor((e) => e.type === 'item' && e.item.type === 'subagent' && e.item.status === 'done');
    expect(events.flatMap((e) => (e.type === 'item' && e.item.type === 'subagent' ? [e.item.status] : e.type === 'state' ? [e.state] : []))).toEqual(['working', 'started', 'idle', 'done']);
  });

  it('the request of an agent that works on outlives the turn, and closes when that agent ends', async () => {
    const asks = (request_id: string, agent_id: string) => ({ out: { type: 'control_request', request_id, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {}, agent_id } } });
    const { start } = setup({
      turns: [
        [
          { out: { type: 'system', subtype: 'task_started', task_id: 't1', tool_use_id: 'toolu_A', description: 'Look around', subagent_type: 'Explore' } },
          asks('agent', 't1'),
          result(),
          { out: { type: 'system', subtype: 'task_notification', task_id: 't1', status: 'stopped' } },
        ],
      ],
    });
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    chat.prompt('Hi');
    await waitFor((e) => e.type === 'state' && e.state === 'idle');
    const seen = events.flatMap((e) => (e.type === 'state' ? [e.state] : e.type === 'request_closed' ? [`${e.requestId} closed`] : e.type === 'turn_end' ? [`${e.open} stays`] : []));
    expect(seen).toEqual(['working', 'needs_permission', 'agent stays', 'agent closed', 'idle']);
  });

  it('can be ended after a turn, but not while a command runs behind it, or once it planned a prompt for later', async () => {
    const task = (subtype: string, extra: object) => ({ out: { type: 'system', subtype, tool_use_id: 'toolu_B', ...extra } });
    const { start } = setup({
      turns: [
        [task('task_started', { task_id: 'b1', task_type: 'local_bash', is_backgrounded: true }), result()],
        [task('background_tasks_changed', { tasks: [] }), task('task_started', { task_id: 'b2', task_type: 'local_bash', is_backgrounded: false }), result()],
      ],
    });
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    const canSleep = (scheduled = false) => chat.canSleep!({ contextTokens: null, permissionMode: 'manual', scheduled: () => scheduled });
    chat.prompt('One');
    expect(canSleep()).toBe(false);
    await waitFor((e) => e.type === 'state' && e.state === 'idle');
    expect(canSleep()).toBe(false);
    events.length = 0;
    chat.prompt('Two');
    await waitFor((e) => e.type === 'state' && e.state === 'idle');
    expect([canSleep(), canSleep(true)]).toEqual([true, false]);
  });

  it('gives the CLI no half emoji, whatever cut the text', async () => {
    const { start, records } = setup({ turns: [[result()]] });
    const chat = await start();
    const { waitFor } = recorder(chat);
    chat.prompt('cut \ud83d here');
    await waitFor((e) => e.type === 'state' && e.state === 'idle');
    expect(JSON.stringify(records())).toContain('cut \ufffd here');
  });

  it('cannot be ended in another mode than the app would start it in: plan mode would be gone', async () => {
    const init = (permissionMode: string) => ({ out: { type: 'system', subtype: 'init', session_id: SID, permissionMode } });
    const calls = (name: string) => [assistant([{ type: 'tool_use', id: name, name, input: {} }]), toolResult(name, 'ok')];
    const { start } = setup({
      turns: [
        [init('default'), ...calls('EnterPlanMode'), result()],
        [init('plan'), result()],
        [init('plan'), ...calls('ExitPlanMode'), result()],
        [init('acceptEdits'), result()],
      ],
    });
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    const can = async () => {
      events.length = 0;
      chat.prompt('Go');
      await waitFor((e) => e.type === 'state' && e.state === 'idle');
      return chat.canSleep!({ contextTokens: null, permissionMode: 'manual', scheduled: () => false });
    };
    expect([await can(), await can(), await can(), await can()]).toEqual([false, false, true, false]);
    expect(chat.canSleep!({ contextTokens: null, permissionMode: 'accept_edits', scheduled: () => false })).toBe(true);
  });

  it('maps a turn of stream-json to transcript items and events', async () => {
    const { start } = setup({
      turns: [
        [
          { out: { type: 'system', subtype: 'init', session_id: SID } },
          ...streamed('thinking', ['ponder', 'ing']),
          assistant([{ type: 'thinking', thinking: 'pondering' }]),
          ...streamed('text', ['Hel']),
          ...streamed('text', ['a subagent writes'], 'toolu_A').slice(1),
          ...streamed('text', ['lo']).slice(1),
          assistant([{ type: 'text', text: 'Hello' }], null, {
            input_tokens: 10,
            cache_creation_input_tokens: 100,
            cache_read_input_tokens: 1000,
            output_tokens: 5,
          }),
          assistant([{ type: 'tool_use', id: 'toolu_A', name: 'Agent', input: { description: 'Look around' } }]),
          { out: { type: 'system', subtype: 'task_started', task_id: 't1', tool_use_id: 'toolu_A', description: 'Look around', subagent_type: 'Explore', task_type: 'local_agent' } },
          assistant([{ type: 'text', text: 'subagent words' }, { type: 'tool_use', id: 'toolu_B', name: 'Read', input: { file_path: 'a' } }], 'toolu_A'),
          toolResult('toolu_B', 'file text', 'toolu_A'),
          { out: { type: 'system', subtype: 'task_progress', task_id: 't1', tool_use_id: 'toolu_A', description: 'Look around' } },
          { out: { type: 'system', subtype: 'task_notification', task_id: 't1', tool_use_id: 'toolu_A', description: 'Look around', status: 'completed', handback_report: { text: 'found it' } } },
          toolResult('toolu_A', 'found it'),
          { out: { type: 'system', subtype: 'task_started', task_id: 'b1', tool_use_id: 'toolu_C', description: 'sleep', task_type: 'local_bash' } },
          { out: { type: 'system', subtype: 'task_notification', task_id: 'b1', tool_use_id: 'toolu_C', status: 'completed' } },
          {
            out: {
              type: 'rate_limit_event',
              rate_limit_info: {
                status: 'allowed',
                unifiedWindows: {
                  five_hour: { utilization: 0.07, resetsAt: 1797555000 },
                  seven_day: { utilization: 0.3, resetsAt: 1797969600 },
                },
              },
            },
          },
          result(),
        ],
      ],
    });
    const chat = await start();
    const { events, waitFor, works } = recorder(chat);
    chat.prompt('Hi');
    await waitFor((e) => e.type === 'state' && e.state === 'idle');

    expect(events).toEqual([
      { type: 'session', sessionId: SID },
      { type: 'state', state: 'working' },
      { type: 'partial', kind: 'thinking', text: 'ponder' },
      { type: 'partial', kind: 'thinking', text: 'pondering' },
      { type: 'item', item: { type: 'thinking', text: 'pondering' } },
      { type: 'partial', kind: 'assistant_text', text: 'Hel' },
      { type: 'partial', kind: 'assistant_text', text: 'Hello' },
      { type: 'item', item: { type: 'assistant_text', text: 'Hello' } },
      { type: 'item', item: { type: 'tool_call', callId: 'toolu_A', name: 'Agent', input: { description: 'Look around' }, subagentOf: null } },
      { type: 'item', item: { type: 'subagent', callId: 'toolu_A', status: 'started', description: 'Look around', agentId: 't1', kind: 'Explore' } },
      { type: 'item', item: { type: 'tool_call', callId: 'toolu_B', name: 'Read', input: { file_path: 'a' }, subagentOf: 'toolu_A' } },
      { type: 'item', item: { type: 'tool_result', callId: 'toolu_B', ok: true, text: 'file text' } },
      { type: 'item', item: { type: 'subagent', callId: 'toolu_A', status: 'progress', description: 'Look around' } },
      { type: 'item', item: { type: 'subagent', callId: 'toolu_A', status: 'done', description: 'Look around', text: 'found it' } },
      { type: 'item', item: { type: 'tool_result', callId: 'toolu_A', ok: true, text: 'found it' } },
      { type: 'command_over', task: 'b1' },
      {
        type: 'limits',
        fiveHour: { usedPct: 7, resetsAt: new Date(1797555000_000).toISOString() },
        weekly: { usedPct: 30, resetsAt: new Date(1797969600_000).toISOString() },
      },
      {
        type: 'turn_end',
        resultText: 'Hello',
        usage: {
          inputTokens: 120,
          outputTokens: 50,
          cacheReadTokens: 2000,
          costUsd: 0.01,
          sessionCostUsd: 0.01,
          contextTokens: 1115,
          contextWindow: 1_000_000,
        },
      },
      { type: 'state', state: 'idle' },
    ]);
    expect(works()).toBeGreaterThan(0);
  });

  it('starts a new chat or resumes one with the account config folder and the app MCP server', async () => {
    const { start, records, home } = setup({});
    const before = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = '/somewhere/else';
    try {
      const fresh = await start({ resumeSessionId: null, account: account('claude', '~/.claude-personal') });
      const { waitFor } = recorder(fresh);
      const session = await waitFor((e) => e.type === 'session');
      const sessions = path.join(home, '.claude', 'projects', 'p');
      fs.mkdirSync(sessions, { recursive: true });
      fs.writeFileSync(path.join(sessions, `${SID}.jsonl`), ''); // it had a turn: without one there is nothing to resume
      await start({ resumeSessionId: SID, account: account('claude', null), permissionMode: 'auto', readOnly: true });
      await waitFor(() => records().filter((r) => r.kind === 'start').length === 2);

      const starts = records().filter((r) => r.kind === 'start');
      const first = starts.find((r) => r.args.includes('--session-id'));
      const second = starts.find((r) => r.args.includes('--resume'));
      const flag = (args: string[], name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

      expect(flag(first.args, '--session-id')).toBe((session as { sessionId: string }).sessionId);
      expect(first.args).not.toContain('--resume');
      expect(flag(second.args, '--resume')).toBe(SID);
      expect(second.args).not.toContain('--session-id');
      expect(flag(first.args, '--permission-mode')).toBe('manual');
      expect(flag(second.args, '--permission-mode')).toBe('auto');
      // A reading chat runs without the edit tools, and each of its subagents is told that it only reads; not a coder's.
      expect(first.args).not.toContain('--disallowedTools');
      expect(flag(second.args, '--disallowedTools')!.split(',').sort()).toEqual(['Edit', 'MultiEdit', 'NotebookEdit', 'Workflow', 'Write']);
      expect(first.args).not.toContain('--settings');
      const told = JSON.parse(flag(second.args, '--settings')!).hooks.SubagentStart[0].hooks[0].command;
      // More than a pipe holds: a hook that ends without reading it all is an error for the CLI, and the subagent hears nothing.
      // The timeout: node and the shell once waited for each other, and no time limit of a test ends a call that holds node.
      const input = JSON.stringify({ hook_event_name: 'SubagentStart', prompt: 'x'.repeat(1_000_000) });
      expect(JSON.parse(execFileSync('/bin/sh', ['-c', told], { encoding: 'utf8', input, timeout: 30_000 })).hookSpecificOutput).toEqual({ hookEventName: 'SubagentStart', additionalContext: expect.stringContaining('Never write, change or delete files') });
      for (const { args } of [first, second]) {
        expect(args).not.toContain('--strict-mcp-config');
        // The chat's token is in a file only the user can read: any program can list a command line.
        expect(args.join(' ')).not.toContain(MCP.headers.Authorization);
        const file = flag(args, '--mcp-config')!;
        expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ mcpServers: { orch: { type: 'http', url: MCP.url, headers: MCP.headers, timeout: TOOL_TIMEOUT_MS } } });
        expect(fs.statSync(file).mode & 0o777).toBe(0o600);
        expect(flag(args, '--allowedTools')).toBe('mcp__orch__*');
        expect(flag(args, '--permission-prompt-tool')).toBe('stdio');
        // Nor what the chat is told, for the same reason.
        expect(args.join(' ')).not.toContain('You are a chat');
        const told = flag(args, '--append-system-prompt-file')!;
        expect(fs.readFileSync(told, 'utf8')).toBe('You are a chat in Orchestrator.');
        expect(fs.statSync(told).mode & 0o777).toBe(0o600);
      }
      expect(first.env.CLAUDE_CONFIG_DIR).toBe(path.join(home, '.claude-personal'));
      expect(second.env.CLAUDE_CONFIG_DIR).toBeNull();
      expect(Number(first.env.MCP_TOOL_TIMEOUT)).toBeGreaterThanOrEqual(TOOL_TIMEOUT_MS);
    } finally {
      if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = before;
    }
  });

  it("removes a chat's files when its CLI ends or does not start, and what an earlier run left when the adapter is made", async () => {
    const configDir = path.join(tempDir(), 'mcp');
    fs.mkdirSync(configDir);
    fs.writeFileSync(path.join(configDir, 'left.json'), '{}');
    const { start, home } = setup({}, tempDir(), { configDir });
    expect(fs.existsSync(path.join(configDir, 'left.json'))).toBe(false);

    const [first, second] = [await start(), await start({ resumeSessionId: null })];
    expect(fs.readdirSync(configDir)).toHaveLength(2);
    await first.stop();
    expect(fs.readdirSync(configDir)).toHaveLength(1);
    await second.kill();
    await vi.waitFor(() => expect(fs.readdirSync(configDir)).toEqual([]));
    await expect(start({ cwd: path.join(home, 'gone') })).rejects.toThrow();
    expect(fs.readdirSync(configDir)).toEqual([]);
  });

  it('starts no CLI, with a screen or without, when the file with what the chat is told cannot be written', async () => {
    const configDir = path.join(tempDir(), 'mcp');
    const { start, records } = setup({}, tempDir(), { configDir });
    fs.mkdirSync(configDir, { mode: 0o500 });
    for (const screen of [null, { cols: 80, rows: 24 }]) {
      await expect(start({ screen })).rejects.toThrow("the app could not write the files with this chat's instructions (EACCES: permission denied).");
    }
    expect(records()).toEqual([]);
  });

  it('asks the user in manual mode and passes the answers back to the CLI', async () => {
    const { start, records } = setup({
      turns: [
        [
          { ask: { request_id: 'req-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'touch x' } } } },
          { ask: { request_id: 'req-2', request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: 'y' }, agent_id: 'a1' } } },
          result(),
        ],
      ],
    });
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    chat.prompt('Make a file');

    await waitFor((e) => e.type === 'item' && e.item.type === 'permission_request');
    expect(events.slice(-2)).toEqual([
      { type: 'state', state: 'needs_permission' },
      { type: 'item', item: { type: 'permission_request', requestId: 'req-1', tool: 'Bash', input: { command: 'touch x' } }, call: { waits: [], unsure: [] } },
    ]);
    chat.answerPermission('req-1', true);
    await waitFor((e) => e.type === 'item' && e.item.type === 'permission_request' && e.item.requestId === 'req-2');
    expect(events.at(-1)).toMatchObject({ call: { byAgent: true, agentId: 'a1' } });
    chat.answerPermission('req-2', false);
    await waitFor((e) => e.type === 'turn_end');

    const answers = records().filter((r) => r.kind === 'answer');
    expect(answers[0]).toEqual({ kind: 'answer', request_id: 'req-1', response: { behavior: 'allow', updatedInput: { command: 'touch x' } } });
    expect(answers[1].response.behavior).toBe('deny');
  });

  it('a permission request that the CLI takes back closes', async () => {
    const { start } = setup({
      turns: [[
        { out: { type: 'control_request', request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'npm test' } } } },
        { out: { type: 'control_cancel_request', request_id: 'p1' } }, // a hook of the user's own has answered
        { hold: true },
      ]],
    });
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    chat.prompt('test it');
    await waitFor((e) => e.type === 'request_closed' && e.requestId === 'p1');
    expect(events.flatMap((e) => (e.type === 'state' ? [e.state] : []))).toEqual(['working', 'needs_permission', 'working']);
  });

  it('shows AskUserQuestion as a question, also in auto mode, and sends the answers back as the tool input', async () => {
    const questions = [
      { question: 'Which name?', header: 'Name', options: [{ label: 'Short', description: 'One word' }, { label: 'Long' }], multiSelect: false },
    ];
    const { start, records } = setup({
      turns: [[{ ask: { request_id: 'q-1', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions } } } }, result()]],
    });
    const chat = await start({ permissionMode: 'auto' });
    const { events, waitFor } = recorder(chat);
    chat.prompt('Pick a name');

    await waitFor((e) => e.type === 'item' && e.item.type === 'question');
    expect(events.at(-1)).toEqual({
      type: 'item',
      item: {
        type: 'question',
        requestId: 'q-1',
        questions: [
          { question: 'Which name?', header: 'Name', options: [{ label: 'Short', description: 'One word' }, { label: 'Long', description: '' }], multiSelect: false },
        ],
      },
    });
    expect(events.some((e) => e.type === 'state' && e.state === 'needs_permission')).toBe(false);
    chat.answerQuestion('q-1', { 'Which name?': 'Short' });
    await waitFor((e) => e.type === 'turn_end');
    expect(records().find((r) => r.kind === 'answer')).toEqual({
      kind: 'answer',
      request_id: 'q-1',
      response: { behavior: 'allow', updatedInput: { questions, answers: { 'Which name?': 'Short' } } },
    });
  });

  it('shows a question it cannot read as raw input, and a skipped question is refused so the CLI goes on', async () => {
    const input = { questions: 'not a list' };
    const { start, records } = setup({
      turns: [[{ ask: { request_id: 'q-2', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input } } }, result()]],
    });
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    chat.prompt('Ask me');
    await waitFor((e) => e.type === 'item' && e.item.type === 'question');
    expect(events.at(-1)).toEqual({ type: 'item', item: { type: 'question', requestId: 'q-2', questions: [], raw: JSON.stringify(input, null, 1) } });
    chat.answerQuestion('q-2', null);
    await waitFor((e) => e.type === 'turn_end');
    expect(records().find((r) => r.kind === 'answer')).toEqual({
      kind: 'answer',
      request_id: 'q-2',
      response: { behavior: 'deny', message: 'The user skipped this question.' },
    });
  });

    it('reports an account limit after the turn the account refused', async () => {
    const { start } = setup({
      turns: [
        [
          ...streamed('text', ['I will']), // broken off: no 'assistant' message holds it
          { out: { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1797555000 } } },
          { out: { type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: 'You have hit your limit' }] } } },
          { out: { type: 'assistant', parent_tool_use_id: 'agent-1', message: { model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'the subagent goes on' }] } } },
          result({ is_error: true, result: 'You have hit your limit', subtype: 'error_during_execution' }),
        ],
      ],
    });
    const chat = await start();
    const { events, waitFor, works } = recorder(chat);
    chat.prompt('Hi');
    await waitFor((e) => e.type === 'state' && e.state === 'idle');
    // Before turn_end, so the core knows the chat is at its limit when the turn ends.
    expect(events.map((e) => e.type).slice(-4)).toEqual(['item', 'account_limit', 'turn_end', 'state']);
    expect(events.at(-3)).toEqual({ type: 'account_limit', resetsAt: new Date(1797555000_000).toISOString() });
    expect(works()).toBe(0); // the model has not read the prompt
  });

  it('a turn that paid extra usage carried past the limit of the plan is no limit', async () => {
    const { start } = setup({
      turns: [[
        { out: { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1798038008, rateLimitType: 'seven_day', overageStatus: 'allowed', isUsingOverage: true } } },
        assistant([{ type: 'text', text: 'all done' }]),
        result({ result: 'all done' }),
      ]],
    });
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    chat.prompt('Hi');
    expect(await waitFor((e) => e.type === 'turn_end')).toMatchObject({ resultText: 'all done' });
    expect(events.some((e) => e.type === 'account_limit')).toBe(false);
  });

  it('a prompt that comes while the CLI goes on by itself ends with its own answer', async () => {
    const says = (text: string) => assistant([{ type: 'text', text }]);
    const { start } = setup({
      turns: [
        [{ echo: true }, says('an agent looks'), result({ result: 'an agent looks' }), says('it found 42'), { waitUsers: 2 }, result({ result: 'it found 42' }), { sleep: 50 }],
        [{ echo: true }, says('Paris'), result({ result: 'Paris' })],
      ],
    });
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    chat.prompt('start an agent');
    await waitFor((e) => e.type === 'item' && e.item.type === 'assistant_text' && e.item.text === 'it found 42');
    chat.prompt('what is the capital of France?');
    await waitFor((e) => e.type === 'turn_end' && e.resultText !== 'an agent looks');
    expect(events.flatMap((e) => (e.type === 'turn_end' ? [e.resultText] : []))).toEqual(['an agent looks', 'Paris']);
  });

  it('ends a prompt with one turn_end, also when a message sent during it makes the CLI run another turn', async () => {
    const usage = { input_tokens: 1, cache_creation_input_tokens: 2, cache_read_input_tokens: 3, output_tokens: 4 };
    const { start } = setup({
      turns: [
        // The CLI takes the second message only after this turn's last model call: it runs a turn of its own.
        [{ echo: true }, assistant([{ type: 'text', text: 'one' }]), { waitUsers: 2 }, result({ result: 'one', usage, total_cost_usd: 0.5 })],
        // total_cost_usd is the process's running total (0.5, then 0.75): the prompt cost 0.75.
        [{ echo: true }, assistant([{ type: 'text', text: 'two' }]), result({ result: 'two', usage, total_cost_usd: 0.75 })],
      ],
    });
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    chat.prompt('First');
    await waitFor((e) => e.type === 'item' && e.item.type === 'assistant_text');
    chat.sendNow('Second');
    await waitFor((e) => e.type === 'state' && e.state === 'idle');
    await new Promise((r) => setTimeout(r, 100));

    const ends = events.filter((e) => e.type === 'turn_end');
    expect(ends).toEqual([
      {
        type: 'turn_end',
        earlierText: 'one', // the answer to the first message is not lost
        resultText: 'two',
        usage: { inputTokens: 6, outputTokens: 8, cacheReadTokens: 6, costUsd: 0.75, sessionCostUsd: 0.75, contextTokens: null, contextWindow: 1_000_000 },
      },
    ]);
    expect(events.filter((e) => e.type === 'answered')).toEqual([{ type: 'answered', waits: ['Second'] }]);
    expect(events.filter((e) => e.type === 'state').map((e) => (e as { state: string }).state)).toEqual(['working', 'idle']);
  });

  it('an interrupt ends the turn without an error, and hands back a message the CLI had not read', async () => {
    const tail = { out: { type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['[ede_diagnostic]'], session_id: SID } };
    const { start } = setup({
      turns: [
        [{ echo: true }, assistant([{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'tail -f /dev/null' } }]), { hold: true }, tail],
        [{ echo: true }, result({ result: 'must not run' })],
        [{ echo: true }, result({ result: 'READY' })],
      ],
    });
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    chat.prompt('First');
    await waitFor((e) => e.type === 'item' && e.item.type === 'tool_call');
    chat.sendNow('Second');
    expect(await chat.interrupt()).toEqual(['Second']);
    await waitFor((e) => e.type === 'turn_end' && e.resultText === '');
    chat.prompt('Third');
    await waitFor((e) => e.type === 'turn_end' && e.resultText !== '');
    expect(events.filter((e) => e.type === 'turn_end').map((e) => (e as { resultText: string }).resultText)).toEqual(['', 'READY']);
    expect(events.some((e) => e.type === 'item' && e.item.type === 'error')).toBe(false);
  });

  it('an interrupt also hands back a message the CLI took when the model said nothing since', async () => {
    const { start, records } = setup({
      turns: [
        [{ echo: true }, { waitUsers: 2 }, assistant([{ type: 'text', text: 'one' }]), result({ result: 'one' })],
        [{ echo: true }, { ask: { request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {} } } }, { hold: true }, result({ result: '' })],
      ],
    });
    const chat = await start();
    const { waitFor } = recorder(chat);
    chat.prompt('First');
    chat.sendNow('Second');
    await waitFor((e) => e.type === 'item' && e.item.type === 'permission_request');
    chat.answerPermission('p1', true);
    await waitFor(() => records().some((r) => r.kind === 'answer'));
    expect(await chat.interrupt()).toEqual(['Second']);
  });

  it('keeps going after a malformed line from the CLI', async () => {
    const { start } = setup({
      turns: [[{ raw: '{"type":"assistant","message":{"content":[null]}}' }, { raw: 'not json' }, { raw: '{"type":"rate_limit_event","rate_limit_info":{"unifiedWindows":{"five_hour":{"utilization":0.5,"resetsAt":1e20}}}}' }, result()]],
    });
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    chat.prompt('Hi');
    expect(await waitFor((e) => e.type === 'turn_end')).toMatchObject({ resultText: 'Hello' });
    expect(events.flatMap((e) => (e.type === 'unreadable' ? e.lines : []))).toEqual([
      { type: 'none', why: 'not JSON' },
      { type: 'rate_limit_event', why: 'RangeError' },
    ]);
  });

  it('counts a line of an unknown type only when its turn brought nothing else', async () => {
    const { start } = setup({
      turns: [
        [{ raw: '{"type":"news"}' }, { raw: '{"type":"assistant","message":{"content":[{"type":"text","text":"Hello"}]}}' }, result()],
        [{ raw: '{"type":"reply"}' }, result()],
      ],
    });
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    chat.prompt('one');
    await waitFor((e) => e.type === 'turn_end');
    expect(events.filter((e) => e.type === 'unreadable')).toEqual([]);
    chat.prompt('two');
    await waitFor(() => events.filter((e) => e.type === 'turn_end').length === 2);
    expect(events.filter((e) => e.type === 'unreadable')).toEqual([{ type: 'unreadable', lines: [{ type: 'reply', why: 'a type that the app does not know' }] }]);
  });

  // Claude Code runs each Bash command in its own process group: ending the CLI's group alone would leave them running.
  it.each(['stop', 'kill'] as const)(
    '%s() ends the CLI and its children, also when the CLI ignores SIGTERM and a child runs in its own group',
    async (how) => {
      const { start, records } = setup({ stubborn: true }, tempDir(), { stopGraceMs: 200 });
      const chat = await start();
      const { waitFor } = recorder(chat);
      await waitFor(() => records().some((r) => r.kind === 'bash'));
      const children: number[] = records()
        .filter((r) => r.kind === 'grandchild' || r.kind === 'bash')
        .map((r) => r.pid);
      await chat[how]();
      for (let i = 0; i < 2_000 && children.some(isPidAlive); i++) await new Promise((r) => setTimeout(r, 20));
      expect(children.filter(isPidAlive)).toEqual([]);
      expect(await waitFor((e) => e.type === 'exit')).toBeTruthy();
    },
  );

  it('stop() interrupts the turn first, and ends a command that outlives its CLI', async () => {
    const { start, records } = setup({ leaves: true, turns: [[{ hold: true }]] });
    const chat = await start();
    chat.prompt('Run it');
    const bash = () => records().find((r) => r.kind === 'bash');
    const asked = () => records().some((r) => r.kind === 'stdin' && r.message.type === 'user');
    for (let i = 0; i < 2_000 && !(bash() && asked()); i++) await new Promise((r) => setTimeout(r, 20));
    const { pid } = bash()!;
    await chat.stop();
    expect(records().some((r) => r.kind === 'stdin' && r.message.request?.subtype === 'interrupt')).toBe(true);
    for (let i = 0; i < 2_000 && isPidAlive(pid); i++) await new Promise((r) => setTimeout(r, 20));
    expect(isPidAlive(pid)).toBe(false);
  });

  it('changes model, effort and permission mode with live control requests', async () => {
    const { start, records } = setup({});
    const chat = await start();
    await chat.setModel('sonnet');
    await chat.setEffort('high');
    await chat.setPermissionMode('auto');
    const requests = records()
      .filter((r) => r.kind === 'stdin' && r.message.type === 'control_request')
      .map((r) => r.message.request);
    expect(requests).toEqual([
      { subtype: 'initialize' }, // sent at start, for the slash commands
      { subtype: 'set_model', model: 'sonnet' },
      { subtype: 'apply_flag_settings', settings: { effortLevel: 'high' } },
      { subtype: 'set_permission_mode', mode: 'auto' },
    ]);
  });

  it('reports slash commands, sends pasted images, and shows edit diffs and tool images', async () => {
    const png = Buffer.from('fake png bytes').toString('base64');
    const huge = 'A'.repeat(2 * 1024 * 1024); // 1.5 MB decoded: over the stand-in store's 1 MB
    const { start, records, images } = setup({
      init: {
        commands: [
          { name: 'compact', description: 'Free up context', argumentHint: '<instructions>' },
          { name: 'notes', description: 'Write notes (user)', argumentHint: '', descriptionEnding: ' (user)' },
        ],
      },
      turns: [
        [
          { echo: true },
          { out: { type: 'system', subtype: 'init', session_id: SID, slash_commands: ['compact', 'notes', 'review'] } },
          assistant([{ type: 'tool_use', id: 'w1', name: 'Write', input: { file_path: '/r/new.txt', content: 'one\ntwo\n' } }]),
          { out: { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'w1', content: 'File created' }] }, tool_use_result: { type: 'create', filePath: '/r/new.txt', content: 'one\ntwo\n', structuredPatch: [] } } },
          assistant([{ type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: '/r/a.txt', old_string: 'alpha', new_string: 'beta' } }]),
          {
            out: {
              type: 'user',
              message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'e1', content: 'updated' }] },
              tool_use_result: { filePath: '/r/a.txt', structuredPatch: [{ oldStart: 4, oldLines: 3, newStart: 4, newLines: 3, lines: [' x', '-alpha', '+beta', ' y'] }] },
            },
          },
          // No tool_use_result: the diff comes from the tool's input.
          assistant([{ type: 'tool_use', id: 'e2', name: 'Edit', input: { file_path: '/r/b.txt', old_string: 'a\nb', new_string: 'a\nc' } }]),
          toolResult('e2', 'updated'),
          assistant([{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: '/r/pic.png' } }]),
          {
            out: {
              type: 'user',
              message: {
                role: 'user',
                content: [
                  {
                    type: 'tool_result',
                    tool_use_id: 'r1',
                    content: [
                      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } },
                      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: huge } },
                    ],
                  },
                ],
              },
            },
          },
          assistant([{ type: 'tool_use', id: 's1', name: 'Bash', input: { command: 'npm test' } }, { type: 'tool_use', id: 's2', name: 'Bash', input: { command: 'rm a' } }]),
          { out: { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 's1', is_error: true, content: 'Exit code 1\n2 tests failed' }, { type: 'tool_result', tool_use_id: 's2', is_error: true, content: 'The user refused this in Orchestrator.' }] } } },
          { out: { type: 'system', subtype: 'commands_changed', commands: [{ name: 'compact', description: 'Free up context', argumentHint: '' }] } },
          { out: { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 1, post_tokens: 7 } } },
          result(),
        ],
      ],
    });
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    await waitFor((e) => e.type === 'commands');
    chat.prompt('What is in this picture?', [{ mimeType: 'image/png', data: png }]);
    await waitFor((e) => e.type === 'turn_end');

    const commands = events.filter((e) => e.type === 'commands').map((e) => e.type === 'commands' && e.commands);
    expect(commands).toEqual([
      [
        { name: 'compact', description: 'Free up context', hint: '<instructions>' },
        { name: 'notes', description: 'Write notes', hint: '' },
      ],
      [
        { name: 'compact', description: 'Free up context', hint: '<instructions>' },
        { name: 'notes', description: 'Write notes', hint: '' },
        { name: 'review', description: '', hint: '' },
      ],
      [{ name: 'compact', description: 'Free up context', hint: '' }],
    ]);
    expect(events.filter((e) => e.type === 'compacted')).toEqual([{ type: 'compacted', contextTokens: 7 }]);
    expect(events.find((e) => e.type === 'turn_end')).toMatchObject({ usage: { contextTokens: 7 } });
    const user = records().find((r) => r.kind === 'stdin' && r.message.type === 'user').message;
    expect(user.message.content).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } },
      { type: 'text', text: 'What is in this picture?' },
    ]);
    const results = events.flatMap((e) => (e.type === 'item' && e.item.type === 'tool_result' ? [e.item] : []));
    expect(results.map((r) => r.diffs)).toEqual([
      [{ path: '/r/new.txt', created: true, truncated: false, hunks: [{ oldStart: 0, newStart: 1, lines: ['+one', '+two'] }] }],
      [{ path: '/r/a.txt', created: false, truncated: false, hunks: [{ oldStart: 4, newStart: 4, lines: [' x', '-alpha', '+beta', ' y'] }] }],
      [{ path: '/r/b.txt', created: false, truncated: false, hunks: [{ oldStart: 1, newStart: 1, lines: [' a', '-b', '+c'] }] }],
      undefined,
      undefined,
      undefined,
    ]);
    expect(results.slice(4).map((r) => [r.ok, r.exitCode])).toEqual([[false, 1], [false, undefined]]); // what was refused never ran
    expect(results[3]).toMatchObject({ images: [{ id: 'img-1', mimeType: 'image/png' }], text: expect.stringMatching(/image of 1\.5 MB was not kept/) });
    expect(images.saved.map((s) => s.data)).toEqual([png]);
  });

  it('reports a crash with an error and a stop without one', async () => {
    const { start } = setup({ turns: [[{ exit: 3 }]] });
    const crashing = await start();
    const crash = recorder(crashing);
    crashing.prompt('Hi');
    const crashed = await crash.waitFor((e) => e.type === 'exit');
    expect(crashed).toMatchObject({ type: 'exit', code: 3, error: expect.any(String) });

    const stopping = await start();
    const stop = recorder(stopping);
    await stopping.stop();
    expect(await stop.waitFor((e) => e.type === 'exit')).toMatchObject({ error: null });
  });

  it('costs each turn from the running total the CLI reports', async () => {
    const { start } = setup({ turns: [[result({ total_cost_usd: 0.01 })], [result({ total_cost_usd: 0.03 })]] });
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    chat.prompt('One');
    await waitFor((e) => e.type === 'turn_end');
    chat.prompt('Two');
    await waitFor((e) => e.type === 'turn_end' && events.filter((x) => x.type === 'turn_end').length === 2);
    const costs = events.filter((e) => e.type === 'turn_end').map((e) => (e as { usage: { costUsd: number } }).usage.costUsd);
    expect(costs.map((c) => Math.round(c * 1000) / 1000)).toEqual([0.01, 0.02]);
  });

  it("costs a resumed session's first turn from the total its last process reported", async () => {
    const turnCost = async (base: number | undefined, total: number) => {
      const { start } = setup({ turns: [[result({ total_cost_usd: total })]] });
      const chat = await start({ sessionCostUsd: base });
      const { events, waitFor } = recorder(chat);
      chat.prompt('Again');
      await waitFor((e) => e.type === 'turn_end');
      const usage = (events.find((e) => e.type === 'turn_end') as { usage: { costUsd: number; sessionCostUsd: number } }).usage;
      return [Math.round(usage.costUsd * 1000) / 1000, usage.sessionCostUsd];
    };
    expect(await turnCost(0.3, 0.32)).toEqual([0.02, 0.32]); // the CLI's total holds the earlier turns
    expect(await turnCost(0.3, 0.02)).toEqual([0.02, 0.02]); // a CLI that counts from zero again
  });

  it('is not brought down by a CLI that ends before it was asked anything', async () => {
    const real = readline.createInterface;
    vi.spyOn(readline, 'createInterface').mockImplementationOnce(((o: readline.ReadLineOptions) => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300); // the CLI is over before the app writes to it
      return real(o);
    }) as typeof real);
    const thrown: unknown[] = [];
    const caught = (err: unknown) => void thrown.push(err);
    process.prependListener('uncaughtException', caught);
    try {
      const adapter = createClaudeAdapter({ command: '/usr/bin/false', home: tempDir() });
      expect(await adapter.probe(account('claude'))).toMatchObject({ installed: true, signedIn: null });
      await new Promise((r) => setTimeout(r, 50));
    } finally {
      process.off('uncaughtException', caught);
    }
    expect(thrown).toEqual([]);
  });

  it('probes the account without a model call', async () => {
    const signedIn = setup({
      init: {
        account: { email: 'someone@example.com', subscriptionType: 'Claude Max' },
        models: [
          { value: 'haiku', displayName: 'Haiku', supportsEffort: true, supportedEffortLevels: ['low', 'high', 'turbo'] },
          // Some accounts' CLIs give the version only in the description.
          { value: 'sonnet', displayName: 'Sonnet', description: 'Sonnet 5.5 · Most efficient for simpler tasks' },
          { value: 'default', displayName: 'Default (recommended)', description: 'Opus 5.5 · For complex work' },
        ],
      },
    });
    expect(await signedIn.adapter.probe(account('claude'))).toEqual({
      installed: true,
      signedIn: true,
      plan: 'Claude Max',
      email: 'someone@example.com',
      orgName: null,
      loginExpiresAt: null,
      models: [
        { id: 'haiku', label: 'Haiku', efforts: ['low', 'high'], contextWindow: null },
        { id: 'sonnet', label: 'Sonnet 5.5', efforts: [], contextWindow: null },
        { id: 'default', label: 'Default (recommended)', efforts: [], contextWindow: null },
      ],
      cliVersion: '2.1.352',
      testedVersion: true,
    });
    const start = signedIn.records().find((r) => r.kind === 'start' && r.args.includes('-p'));
    expect(start.args).toContain('--no-session-persistence');

    // `claude auth status` JSON reports email, orgName, loginExpiresAt and signed-out state (even on exit 1).
    const withStatus = setup({
      authStatus: {
        loggedIn: true,
        authMethod: 'claude.ai',
        email: 'alex@acme.example',
        orgId: 'org-1',
        orgName: 'Acme Corp',
        loginExpiresAt: '2026-12-30T12:00:00Z',
        configDirectory: '/Users/alex/.claude',
      },
      init: {
        account: { subscriptionType: 'Claude Team' },
        models: [{ value: 'sonnet', displayName: 'Sonnet' }],
      },
    });
    expect(await withStatus.adapter.probe(account('claude'))).toMatchObject({
      installed: true,
      signedIn: true,
      plan: 'Claude Team',
      email: 'alex@acme.example',
      orgName: 'Acme Corp',
      loginExpiresAt: '2026-12-30T12:00:00.000Z',
    });
    const statusLoggedOut = setup({ authStatus: { loggedIn: false }, authStatusExit: 1 });
    expect(await statusLoggedOut.adapter.probe(account('claude'))).toEqual({
      installed: true,
      signedIn: false,
      plan: null,
      email: null,
      orgName: null,
      loginExpiresAt: null,
      models: [],
      cliVersion: '2.1.352',
      testedVersion: true,
    });
    // Logout runs `claude auth logout` and never leaks CLI stderr/URLs into thrown errors.
    await withStatus.adapter.signOut!(account('claude'));
    expect(withStatus.records().some((r) => r.kind === 'start' && r.args[0] === 'auth' && r.args[1] === 'logout')).toBe(true);
    const logoutFails = setup({ logoutFail: 'secret_token=SUPER_SECRET_VALUE https://claude.example/?code=123' });
    await expect(logoutFails.adapter.signOut!(account('claude'))).rejects.toThrow('claude auth logout failed (exit 1).');
    await logoutFails.adapter.signOut!(account('claude')).catch((e: Error) => {
      expect(e.message).not.toContain('SUPER_SECRET_VALUE');
      expect(e.message).not.toContain('https://');
    });

    const signedOut = setup({ init: { account: { tokenSource: 'none' }, models: [] }, version: '2.0.1' });
    expect(await signedOut.adapter.probe(account('claude'))).toMatchObject({ installed: true, signedIn: false, plan: null, email: null, orgName: null, loginExpiresAt: null, testedVersion: false });
    // A CLI that fails before it says who is signed in leaves the question open: "could not check", not signed out.
    const failed = setup({ initFails: 'API Error: Connection error.' });
    expect(await failed.adapter.probe(account('claude'))).toMatchObject({ installed: true, signedIn: null, plan: null, email: null, orgName: null, loginExpiresAt: null, cliVersion: '2.1.352' });
  });

  it('closes stdin on auth status, does not wait for a slow auth status, kills a stubborn logout, and keeps CLAUDE_CONFIG_DIR unchanged', async () => {
    // Keeps CLAUDE_CONFIG_DIR byte-for-byte as listed (e.g. trailing slash preserved for keychain hash).
    const home = tempDir();
    expect(claudeEnv(account('claude', '~/.claude-personal/'), home).CLAUDE_CONFIG_DIR).toBe(path.join(home, '.claude-personal/'));

    // Fault 1a: a CLI that reads stdin on `auth status` gets EOF immediately and does not hang 15 s.
    const readsStdin = setup({ authStatusReadsStdin: true, init: { account: { email: 'fast@example.com' }, models: [] } }, undefined, { authStatusTimeoutMs: 20_000 });
    const t0 = Date.now();
    const res1 = await readsStdin.adapter.probe(account('claude'));
    expect(Date.now() - t0).toBeLessThan(9_000);
    expect(res1).toMatchObject({ installed: true, signedIn: true, email: 'fast@example.com' });

    // Fault 1b: a slow `auth status` does not make `initializeOnly` wait 15 s.
    const slowStatus = setup({ authStatusDelayMs: 20_000, init: { account: { email: 'init@example.com' }, models: [] } }, undefined, { authStatusTimeoutMs: 20_000 });
    const t1 = Date.now();
    const res2 = await slowStatus.adapter.probe(account('claude'));
    expect(Date.now() - t1).toBeLessThan(9_000);
    expect(res2).toMatchObject({ installed: true, signedIn: true, email: 'init@example.com' });

    // Fault 4a: a logout CLI that ignores SIGTERM is killed with SIGKILL (and its child) on timeout.
    const stubborn = setup({ logoutStubborn: true });
    const childPid = () => stubborn.records().find((r) => r.kind === 'logout_child')?.pid as number | undefined;
    // On a busy Mac it may be killed before it has started that child: only a try in which it has says something.
    for (let timeoutMs = 150; !childPid(); timeoutMs *= 2) {
      const t2 = Date.now();
      await expect(stubborn.adapter.signOut!(account('claude'), { timeoutMs })).rejects.toThrow('timed out');
      expect(Date.now() - t2 - timeoutMs).toBeLessThan(9_000);
    }
    // Give OS a brief tick to reap the killed process group.
    await new Promise((r) => setTimeout(r, 100));
    expect(isPidAlive(childPid()!)).toBe(false);
  });

  it('tells a missing claude apart from a signed-out one, and refuses to start without spawning', async () => {
    const home = tempDir();
    const before = process.env.PATH;
    process.env.PATH = home; // neither on PATH nor in <home>/.local/bin
    try {
      const missing = createClaudeAdapter({ home });
      expect(await missing.probe(account('claude'))).toEqual({
        installed: false,
        signedIn: false,
        plan: null,
        email: null,
        orgName: null,
        loginExpiresAt: null,
        models: [],
        cliVersion: null,
        testedVersion: false,
      });
      await expect(
        missing.start({ account: account('claude'), cwd: home, model: 'haiku', effort: null, permissionMode: 'auto', readOnly: true, resumeSessionId: null, instructions: '', mcp: MCP, saveImage: () => null }),
      ).rejects.toThrow('claude (Claude Code) is not installed: not on PATH and not in ~/.local/bin.');
    } finally {
      process.env.PATH = before;
    }
  });

  it('takes a title for the cut beginning of the first message only when that shows', async () => {
    const home = tempDir();
    const folder = path.join(home, '.claude', 'projects', '-tmp-a');
    fs.mkdirSync(folder, { recursive: true });
    const plan = '/Users/me/code/shop/docs/plan-for-the-search.md say what is missing';
    const noted = `[Note from the app] The user wrote to your chat "B", not to you.\n\n${NOTES_END}\n\n`;
    const chats: [message: string, customTitle: string, title: string][] = [
      ['Search is slow', 'Search', 'Search'], // the user typed it in Claude Code
      [plan, `${plan.slice(0, 20)}...`, 'say what is missing'],
      [`${noted}Search is slow`, '', 'Search is slow'], // what the app put in front is no title
      [`[Image #1] [Image #2] ${noted}Search is slow`, '', 'Search is slow'], // the CLI puts pasted images before all of it
      ['[Image #1] Search is slow', '', 'Search is slow'],
      [`${noted}Search is slow`, noted.slice(0, 40), 'Search is slow'], // cut from the whole prompt
      [`[Image #1] ${noted}Search is slow`, `[Image #1] ${noted.slice(0, 20)}…`, 'Search is slow'],
      [`${noted}Search is slow\n\n${NOTES_END}`, '', `Search is slow ${NOTES_END}`], // the first such line is the app's
      [plan, `${plan.slice(0, 20)}…`, 'say what is missing'],
      [plan, plan.slice(0, 40), 'say what is missing'],
      [plan, 'What the plan for the search still leaves out', 'What the plan for the search still leaves out'],
    ];
    for (const [i, [content, customTitle]] of chats.entries())
      fs.writeFileSync(path.join(folder, `s${i}.jsonl`), [{ type: 'user', cwd: '/tmp/a', message: { role: 'user', content } }, { type: 'custom-title', customTitle }].map((l) => JSON.stringify(l)).join('\n') + '\n');
    const listed = await createClaudeAdapter({ home }).listExisting(account('claude'));
    expect(chats.map((_, i) => listed.find((c) => c.sessionId === `s${i}`)!.title)).toEqual(chats.map(([, , title]) => title));
  });

  it('lists the chats on disk with titles, models and the ones open elsewhere', async () => {
    const home = tempDir();
    const projects = path.join(home, '.claude', 'projects', '-tmp-a');
    const sessions = path.join(home, '.claude', 'sessions');
    fs.mkdirSync(projects, { recursive: true });
    fs.mkdirSync(sessions, { recursive: true });
    const write = (dir: string, id: string, lines: object[]) =>
      fs.writeFileSync(path.join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    const user = (content: unknown) => ({ type: 'user', cwd: '/tmp/a', message: { role: 'user', content } });
    const reply = (model: string) => ({ type: 'assistant', cwd: '/tmp/a', message: { model, content: [] } });

    write(projects, 'named', [
      user('first words'),
      reply('claude-sonnet-5-5'),
      { type: 'ai-title', aiTitle: 'AI title' },
      { type: 'custom-title', customTitle: 'My title' },
    ]);
    const long = 'Please look at the import job that lost rows last night and tell me what changed in the schema since March';
    write(projects, 'tagged', [user('<command-name>/clear</command-name>'), user('<pasted_content id="1a2b">\nPlan the new search\n</pasted_content id="1a2b">')]);
    write(projects, 'untitled', [user('<command-name>/clear</command-name>'), user([{ type: 'text', text: long }]), reply('claude-haiku-5-5')]);
    // A big chat: only its head and tail are read, the title is near the end.
    const filler = '\n' + Array.from({ length: 4000 }, (_, i) => JSON.stringify({ type: 'progress', n: i, pad: 'x'.repeat(100) })).join('\n');
    fs.writeFileSync(
      path.join(projects, 'big.jsonl'),
      [JSON.stringify(user('big chat start')) + filler, JSON.stringify(reply('claude-opus-5-5')), JSON.stringify({ type: 'ai-title', aiTitle: 'Big title' })].join('\n') + '\n',
    );
    // A chat of this app's own process is not "open elsewhere".
    const { start, records } = setup({}, home);
    const own = await start();
    await recorder(own).waitFor(() => records().some((r) => r.kind === 'start'));
    const ownPid = records().find((r) => r.kind === 'start').pid;
    const procStart = execFileSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], { env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' } })
      .toString()
      .trim();
    fs.writeFileSync(path.join(sessions, '1.json'), JSON.stringify({ pid: process.pid, procStart, sessionId: 'named' }));
    // A live pid that a later process got: the start time does not match.
    write(projects, 'reused', [user('reused pid chat')]);
    fs.writeFileSync(path.join(sessions, '4.json'), JSON.stringify({ pid: process.pid, procStart: 'Mon Jan  1 00:00:00 2024', sessionId: 'reused' }));
    // Headless runs of other tools in temp folders are left out; the same kind of run in a project stays.
    const headless = (cwd: string) => ({ type: 'user', cwd, entrypoint: 'sdk-cli', message: { role: 'user', content: 'scripted run' } });
    write(projects, 'tmp-run', [headless('/private/var/folders/ab/T/run-1')]);
    write(projects, 'repo-run', [headless('/work/repo')]);
    fs.writeFileSync(path.join(sessions, '2.json'), JSON.stringify({ pid: 2 ** 22 + 12345, sessionId: 'untitled' }));
    fs.writeFileSync(path.join(sessions, '3.json'), JSON.stringify({ pid: ownPid, sessionId: 'big' }));
    // Another account's folder is not mixed in.
    const personal = path.join(home, '.claude-personal', 'projects', '-tmp-b');
    fs.mkdirSync(personal, { recursive: true });
    write(personal, 'personal', [user('personal chat')]);

    const adapter = createClaudeAdapter({ home });
    const chats = await adapter.listExisting(account('claude'));
    const byId = Object.fromEntries(chats.map((c) => [c.sessionId, c]));
    expect(Object.keys(byId).sort()).toEqual(['big', 'named', 'repo-run', 'reused', 'tagged', 'untitled']);
    expect(byId.tagged!.title).toBe('Plan the new search');
    expect(byId.reused!.openElsewhere).toBe(false);

    // Which of some sessions are open, and what the CLI of one says of itself: read anew each time.
    expect([...(await adapter.openElsewhereIds!(account('claude'), ['named', 'reused', 'big']))]).toEqual(['named']);
    expect(await adapter.outsideStatus!('named')).toBeNull(); // an older CLI
    const says = (x: object) => fs.writeFileSync(path.join(sessions, '1.json'), JSON.stringify({ pid: process.pid, procStart, sessionId: 'named', ...x }));
    says({ status: 'shell', statusUpdatedAt: 1_766_000_000_000 });
    expect(await adapter.outsideStatus!('named')).toEqual({ state: 'shell', at: 1_766_000_000_000 });
    says({ status: 'idle', statusUpdatedAt: 1_766_000_005_000 });
    expect(await adapter.outsideStatus!('named')).toEqual({ state: 'idle', at: 1_766_000_005_000 });
    // The regular looks read each record once and ask once where the folder is, until another one stands in its place.
    const named = () => adapter.openElsewhereIds!(account('claude'), ['named'], { look: true });
    const [reads, folders] = [vi.spyOn(fs.promises, 'readFile'), vi.spyOn(fs.promises, 'realpath')];
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (let i = 0; i < 10; i++) {
        vi.setSystemTime(Date.now() + 2_000);
        expect([...(await named())]).toEqual(['named']);
        expect(await adapter.outsideStatus!('named')).toMatchObject({ state: 'idle' });
      }
      expect([reads.mock.calls.filter(([f]) => String(f).endsWith('1.json')).length, folders.mock.calls.length]).toEqual([1, 2]);
      fs.renameSync(sessions, `${sessions}-old`);
      fs.mkdirSync(`${sessions}-new`);
      fs.symlinkSync(`${sessions}-new`, sessions);
      vi.setSystemTime(Date.now() + 2_000);
      expect([...(await named())]).toEqual([]);
      fs.rmSync(sessions);
      fs.renameSync(`${sessions}-old`, sessions);
    } finally {
      vi.useRealTimers();
      reads.mockRestore();
      folders.mockRestore();
    }
    expect(byId.named).toMatchObject({ accountId: 'claude-account', cwd: '/tmp/a', title: 'My title', model: 'claude-sonnet-5-5', openElsewhere: true });
    expect(byId.untitled!.title).toBe(long.slice(0, 79) + '…');
    expect(byId.untitled).toMatchObject({ model: 'claude-haiku-5-5', openElsewhere: false });
    expect(byId.big).toMatchObject({ title: 'Big title', model: 'claude-opus-5-5', openElsewhere: false });
    expect(byId.big!.lastUsedAt).toMatch(/^\d{4}-\d\d-\d\dT/);

    const personalChats = await adapter.listExisting(account('claude', '~/.claude-personal'));
    expect(personalChats.map((c) => [c.sessionId, c.title])).toEqual([['personal', 'personal chat']]);
    await own.stop();
  });

  it('reads what the user typed in a terminal, and not what the CLI writes beside it', () => {
    const lines = [
      '<div> is not centred',
      '<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>the last commit</command-args>',
      '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>opus</command-args>', // only the CLI answers it
      '<local-command-stdout>Set model to opus</local-command-stdout>',
      [{ type: 'text', text: '<system-reminder>\nthe date\n</system-reminder>' }, { type: 'text', text: 'the words of the user' }],
    ].map((content, i) => JSON.stringify({ type: 'user', uuid: `u${i}`, message: { role: 'user', content } }));
    expect(parseClaudeLines(lines, BLANK, 'append').userPrompts).toEqual(['<div> is not centred', '/review the last commit', 'the words of the user']);
    expect(parseClaudeLines(lines.slice(2, 4), BLANK, 'append').state.inTurn).toBe(false);
  });

  it('skips subagent files and tail-reads large or corrupt Claude transcripts cleanly', async () => {
    const home = tempDir();
    const projects = path.join(home, '.claude', 'projects', '-work-app');
    fs.mkdirSync(projects, { recursive: true });
    // Subagent file by name and pure-sidechain file must not be listed as outside chats.
    fs.writeFileSync(
      path.join(projects, 'agent-sub1.jsonl'),
      JSON.stringify({ type: 'user', cwd: '/work/app', message: { role: 'user', content: 'subagent work' } }) + '\n',
    );
    fs.writeFileSync(
      path.join(projects, 'sidechain-only.jsonl'),
      JSON.stringify({ type: 'user', isSidechain: true, cwd: '/work/app', message: { role: 'user', content: 'sidechain' } }) + '\n',
    );
    // Main session > 2 MB with corrupt lines, base64 image in tool_result, oversized tool output, and edit diff.
    const pad = JSON.stringify({ type: 'progress', pad: 'p'.repeat(1000) });
    const bigLines = [
      JSON.stringify({ type: 'user', cwd: '/work/app', timestamp: '2026-12-01T10:00:00Z', message: { role: 'user', content: 'early prompt' } }),
      ...Array.from({ length: 2400 }, () => pad),
      '{not valid json',
      JSON.stringify({ type: 'user', cwd: '/work/app', timestamp: '2026-12-02T10:00:00Z', message: { role: 'user', content: 'fix token refresh' } }),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-02T10:00:05Z',
        message: {
          model: 'claude-sonnet-5-5',
          content: [
            { type: 'thinking', thinking: 'checking auth' },
            { type: 'tool_use', id: 'c1', name: 'Edit', input: { file_path: 'auth.ts', old_string: 'a', new_string: 'b' } },
          ],
        },
      }),
      JSON.stringify({
        type: 'user',
        timestamp: '2026-12-02T10:00:06Z',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'c1',
              content: [
                { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
                { type: 'text', text: 'x'.repeat(5000) },
              ],
            },
          ],
        },
      }),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-02T10:00:07Z',
        message: { model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'Updated auth.ts.' }] },
      }),
      // Compact summary must not appear as user text or enter userPrompts/title.
      JSON.stringify({
        type: 'user',
        isCompactSummary: true,
        cwd: '/work/app',
        timestamp: '2026-12-02T10:00:08Z',
        message: { role: 'user', content: 'This session is being continued from a previous conversation...' },
      }),
      // >256 KB trailing noise after the last assistant line so listClaudeChats misses model,
      // while readClaudeTranscript still recovers it.
      JSON.stringify({ type: 'progress', pad: 'z'.repeat(300_000) }),
      // Earlier valid cost-state, newer valid cost-state, then invalid ones that must be ignored.
      JSON.stringify({ type: 'cost-state', sessionId: 'main-1', totalCostUSD: 0.42 }),
      JSON.stringify({ type: 'cost-state', sessionId: 'main-1', totalCostUSD: 1.2002920000000001 }),
      JSON.stringify({ type: 'cost-state', sessionId: 'main-1', totalCostUSD: -5 }),
      JSON.stringify({ type: 'cost-state', sessionId: 'main-1', totalCostUSD: 'bad' }),
    ];
    const mainFile = path.join(projects, 'main-1.jsonl');
    fs.writeFileSync(mainFile, bigLines.join('\n') + '\n');
    // File without a cost-state line stays null.
    const noCostFile = path.join(projects, 'no-cost.jsonl');
    fs.writeFileSync(noCostFile, JSON.stringify({ type: 'user', cwd: '/work/app', message: { role: 'user', content: 'plain' } }) + '\n');
    // A staged copy in another project folder must not duplicate main-1 in listClaudeChats.
    const stagedDir = path.join(home, '.claude', 'projects', '-work-wt');
    fs.mkdirSync(stagedDir, { recursive: true });
    fs.copyFileSync(mainFile, path.join(stagedDir, 'main-1.jsonl'));

    const acc = account('claude');
    const listed = await listClaudeChats(acc, home, new Set());
    expect(listed.map((c) => c.sessionId).sort()).toEqual(['main-1', 'no-cost']);
    expect(listed.find((c) => c.sessionId === 'main-1')!.model).toBeNull();

    const tr = await readClaudeTranscript(acc, home, 'main-1');
    expect(tr).not.toBeNull();
    expect(tr!.truncated).toBe(false); // the padding is nothing that the app uses
    expect(tr!.model).toBe('claude-sonnet-5-5');
    expect(tr!.costUsd).toBeCloseTo(1.200292, 6);
    expect(readClaudeSessionCost(mainFile)).toBeCloseTo(1.200292, 6);
    expect((await readClaudeTranscript(acc, home, 'no-cost'))!.costUsd).toBeNull();
    expect(readClaudeSessionCost(noCostFile)).toBeNull();
    // Cost-state buried behind >256 KB of trailing progress lines is still found by the 2 MB fallback.
    const buriedFile = path.join(projects, 'buried-cost.jsonl');
    fs.writeFileSync(
      buriedFile,
      [
        JSON.stringify({ type: 'cost-state', sessionId: 'buried-cost', totalCostUSD: 0.75 }),
        JSON.stringify({ type: 'progress', pad: 'q'.repeat(300_000) }),
      ].join('\n') + '\n',
    );
    expect(readClaudeSessionCost(buriedFile)).toBeCloseTo(0.75, 6);
    expect(tr!.userPrompts).toEqual(['early prompt', 'fix token refresh']);
    expect(tr!.entries.map((e) => e.item.type)).toEqual(['user_text', 'user_text', 'thinking', 'tool_call', 'tool_result', 'assistant_text']);
    const result = tr!.entries[4]!.item;
    expect(result.type).toBe('tool_result');
    if (result.type === 'tool_result') {
      expect(result.text.length).toBeLessThan(4100);
      expect(result.text).toContain('(truncated)');
      expect(result.images).toBeUndefined();
      expect(result.diffs?.[0]?.path).toBe('auth.ts');
    }
    expect(await readClaudeTranscript(acc, home, '../escape')).toBeNull();
  });

  it("reads back to the user's orders of the last day, past all that the CLI copies into the session file", async () => {
    const home = tempDir();
    const dir = path.join(home, '.claude', 'projects', '-work-app');
    fs.mkdirSync(dir, { recursive: true });
    const now = Date.parse('2026-12-22T12:00:00.000Z');
    let n = 0;
    const order = (min: number, text: unknown) => {
      const timestamp = new Date(now - min * 60_000).toISOString();
      const uuid = `u${n++}`;
      const data = 'iVBORw0K'.repeat(20_000);
      const says = (id: string, stop_reason: string, block: object) => ({ type: 'assistant', uuid: `${uuid}-${id}`, timestamp, message: { model: 'claude-opus-5-6', stop_reason, content: [block] } });
      return [
        { type: 'user', uuid, timestamp, origin: { kind: 'human' }, message: { role: 'user', content: text } },
        // The request as it was sent, and what else stands there once per request.
        { type: 'api-request-blob', sessionId: SID, hash: uuid, message: { role: 'user', content: [{ type: 'text', text: 'x'.repeat(300_000) }] } },
        { parentUuid: uuid, isSidechain: false, attachment: { type: 'prompt_snapshot', systemPrompt: ['y'.repeat(100_000)] }, type: 'attachment', uuid: `${uuid}-p`, timestamp },
        says('a', 'tool_use', { type: 'tool_use', id: `t-${uuid}`, name: 'Read', input: { file_path: '/a.png' } }),
        { type: 'user', uuid: `${uuid}-r`, timestamp, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t-${uuid}`, content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }] }] }, toolUseResult: { type: 'image', file: { base64: data } } },
        says('b', 'end_turn', { type: 'text', text: 'Seen' }),
      ];
    };
    const read = async (id: string, ...lines: object[]) => {
      fs.writeFileSync(path.join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l) + '\n').join(''));
      const t = (await readClaudeTranscript(account('claude'), home, id))!;
      return { ...t, orders: t.entries.flatMap(({ item }) => (item.type === 'user_text' ? [item.text] : [])) };
    };
    const many = (count: number, min: (i: number) => number, name: string) => Array.from({ length: count }, (_, i) => order(min(i), `${name} ${i}`)).flat();
    const names = (count: number, name: string, from = 0) => Array.from({ length: count }, (_, i) => `${name} ${i + from}`);
    // Written while the chat worked, and with a reminder of the CLI in front.
    const middle = { parentUuid: 'x', isSidechain: false, attachment: { type: 'queued_command', prompt: 'And the logout', commandMode: 'prompt', origin: { kind: 'human' }, humanTurn: true }, type: 'attachment', uuid: 'q', timestamp: new Date(now).toISOString() };
    const reminded = [{ type: 'text', text: '<system-reminder>\nThe plan is open.\n</system-reminder>' }, { type: 'text', text: 'Take the plan' }];
    const day = await read('day', { type: 'mode', mode: 'auto' }, ...many(12, (i) => 600 - i, 'Order'), ...order(2, reminded), ...order(1, 'Fix the login'), middle);
    expect(day).toMatchObject({ truncated: false, orders: [...names(12, 'Order'), 'Take the plan', 'Fix the login', 'And the logout'] });
    // The tags that the CLI puts around a paste go off, and a line typed with "!" is no order.
    const queued = (prompt: string) => ({ ...middle, uuid: prompt, attachment: { ...middle.attachment, prompt } });
    const [shell, paste] = ['<bash-input>ls</bash-input>', '\n\n<pasted_content id="1">\n<b>Rows</b> are lost\n</pasted_content id="1">'];
    expect((await read('tags', ...order(3, shell), ...order(2, paste), ...order(1, `Why?${paste}`), queued(shell), queued(paste))).orders).toEqual(['<b>Rows</b> are lost', 'Why?\n\n<b>Rows</b> are lost', '<b>Rows</b> are lost']);
    expect(day.entries.filter(({ item }) => item.type === 'tool_result')).toHaveLength(14);
    expect(day.cursor!.offset).toBe(fs.statSync(path.join(dir, 'day.jsonl')).size);

    // Of a longer one the last 20 orders, and all of the last day, from an order on; and it says that there was more.
    const DAY = 24 * 60;
    const long = await read('long', ...many(30, (i) => (30 - i) * DAY, 'Day'));
    expect(long).toMatchObject({ truncated: true, orders: names(20, 'Day', 10) });
    expect(long.entries[0]!.item).toMatchObject({ type: 'user_text', text: 'Day 10' });
    const busy = await read('busy', ...order(4 * DAY, 'Before'), ...order(3 * DAY, 'Long ago'), ...many(30, (i) => 60 - i, 'Now'));
    expect(busy).toMatchObject({ truncated: true, orders: ['Long ago', ...names(30, 'Now')] });
  });

  it("never passes a parent Claude Code session's variables to a chat", () => {
    const keep = { ...process.env };
    process.env.CLAUDECODE = '1';
    process.env.CLAUDE_CODE_SESSION_ID = 'parent';
    process.env.CLAUDE_CODE_ACCOUNT_UUID = 'parent-account';
    try {
      const env = claudeEnv({ ...account('claude'), configDir: '/x/.claude-personal' }, '/home/u');
      expect(Object.keys(env).filter((k) => k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_'))).toEqual([]);
      expect(env.CLAUDE_CONFIG_DIR).toBe('/x/.claude-personal');
    } finally {
      process.env = keep;
    }
  });

  it('with a proxy set, what a chat tells the app goes to the app and never to the proxy', async () => {
    const atProxy: (string | undefined)[] = [];
    const proxy = http.createServer((req, res) => (atProxy.push(req.headers.authorization), res.writeHead(502).end()));
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
    const keep = { ...process.env };
    for (const name of Object.keys(process.env)) if (/_proxy$/i.test(name)) delete process.env[name];
    try {
      expect(Object.keys(claudeEnv(account('claude'), '/home/u')).filter((name) => /_proxy$/i.test(name))).toEqual([]); // no proxy: nothing to say
      process.env.http_proxy = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
      // For the calls that the CLI makes itself. The user's own list stays, under both names.
      for (const [own, both] of [[undefined, '127.0.0.1,localhost'], ['.corp.example', '.corp.example,127.0.0.1,localhost'], ['*', '*']] as const) {
        if (own === undefined) delete process.env.NO_PROXY;
        else process.env.NO_PROXY = own;
        expect(claudeEnv(account('claude'), '/home/u')).toMatchObject({ no_proxy: both, NO_PROXY: both });
      }
      delete process.env.NO_PROXY;
      const hooks = new HookServer();
      const calls: string[] = [];
      const { secret } = hooks.add((call) => (calls.push(call.event), call.reply()));
      const settings = JSON.parse(fs.readFileSync(writeSettings(tempDir(), await hooks.url(), secret, null, false), 'utf8'));
      for (const command of [settings.hooks.SessionStart[0].hooks[0].command, settings.statusLine.command]) {
        await new Promise((r) => execFile('/bin/sh', ['-c', command], { env: process.env }, r).stdin!.end('{"hook_event_name":"SessionStart"}'));
      }
      expect({ calls, atProxy }).toEqual({ calls: ['SessionStart', 'StatusLine'], atProxy: [] });
    } finally {
      process.env = keep;
      proxy.close();
    }
  });

  it('prepareFork stages a copy for another account or folder without overwriting, and removeStagedFork only deletes what it wrote', () => {
    const home = tempDir();
    const srcRoot = path.join(home, '.claude');
    const dstRoot = path.join(home, '.claude-personal');
    const cwdA = path.join(home, 'repo');
    const cwdB = path.join(home, 'worktree');
    const srcFolder = encodeClaudeFolder(cwdA);
    const srcDir = path.join(srcRoot, 'projects', srcFolder);
    fs.mkdirSync(srcDir, { recursive: true });
    const srcFile = path.join(srcDir, `${SID}.jsonl`);
    fs.writeFileSync(srcFile, '{"type":"user","message":{"role":"user","content":"hello"}}\n');

    // Cross-account, same folder: copies into the exact source folder name.
    const staged = prepareFork({ srcConfigRoot: srcRoot, dstConfigRoot: dstRoot, sessionId: SID, srcCwd: cwdA, dstCwd: cwdA });
    expect(staged).not.toBeNull();
    expect(staged!.stagedPath).toBe(path.join(dstRoot, 'projects', srcFolder, `${SID}.jsonl`));
    expect(fs.readFileSync(staged!.stagedPath!, 'utf8')).toBe(fs.readFileSync(srcFile, 'utf8'));

    // Never overwrites an existing file at the destination.
    fs.writeFileSync(staged!.stagedPath!, 'existing content');
    expect(prepareFork({ srcConfigRoot: srcRoot, dstConfigRoot: dstRoot, sessionId: SID, srcCwd: cwdA, dstCwd: cwdA })).toBeNull();
    expect(fs.readFileSync(staged!.stagedPath!, 'utf8')).toBe('existing content');

    // Clean up only the staged file; source is untouched.
    removeStagedFork(staged!.stagedPath, staged!.sourcePath);
    expect(fs.existsSync(staged!.stagedPath!)).toBe(false);
    expect(fs.existsSync(srcFile)).toBe(true);

    // Cross-folder (same account): copies into encoded dstCwd folder (job 4 reuse).
    const crossFolder = prepareFork({ srcConfigRoot: srcRoot, dstConfigRoot: srcRoot, sessionId: SID, srcCwd: cwdA, dstCwd: cwdB });
    expect(crossFolder!.stagedPath).toBe(path.join(srcRoot, 'projects', encodeClaudeFolder(cwdB), `${SID}.jsonl`));
    removeStagedFork(crossFolder!.stagedPath, crossFolder!.sourcePath);
    expect(fs.existsSync(srcFile)).toBe(true);

    // Source lies in cwdA, but caller only knows chat.cwd (cwdB) for both srcCwd and dstCwd (re-staging or moving
    // an imported task chat before its first turn): copy must still land in cwdB's folder, not cwdA's.
    const restaged = prepareFork({ srcConfigRoot: srcRoot, dstConfigRoot: dstRoot, sessionId: SID, srcCwd: cwdB, dstCwd: cwdB });
    expect(restaged).not.toBeNull();
    expect(restaged!.stagedPath).toBe(path.join(dstRoot, 'projects', encodeClaudeFolder(cwdB), `${SID}.jsonl`));
    removeStagedFork(restaged!.stagedPath, restaged!.sourcePath);
    const restagedSameAcc = prepareFork({ srcConfigRoot: srcRoot, dstConfigRoot: srcRoot, sessionId: SID, srcCwd: cwdB, dstCwd: cwdB });
    expect(restagedSameAcc).not.toBeNull();
    expect(restagedSameAcc!.stagedPath).toBe(path.join(srcRoot, 'projects', encodeClaudeFolder(cwdB), `${SID}.jsonl`));
    removeStagedFork(restagedSameAcc!.stagedPath, restagedSameAcc!.sourcePath);

    // Finder splits an accented letter in two (u and its dots). Where the CLI has joined them for its folder's name, the copy keeps that name.
    const split = path.join(home, 'Mu\u0308ller');
    const joined = encodeClaudeFolder(path.join(home, 'M\u00fcller'));
    fs.mkdirSync(path.join(srcRoot, 'projects', joined));
    fs.writeFileSync(path.join(srcRoot, 'projects', joined, 'accented.jsonl'), '{}\n');
    const accented = prepareFork({ srcConfigRoot: srcRoot, dstConfigRoot: dstRoot, sessionId: 'accented', srcCwd: split, dstCwd: split });
    expect(accented!.stagedPath).toBe(path.join(dstRoot, 'projects', joined, 'accented.jsonl'));

    // Same account, same folder: forks in place with stagedPath null; removeStagedFork never deletes the source.
    const inPlace = prepareFork({ srcConfigRoot: srcRoot, dstConfigRoot: srcRoot, sessionId: SID, srcCwd: cwdA, dstCwd: cwdA });
    expect(inPlace).toEqual({ sessionId: SID, sourcePath: srcFile, stagedPath: null });
    removeStagedFork(srcFile, srcFile);
    expect(fs.existsSync(srcFile)).toBe(true);

    // A long session (it is copied in another way): what one of the two gets afterwards is not in the other.
    fs.writeFileSync(srcFile, `${'x'.repeat(99)}\n`.repeat(90_000));
    fs.utimesSync(srcFile, 1, 1);
    const long = prepareFork({ srcConfigRoot: srcRoot, dstConfigRoot: srcRoot, sessionId: SID, srcCwd: cwdA, dstCwd: cwdB })!.stagedPath!;
    expect(fs.readFileSync(long).equals(fs.readFileSync(srcFile))).toBe(true);
    expect(fs.statSync(long).mtimeMs).toBeGreaterThan(Date.now() - 60_000);
    fs.appendFileSync(long, 'more\n');
    expect(fs.statSync(srcFile).size).toBe(9_000_000);

    // Missing source returns null.
    expect(prepareFork({ srcConfigRoot: srcRoot, dstConfigRoot: dstRoot, sessionId: 'missing-id', srcCwd: cwdA, dstCwd: cwdA })).toBeNull();

    // claudeArgs passes --fork-session only alongside --resume.
    const baseOpts: StartOptions = {
      account: account('claude'),
      cwd: cwdA,
      model: 'sonnet',
      effort: null,
      permissionMode: 'auto',
      readOnly: false,
      resumeSessionId: SID,
      forkSession: true,
      instructions: '',
      mcp: MCP,
      saveImage: () => null,
    };
    expect(claudeArgs(baseOpts, SID, '/tmp/mcp.json', null)).toEqual(expect.arrayContaining(['--resume', SID, '--fork-session']));
    expect(claudeArgs({ ...baseOpts, resumeSessionId: null }, SID, '/tmp/mcp.json', null)).not.toContain('--fork-session');
  });

  it("refuses by itself what the company's rules forbid: a push, also of a coder, and Auto chosen on its screen", () => {
    const dir = tempDir();
    const o: StartOptions = { account: account('claude'), cwd: dir, model: 'sonnet', effort: null, permissionMode: 'manual', readOnly: false, resumeSessionId: null, instructions: '', mcp: MCP, saveImage: () => null };
    const args = claudeArgs({ ...o, forbids: { push: true } }, SID, null, null);
    expect(args[args.indexOf('--disallowedTools') + 1]).toBe('Bash(git push:*),Bash(gh pr create:*)');
    const settings = JSON.parse(fs.readFileSync(writeSettings(dir, 'http://127.0.0.1:1', 'secret', null, false, true), 'utf8'));
    expect(settings).toMatchObject({ disableAutoMode: 'disable', permissions: { disableBypassPermissionsMode: 'disable' } });
  });

  it('costs a forked session from the source session total instead of double-charging it', async () => {
    const newSid = '77777777-1111-4222-8333-944455556666';
    const home = tempDir();
    const sessions = path.join(home, '.claude', 'projects', 'p');
    fs.mkdirSync(sessions, { recursive: true });
    fs.writeFileSync(path.join(sessions, `${SID}.jsonl`), '{"type":"user"}\n');
    const { start } = setup(
      {
        turns: [
          [
            { out: { type: 'system', subtype: 'init', session_id: newSid } },
            result({ session_id: newSid, total_cost_usd: 0.03988 }),
            { exit: 0 },
          ],
        ],
      },
      home,
    );
    const chat = await start({ resumeSessionId: SID, forkSession: true, sessionCostUsd: 0.02988 });
    const { waitFor } = recorder(chat);
    chat.prompt('go');
    const end = (await waitFor((e) => e.type === 'turn_end')) as { usage: { costUsd: number | null; sessionCostUsd?: number | null } };
    await waitFor((e) => e.type === 'exit');
    expect(end.usage.costUsd).toBeCloseTo(0.01, 5);
    expect(end.usage.sessionCostUsd).toBeCloseTo(0.03988, 5);
  });

  it('asks a model alone: without a tool, in an empty folder, with nothing of the user or a project around it', async () => {
    const question = { model: 'sonnet', effort: 'low', system: 'Answer with JSON only.', text: 'Is anything wrong?' } as const;
    const ask = async (alone: object, options = {}) => {
      const { adapter, records } = setup({ alone });
      const answer = await adapter.askAlone!(account('claude', '~/.claude-personal'), question, options);
      return { answer, records: records() };
    };
    const { answer, records } = await ask({ answer: '{"unheard": []}' });
    // The fake answers otherwise when one of the switches is missing.
    expect(answer).toEqual({ text: '{"unheard": []}', usage: { input: 8300, output: 500, cached: 0, costUsd: 0.04 } });
    expect(records.find((r) => r.kind === 'start').args).toEqual(expect.arrayContaining(['--model', 'sonnet', '--effort', 'low']));
    const got = records.find((r) => r.kind === 'alone');
    expect(got).toMatchObject({ stdin: 'Is anything wrong?', files: [] });
    expect(fs.existsSync(got.cwd)).toBe(false);

    // A CLI that does not know one of them is not asked without it.
    const old = await ask({ answer: 'yes', unknown: '--safe-mode' });
    expect(old.answer).toEqual({ why: 'cli' });
    expect(old.records.filter((r) => r.kind === 'start')).toHaveLength(1);
    expect((await ask({ fails: "You've hit your session limit · resets 7pm (Europe/Brussels)" })).answer).toMatchObject({ why: 'limit', resetsAt: expect.any(String), usage: { output: 500 } });
    // A refusal is an answer, also where the CLI gives it like one.
    for (const alone of [{ fails: "API Error: Sonnet 5.6's safeguards flagged this session. Try another model." }, { answer: "Sonnet 5.6's safeguards flagged this session." }]) expect((await ask(alone)).answer).toMatchObject({ why: 'refused', usage: { output: 500 } });
    expect((await ask({ answer: '{"silent": [{"what": "The safeguards flagged a row"}]}' })).answer).toMatchObject({ text: expect.any(String) });
    expect((await ask({ fails: 'API Error: 500' })).answer).toMatchObject({ why: 'failed' });
    const slow = await ask({ waits: true }, { timeoutMs: 1_500 });
    expect(slow.answer).toEqual({ why: 'failed' });
    expect(isPidAlive(slow.records.find((r) => r.kind === 'start').pid)).toBe(false);
  });

  it('reads account limits via /usage with no model call or session file, including per-model weekly lines and ignoring advice', async () => {
    const usageText = [
      'Current session: 4% used · 46m of 5h · resets Dec 20 at 7:20pm (Europe/Brussels)',
      'Current week (all models): 49% used · day 5 of 7 · resets Dec 22 at 9pm (Europe/Brussels)',
      'Current week (Fable): 3% used · resets Dec 22 at 9pm (Europe/Brussels)',
      'Tip: Your secret project repo could use shorter prompts.',
    ].join('\n');
    const { adapter, records } = setup({
      usageStdout: JSON.stringify({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0, num_turns: 0, result: usageText }),
    });
    expect(adapter.readLimits).toBeTypeOf('function');
    const got = await adapter.readLimits!(account('claude', '~/.claude-personal'));
    expect(got).toEqual({
      fiveHour: { usedPct: 4, resetsAt: expect.stringMatching(/^\d{4}-12-20T18:20:00\.000Z$/) },
      weekly: { usedPct: 49, resetsAt: expect.stringMatching(/^\d{4}-12-22T20:00:00\.000Z$/) },
      models: { fable: { usedPct: 3, resetsAt: expect.stringMatching(/^\d{4}-12-22T20:00:00\.000Z$/) } },
    });
    const start = records().find((r) => r.kind === 'start');
    expect(start.args).toEqual(['-p', '--output-format', 'json', '--tools', '', '--no-session-persistence', '--safe-mode', '--strict-mcp-config', '--no-chrome']);
    const usage = records().find((r) => r.kind === 'usage');
    expect(usage.stdin.trim()).toBe('/usage');

    // Edge cases: Dec -> Jan year rollover, no active 5h session -> 0%, signed out -> null, unknown command -> 'unsupported', unknown tz -> null reset.
    const dec29 = Date.parse('2026-12-29T12:00:00Z');
    expect(parseClaudeReset('Jan 3 at 9pm (Europe/Brussels)', dec29)).toBe('2027-01-03T20:00:00.000Z');
    expect(parseClaudeReset('Dec 20 at 7:20pm (Not/A_Zone)', dec29)).toBeNull();
    expect(parseClaudeReset('Dec 20 at 7:20pm', dec29)).toBeNull();

    // A time without its day is the next one, but for a moment ago; a 5-hour session cannot reset later than in 5 hours.
    const eight = Date.parse('2026-12-22T19:00:00Z'); // 20:00 in Brussels
    const resets = (text: string, now = eight) => parseClaudeLimit(null, `You've hit your ${text} (Europe/Brussels)`, now);
    expect(resets('Sonnet limit · resets 3pm')).toEqual({ model: 'sonnet', resetsAt: '2026-12-23T14:00:00.000Z' });
    expect(resets('Sonnet limit · resets 8pm', eight + 60_000).resetsAt).toBe('2026-12-22T19:00:00.000Z');
    expect(resets('Sonnet limit · resets 4am', Date.parse('2027-03-27T22:30:00Z')).resetsAt).toBe('2027-03-28T02:00:00.000Z'); // the night the clocks change
    expect(resets('session limit · resets 7pm').resetsAt).toBe('2026-12-22T18:00:00.000Z');
    expect(resets('session limit · resets 12:30am').resetsAt).toBe('2026-12-22T23:30:00.000Z');

    const noFiveHour = parseClaudeUsageJson(
      JSON.stringify({ result: 'Current week (all models): 100% used · resets Jan 3 at 9pm (Europe/Brussels)\nCurrent week (Fable): 3% used' }),
      dec29,
    );
    expect(noFiveHour).toEqual({
      fiveHour: { usedPct: 0, resetsAt: null },
      weekly: { usedPct: 100, resetsAt: '2027-01-03T20:00:00.000Z' },
      models: { fable: { usedPct: 3, resetsAt: null } },
    });
    expect(parseClaudeUsageJson(JSON.stringify({ result: 'Not signed in. Run /login.' }), dec29)).toBeNull();
    expect(parseClaudeUsageJson(JSON.stringify({ result: 'Unknown command: /usage' }), dec29)).toBe('unsupported');
  });

  it('reads the limits without the transcripts and without what the user added to the CLI, the plain way where that says nothing, and starts one CLI for each reading', async () => {
    const says = (result: string) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result });
    const usageStdout = says('Current session: 4% used\nCurrent week (all models): 49% used');
    const runs = async (scenario: Record<string, unknown>, ids = ['one', 'one', 'one']) => {
      const { adapter, records, home } = setup(scenario);
      const configDir = path.join(home, '.claude');
      fs.mkdirSync(path.join(configDir, 'projects', 'shop'), { recursive: true });
      const used = [];
      for (const id of ids) used.push(await adapter.readLimits!({ ...account('claude'), id, configDir }).then((r) => (r && r !== 'unsupported' ? r.weekly?.usedPct : r)));
      const all = records();
      const [safe, transcripts] = [all.filter((r) => r.kind === 'start').map((r) => r.args.includes('--safe-mode')), all.filter((r) => r.kind === 'usage').map((r) => r.transcripts)];
      expect(transcripts).toEqual(safe.map((s) => (s ? 0 : 1)));
      return { used, safe };
    };
    expect(await runs({ usageStdout })).toEqual({ used: [49, 49, 49], safe: [true, true, true] });
    // A CLI that cannot do it is asked the plain way at once, and from then on.
    expect(await runs({ usageStdout, usageUnknown: '--safe-mode' })).toEqual({ used: [49, 49, 49], safe: [true, false, false, false] });
    expect(await runs({ usageStdout, usageSafe: says('Unknown command: /usage') })).toEqual({ used: [49, 49, 49], safe: [true, false, false, false] });
    // One that says nothing: the plain way the next time. Only when that knew more twice it stays with it, for this account alone.
    const twice = ['one', 'one', 'one', 'one', 'one', 'other'];
    expect(await runs({ usageStdout, usageSafe: says('Something else.') }, twice)).toEqual({ used: [null, 49, null, 49, 49, null], safe: [true, false, true, false, false, true] });
    expect(await runs({ usageStdout: says('Not signed in. Run /login.') })).toEqual({ used: [null, null, null], safe: [true, false, true] });
  });

  it('distinguishes single-model limits from whole-account limits in plain mode and shows the limit sentence once', async () => {
    const resetsAtEpoch = 1798038008;
    const resetsAtIso = new Date(resetsAtEpoch * 1000).toISOString();
    const fableMsg = "You've hit your Fable limit · resets Dec 23 at 4pm (Europe/Brussels). Switch to another model to continue.";
    const opusMsg = "You've hit your Opus limit · resets Dec 23 at 4pm (Europe/Brussels)";
    const spendMsg = "You've hit your monthly spend limit";
    const costMsg = 'Total cost: $0.05';

    const { start } = setup({
      turns: [
        // 1) Measured 2.1.353 Fable model limit: seven_day_overage_included with 5h=31%, 7d=42% allowed, synthetic assistant + 429 result.
        [
          {
            out: {
              type: 'rate_limit_event',
              rate_limit_info: {
                status: 'rejected',
                resetsAt: resetsAtEpoch,
                rateLimitType: 'seven_day_overage_included',
                unifiedWindows: {
                  five_hour: { utilization: 0.31, resetsAt: 1797600000, status: 'allowed' },
                  seven_day: { utilization: 0.42, resetsAt: resetsAtEpoch, status: 'allowed' },
                },
              },
            },
          },
          { out: { type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: fableMsg }] } } },
          result({ is_error: true, api_error_status: 429, result: fableMsg, subtype: 'error_during_execution' }),
        ],
        // 2) Opus model limit via seven_day_opus.
        [
          {
            out: {
              type: 'rate_limit_event',
              rate_limit_info: { status: 'rejected', resetsAt: resetsAtEpoch, rateLimitType: 'seven_day_opus' },
            },
          },
          { out: { type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: opusMsg }] } } },
          result({ is_error: true, api_error_status: 429, result: opusMsg, subtype: 'error_during_execution' }),
        ],
        // 3) Unknown limit text ("monthly spend limit") must stay a full-account limit (no model).
        [
          {
            out: {
              type: 'rate_limit_event',
              rate_limit_info: { status: 'rejected', resetsAt: resetsAtEpoch, rateLimitType: 'monthly_spend' },
            },
          },
          { out: { type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: spendMsg }] } } },
          result({ is_error: true, api_error_status: 429, result: spendMsg, subtype: 'error_during_execution' }),
        ],
        // 4) A passing throttle of the server is an ordinary error: the CLI says so, and no rejected rate_limit_event comes before it.
        [
          { out: { type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: THROTTLE }] } } },
          result({ is_error: true, api_error_status: 429, result: THROTTLE, subtype: 'success' }),
        ],
        // 5) Non-error local slash command (/cost) using <synthetic> must still show its assistant_text.
        [
          { out: { type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: costMsg }] } } },
          result({ is_error: false, result: costMsg }),
          { exit: 0 },
        ],
      ],
    });

    const chat = await start();
    const { events, waitFor } = recorder(chat);

    // Turn 1: Fable limit
    chat.prompt('write file 3');
    await waitFor((e) => e.type === 'state' && e.state === 'idle');
    const t1Limits = events.find((e) => e.type === 'limits');
    expect(t1Limits).toMatchObject({ fiveHour: { usedPct: 31 }, weekly: { usedPct: 42 } });
    const t1AccLimit = events.find((e) => e.type === 'account_limit');
    expect(t1AccLimit).toEqual({ type: 'account_limit', resetsAt: resetsAtIso, model: 'fable' });
    // Limit sentence shown ONCE (as error, NOT duplicated as assistant_text).
    const t1Texts = events.filter((e) => e.type === 'item').map((e) => e.item);
    expect(t1Texts).toEqual([{ type: 'error', text: fableMsg }]);

    // Turn 2: Opus limit
    events.length = 0;
    chat.prompt('try opus');
    await waitFor((e) => e.type === 'state' && e.state === 'idle');
    expect(events.find((e) => e.type === 'account_limit')).toEqual({ type: 'account_limit', resetsAt: resetsAtIso, model: 'opus' });
    expect(events.filter((e) => e.type === 'item').map((e) => e.item)).toEqual([{ type: 'error', text: opusMsg }]);

    // Turn 3: Unknown kind -> whole account (no model)
    events.length = 0;
    chat.prompt('try spend');
    await waitFor((e) => e.type === 'state' && e.state === 'idle');
    expect(events.find((e) => e.type === 'account_limit')).toEqual({ type: 'account_limit', resetsAt: resetsAtIso });
    expect(events.filter((e) => e.type === 'item').map((e) => e.item)).toEqual([{ type: 'error', text: spendMsg }]);

    // Turn 4: a throttle is no limit
    events.length = 0;
    chat.prompt('try again');
    await waitFor((e) => e.type === 'state' && e.state === 'idle');
    expect(events.find((e) => e.type === 'account_limit')).toBeUndefined();
    expect(events.find((e) => e.type === 'turn_end')).toMatchObject({ error: THROTTLE });

    // Turn 5: Non-error synthetic (/cost) still emits assistant_text
    events.length = 0;
    chat.prompt('/cost');
    await waitFor((e) => e.type === 'state' && e.state === 'idle');
    expect(events.filter((e) => e.type === 'item').map((e) => e.item)).toEqual([{ type: 'assistant_text', text: costMsg }]);
  });

  it('identifies single-model limits and their reset times from StopFailure hooks on a screen', async () => {
    const dir = tempDir();
    const configRoot = path.join(dir, '.claude');
    const transcript = path.join(configRoot, 'projects', 'p', `${SID}.jsonl`);
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    fs.writeFileSync(transcript, '');
    const exitCbs: ((e: { exitCode: number; signal?: number }) => void)[] = [];
    const fakePty = {
      pid: 999999,
      cols: 80,
      rows: 24,
      process: 'claude',
      handleFlowControl: false,
      onData: () => ({ dispose() {} }),
      onExit: (cb: (e: { exitCode: number; signal?: number }) => void) => {
        exitCbs.push(cb);
        return { dispose() {} };
      },
      write: () => {},
      resize: () => {},
      pause: () => {},
      resume: () => {},
      kill: () => {},
      clear: () => {},
    };
    const chat = new ScreenChat({
      pty: fakePty as never,
      sessionId: SID,
      resumed: false,
      configRoot,
      dir,
      permissionMode: 'manual',
      costSoFar: 0,
      stopGraceMs: 100,
      saveImage: () => null,
      commands: async () => [],
      onExit: () => {},
    });
    started.push(chat);
    const { events, waitFor } = recorder(chat);
    const hook = (event: string, body: Record<string, unknown>) =>
      chat.onHook({ event, body: { session_id: SID, transcript_path: transcript, permission_mode: 'default', ...body }, reply: () => {}, onDropped: () => {} });

    // StatusLine reports 5h=31%, 7d=42% (not full), then StopFailure reports Fable limit (2.1.353 text).
    hook('StatusLine', {
      model: { id: 'fable', display_name: 'Fable' },
      cost: { total_cost_usd: 0.01 },
      rate_limits: {
        five_hour: { used_percentage: 31, resets_at: 1797600000 },
        seven_day: { used_percentage: 42, resets_at: 1798038008 },
      },
    });
    const fableMsg = "You've hit your Fable limit · resets Dec 23 at 4pm (Europe/Brussels). Switch to another model to continue.";
    chat.prompt('go');
    hook('UserPromptSubmit', { prompt: 'go' });
    hook('StopFailure', { error: 'rate_limit', last_assistant_message: fableMsg });
    await waitFor((e) => e.type === 'turn_end');
    const lim1 = events.find((e) => e.type === 'account_limit');
    expect(lim1).toEqual({
      type: 'account_limit',
      resetsAt: expect.stringMatching(/^\d{4}-12-23T15:00:00\.000Z$/),
      model: 'fable',
    });
    expect(events.filter((e) => e.type === 'item').map((e) => e.item)).toEqual([{ type: 'error', text: fableMsg }]);

    // 2.1.330 phrasing ("/model to switch models.") also extracts model + reset.
    events.length = 0;
    const oldFableMsg = "You've hit your Fable limit · resets Dec 23 at 4pm (Europe/Brussels). /model to switch models.";
    chat.prompt('go 2');
    hook('UserPromptSubmit', { prompt: 'go 2' });
    hook('StopFailure', { error: 'rate_limit', last_assistant_message: oldFableMsg });
    await waitFor((e) => e.type === 'turn_end');
    expect(events.find((e) => e.type === 'account_limit')).toEqual({
      type: 'account_limit',
      resetsAt: expect.stringMatching(/^\d{4}-12-23T15:00:00\.000Z$/),
      model: 'fable',
    });

    // Unknown limit text ("org's monthly usage limit") stays whole-account (no model).
    events.length = 0;
    chat.prompt('go 3');
    hook('UserPromptSubmit', { prompt: 'go 3' });
    hook('StopFailure', { error: 'rate_limit', last_assistant_message: "You've hit your org's monthly usage limit" });
    await waitFor((e) => e.type === 'turn_end');
    expect(events.find((e) => e.type === 'account_limit')).toEqual({
      type: 'account_limit',
      resetsAt: null,
    });

    // A passing throttle of the server is an ordinary error.
    events.length = 0;
    chat.prompt('go 4');
    hook('UserPromptSubmit', { prompt: 'go 4' });
    hook('StopFailure', { error: 'rate_limit', last_assistant_message: THROTTLE });
    await waitFor((e) => e.type === 'turn_end');
    expect(events.find((e) => e.type === 'account_limit')).toBeUndefined();
    expect(events.find((e) => e.type === 'turn_end')).toMatchObject({ error: THROTTLE });
    for (const cb of exitCbs) cb({ exitCode: 0 });
  });

  it('on a screen, a late-written fork or /branch file skips copied history (and its tokens/metadata) and keeps only new items', async () => {
    const dir = tempDir();
    const configRoot = path.join(dir, '.claude');
    const projectDir = path.join(configRoot, 'projects', 'p');
    fs.mkdirSync(projectDir, { recursive: true });
    const srcSid = 'src-0000-0000-0000-000000000001';
    const forkSid = 'frk-0000-0000-0000-000000000002';
    const branchSid = 'brn-0000-0000-0000-000000000003';
    const srcFile = path.join(projectDir, `${srcSid}.jsonl`);
    const forkFile = path.join(projectDir, `${forkSid}.jsonl`);
    const branchFile = path.join(projectDir, `${branchSid}.jsonl`);

    const oldAt = new Date(Date.now() - 2_000).toISOString();
    const oldLines = [
      { type: 'user', uuid: 'u-old-1', timestamp: oldAt, sessionId: srcSid, message: { role: 'user', content: 'write 3 files' } },
      {
        type: 'assistant',
        uuid: 'a-old-1',
        timestamp: oldAt,
        sessionId: srcSid,
        message: {
          id: 'msg_old_1',
          model: 'claude-sonnet-5-5',
          content: [
            { type: 'text', text: 'Writing file 1.' },
            { type: 'tool_use', id: 'toolu_fake10', name: 'Write', input: { file_path: 'f1.txt', content: '1' } },
          ],
          usage: { input_tokens: 900, output_tokens: 40 },
        },
      },
      {
        type: 'user',
        uuid: 'tr-old-1',
        timestamp: oldAt,
        sessionId: srcSid,
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_fake10', content: 'ok' }] },
      },
      {
        type: 'assistant',
        uuid: 'a-old-2',
        timestamp: oldAt,
        sessionId: srcSid,
        message: {
          id: 'msg_old_2',
          model: 'claude-sonnet-5-5',
          content: [
            { type: 'text', text: 'Writing file 2.' },
            { type: 'tool_use', id: 'toolu_fake11', name: 'Write', input: { file_path: 'f2.txt', content: '2' } },
          ],
          usage: { input_tokens: 900, output_tokens: 40 },
        },
      },
      {
        type: 'user',
        uuid: 'tr-old-2',
        timestamp: oldAt,
        sessionId: srcSid,
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_fake11', content: 'ok' }] },
      },
      { type: 'system', subtype: 'turn_duration', uuid: 'td-old-1', timestamp: oldAt, sessionId: srcSid },
      // Written while the new CLI started: only its uuid says that it is a copy.
      { type: 'assistant', uuid: 'a-old-3', timestamp: new Date(Date.now() + 60_000).toISOString(), sessionId: srcSid, message: { id: 'msg_old_3', content: [{ type: 'text', text: 'one more' }] } },
    ];
    // Longer than what is read of it at once.
    const long = { type: 'user', uuid: 'long-old', timestamp: oldAt, sessionId: srcSid, message: { role: 'user', content: 'x'.repeat(1_500_000) } };
    fs.writeFileSync(srcFile, [long, ...oldLines].map((l) => JSON.stringify(l)).join('\n') + '\n');

    const exitCbs: ((e: { exitCode: number; signal?: number }) => void)[] = [];
    const fakePty = {
      pid: 999998,
      cols: 80,
      rows: 24,
      process: 'claude',
      handleFlowControl: false,
      onData: () => ({ dispose() {} }),
      onExit: (cb: (e: { exitCode: number; signal?: number }) => void) => {
        exitCbs.push(cb);
        return { dispose() {} };
      },
      write: () => {},
      resize: () => {},
      pause: () => {},
      resume: () => {},
      kill: () => {},
      clear: () => {},
    };

    const chat = new ScreenChat({
      pty: fakePty as never,
      sessionId: srcSid,
      resumed: true,
      forkSession: true,
      configRoot,
      dir,
      permissionMode: 'auto',
      costSoFar: 0.02,
      stopGraceMs: 100,
      saveImage: () => null,
      commands: async () => [],
      onExit: () => {},
    });
    started.push(chat);
    const { events, waitFor } = recorder(chat);
    const hook = (event: string, sid: string, file: string, body: Record<string, unknown> = {}) =>
      chat.onHook({
        event,
        body: { session_id: sid, transcript_path: file, permission_mode: 'bypassPermissions', ...body },
        reply: () => {},
        onDropped: () => {},
      });

    try {
      // 1) SessionStart arrives BEFORE forkFile exists on disk (as measured in Claude Code 2.1.353).
      expect(fs.existsSync(forkFile)).toBe(false);
      hook('SessionStart', forkSid, forkFile, { source: 'startup' });
      hook('StatusLine', forkSid, forkFile, { cost: { total_cost_usd: 0.02 } });
      await waitFor((e) => e.type === 'session' && e.sessionId === forkSid);

      // 2) Turn starts; forkFile is created LATE with no-timestamp metadata + copied old lines (original uuid/timestamp) + new turn lines.
      chat.prompt('continue');
      await new Promise((r) => setTimeout(r, 10));
      hook('UserPromptSubmit', forkSid, forkFile, { prompt: 'continue' });
    const newAt = new Date().toISOString();
    const forkLines = [
      { type: 'derived-from', sessionId: forkSid, sourceSessionId: srcSid },
      { type: 'session-owner', sessionId: forkSid },
      { type: 'permission-mode', sessionId: forkSid, permissionMode: 'default' }, // old copied mode without timestamp: must NOT flip auto -> manual
      ...oldLines.map((l) => ({ ...l, sessionId: forkSid })),
      { type: 'user', uuid: 'u-new-1', timestamp: newAt, sessionId: forkSid, message: { role: 'user', content: 'continue' } },
      {
        type: 'assistant',
        uuid: 'a-new-1',
        timestamp: newAt,
        sessionId: forkSid,
        message: {
          id: 'msg_new_1',
          model: 'claude-sonnet-5-5',
          content: [
            { type: 'text', text: 'Writing file 3.' },
            { type: 'tool_use', id: 'toolu_new1', name: 'Write', input: { file_path: 'f3.txt', content: '3' } },
          ],
          usage: { input_tokens: 900, output_tokens: 30 },
        },
      },
      {
        type: 'user',
        uuid: 'tr-new-1',
        timestamp: newAt,
        sessionId: forkSid,
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_new1', content: 'ok' }] },
      },
      {
        type: 'assistant',
        uuid: 'a-new-2',
        timestamp: newAt,
        sessionId: forkSid,
        message: {
          id: 'msg_new_2',
          model: 'claude-sonnet-5-5',
          content: [{ type: 'text', text: 'done' }],
          usage: { input_tokens: 900, output_tokens: 10 },
        },
      },
      { type: 'system', subtype: 'turn_duration', uuid: 'td-new-1', timestamp: newAt, sessionId: forkSid },
    ];
    fs.writeFileSync(forkFile, forkLines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    hook('Stop', forkSid, forkFile, { last_assistant_message: 'done' });
    hook('StatusLine', forkSid, forkFile, { cost: { total_cost_usd: 0.03 } });

    const end1 = (await waitFor((e) => e.type === 'turn_end')) as { usage: { inputTokens: number | null; outputTokens: number | null } };
    const items1 = events.filter((e) => e.type === 'item').map((e) => e.item);
    expect(items1.map((i) => (i.type === 'assistant_text' ? i.text : i.type === 'tool_call' ? i.callId : i.type === 'tool_result' ? `res:${i.callId}` : i.type))).toEqual([
      'Writing file 3.',
      'toolu_new1',
      'res:toolu_new1',
      'done',
    ]);
    // Only the new turn's two requests (900 + 900 = 1800), NOT the copied old turn's tokens (which would be 3600).
    expect(end1.usage.inputTokens).toBe(1800);
    expect(end1.usage.outputTokens).toBe(40);
    // Copied permission-mode: 'default' must NOT have emitted a settings change to manual.
    expect(events.some((e) => e.type === 'settings' && e.permissionMode === 'manual')).toBe(false);

      // 3) /branch on the screen switches to a new file not yet on disk; emits branched: true and keeps only the new reply.
      events.length = 0;
      hook('SessionStart', branchSid, branchFile, { source: 'branch' });
      expect(events.find((e) => e.type === 'session')).toEqual({ type: 'session', sessionId: branchSid, branched: true });
      chat.prompt('say ok');
      await new Promise((r) => setTimeout(r, 10));
      hook('UserPromptSubmit', branchSid, branchFile, { prompt: 'say ok' });
      const branchAt = new Date(Date.now() + 5).toISOString();
      const branchLines = [
        { type: 'derived-from', sessionId: branchSid, sourceSessionId: forkSid },
        ...forkLines.map((l) => ({ ...l, sessionId: branchSid })),
        { type: 'user', uuid: 'u-br-1', timestamp: branchAt, sessionId: branchSid, message: { role: 'user', content: 'say ok' } },
        {
          type: 'assistant',
          uuid: 'a-br-1',
          timestamp: branchAt,
          sessionId: branchSid,
          message: { id: 'msg_br_1', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 500, output_tokens: 5 } },
        },
        { type: 'system', subtype: 'turn_duration', uuid: 'td-br-1', timestamp: branchAt, sessionId: branchSid },
      ];
      fs.writeFileSync(branchFile, branchLines.map((l) => JSON.stringify(l)).join('\n') + '\n');
      hook('Stop', branchSid, branchFile, { last_assistant_message: 'ok' });
      hook('StatusLine', branchSid, branchFile, { cost: { total_cost_usd: 0.035 } });
      const end2 = (await waitFor((e) => e.type === 'turn_end')) as { usage: { inputTokens: number | null } };
      expect(events.filter((e) => e.type === 'item').map((e) => e.item)).toEqual([{ type: 'assistant_text', text: 'ok' }]);
      expect(end2.usage.inputTokens).toBe(500);

      // 4) Fast answer before the branched file even exists on disk: Stop fires first, file appears afterwards -> new answer kept once, old lines still skipped.
      events.length = 0;
      const fastSid = 'fst-0000-0000-0000-000000000004';
      const fastFile = path.join(projectDir, `${fastSid}.jsonl`);
      hook('SessionStart', fastSid, fastFile, { source: 'branch' });
      chat.prompt('say ok again');
      await new Promise((r) => setTimeout(r, 10));
      hook('UserPromptSubmit', fastSid, fastFile, { prompt: 'say ok again' });
      // Stop arrives BEFORE fastFile exists on disk.
      hook('Stop', fastSid, fastFile, { last_assistant_message: 'ok' });
      hook('StatusLine', fastSid, fastFile, { cost: { total_cost_usd: 0.04 } });
      await waitFor((e) => e.type === 'turn_end');
      expect(events.filter((e) => e.type === 'item').map((e) => e.item)).toEqual([{ type: 'assistant_text', text: 'ok' }]);
      // Now fastFile finally appears late with copied branchLines (including the earlier "ok") + the new "ok".
      const fastAt = new Date(Date.now() + 10).toISOString();
      const fastLines = [
        { type: 'derived-from', sessionId: fastSid, sourceSessionId: branchSid },
        ...branchLines.map((l) => ({ ...l, sessionId: fastSid })),
        { type: 'user', uuid: 'u-f-1', timestamp: fastAt, sessionId: fastSid, message: { role: 'user', content: 'say ok again' } },
        {
          type: 'assistant',
          uuid: 'a-f-1',
          timestamp: fastAt,
          sessionId: fastSid,
          message: { id: 'msg_f_1', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 400, output_tokens: 4 } },
        },
        { type: 'system', subtype: 'turn_duration', uuid: 'td-f-1', timestamp: fastAt, sessionId: fastSid },
      ];
      fs.writeFileSync(fastFile, fastLines.map((l) => JSON.stringify(l)).join('\n') + '\n');
      // Trigger a transcript read via a subsequent hook: neither old items nor a duplicate "ok" may be emitted.
      hook('StatusLine', fastSid, fastFile, { cost: { total_cost_usd: 0.04 } });
      hook('SessionStart', fastSid, fastFile, { source: 'compact' });
      expect(events.filter((e) => e.type === 'item').map((e) => e.item)).toEqual([{ type: 'assistant_text', text: 'ok' }]);

      // 5) Switching via /resume to an unrelated session on disk emits branched: undefined, while a file holding copied uuids emits branched: true even when source is 'resume'.
      events.length = 0;
      const otherSid = 'oth-0000-0000-0000-000000000005';
      const otherFile = path.join(projectDir, `${otherSid}.jsonl`);
      fs.writeFileSync(otherFile, JSON.stringify({ type: 'user', uuid: 'u-unrelated', timestamp: oldAt, sessionId: otherSid, message: { role: 'user', content: 'other' } }) + '\n');
      hook('SessionStart', otherSid, otherFile, { source: 'resume' });
      expect(events.find((e) => e.type === 'session')).toEqual({ type: 'session', sessionId: otherSid });

      events.length = 0;
      const copiedSid = 'cpy-0000-0000-0000-000000000006';
      const copiedFile = path.join(projectDir, `${copiedSid}.jsonl`);
      fs.writeFileSync(copiedFile, JSON.stringify({ type: 'user', uuid: 'u-unrelated', timestamp: oldAt, sessionId: copiedSid, message: { role: 'user', content: 'other' } }) + '\n');
      hook('SessionStart', copiedSid, copiedFile, { source: 'resume' });
      expect(events.find((e) => e.type === 'session')).toEqual({ type: 'session', sessionId: copiedSid, branched: true });
    } finally {
      for (const cb of exitCbs) cb({ exitCode: 0 });
    }
  });

  it('new Claude folder skips sessions unless explicitly ticked', () => {
    const home = tempDir();
    const primary = path.join(home, '.claude');
    for (const dir of ['sessions', 'skills', 'agents', 'hooks', 'plugins']) {
      fs.mkdirSync(path.join(primary, dir), { recursive: true });
    }
    fs.writeFileSync(path.join(primary, 'settings.json'), '{"theme":"dark"}\n');
    fs.writeFileSync(path.join(primary, 'CLAUDE.md'), '# Main\n');

    expect((CLAUDE_SHARED_ITEMS as readonly string[]).includes('sessions')).toBe(false);

    // Default sharing on: links settings + tools, NEVER links sessions
    const defaultDir = path.join(home, '.claude-personal');
    createClaudeAccountFolder(defaultDir, home, true);
    expect(fs.lstatSync(path.join(defaultDir, 'settings.json')).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(path.join(defaultDir, 'skills')).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(defaultDir, 'sessions'))).toBe(false);

    // Explicitly ticking sessions links sessions too
    const withSessionsDir = path.join(home, '.claude-linked');
    createClaudeAccountFolder(withSessionsDir, home, { settings: true, tools: false, sessions: true });
    expect(fs.lstatSync(path.join(withSessionsDir, 'settings.json')).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(withSessionsDir, 'skills'))).toBe(false);
    expect(fs.lstatSync(path.join(withSessionsDir, 'sessions')).isSymbolicLink()).toBe(true);
  });

  it('ScreenChat preserves accept_edits, blocks unasked escalation, and allows user Shift+Tab cycling (#8)', () => {
    const dir = tempDir();
    const transcript = path.join(dir, 't.jsonl');
    const exitCbs: ((e: { exitCode: number }) => void)[] = [];
    const fakePty = {
      pid: 999998,
      write: () => {},
      resize: () => {},
      onData: () => ({ dispose: () => {} }),
      onExit: (cb: (e: { exitCode: number }) => void) => {
        exitCbs.push(cb);
        return { dispose: () => {} };
      },
    };
    const chat = new ScreenChat({
      pty: fakePty as never,
      sessionId: SID,
      resumed: false,
      configRoot: dir,
      dir,
      permissionMode: 'accept_edits',
      costSoFar: 0,
      stopGraceMs: 200,
      saveImage: () => null,
      commands: async () => [],
      onExit: () => {},
    });
    const events: any[] = [];
    chat.on((e) => events.push(e));
    const hook = (permission_mode: string) =>
      chat.onHook({ event: 'UserPromptSubmit', body: { session_id: SID, transcript_path: transcript, permission_mode, prompt: 'hi' }, reply: () => {}, onDropped: () => {} });
    try {
      // Starting in accept_edits and receiving acceptEdits must NOT flip to manual.
      hook('acceptEdits');
      expect(events.some((e) => e.type === 'settings')).toBe(false);

      // Unasked escalation to auto (no user keypress) must be ignored.
      hook('auto');
      expect(events.some((e) => e.type === 'settings')).toBe(false);

      // User presses Shift+Tab -> switching to auto is accepted.
      const before = Date.now();
      while (Date.now() === before); // a key counts only when it comes after the CLI's last word
      chat.screen.type('\x1b[Z');
      hook('auto');
      expect(events.find((e) => e.type === 'settings')).toEqual({ type: 'settings', permissionMode: 'auto' });

      // Downgrade to plan (manual) and back to acceptEdits via user key works cleanly.
      events.length = 0;
      hook('plan');
      expect(events.find((e) => e.type === 'settings')).toEqual({ type: 'settings', permissionMode: 'manual' });
      events.length = 0;
      hook('acceptEdits');
      expect(events.find((e) => e.type === 'settings')).toEqual({ type: 'settings', permissionMode: 'accept_edits' });
    } finally {
      for (const cb of exitCbs) cb({ exitCode: 0 });
    }
  });
});

it('knows from a command line whether a CLI runs one prompt and ends', () => {
  for (const line of ['claude -p', 'claude --model opus -p "fix it"', '/bin/claude --print', 'agy -r abc -p go', 'agy --prompt=go', 'claude --dangerously-skip-permissions -p go']) expect(runsPrint(line), line).toBe(true);
  for (const line of ['claude', 'claude --resume abc', 'claude what does -p do', 'agy -i what does -p do', 'claude --permission-mode plan', 'claude --resume abc what does -p do']) expect(runsPrint(line), line).toBe(false);
});

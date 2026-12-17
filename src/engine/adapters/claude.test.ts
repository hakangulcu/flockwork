import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createClaudeAdapter } from './claude.js';
import { FAKE_CLAUDE, account, recorder, scenario, tempDir } from './__fixtures__/harness.js';
import { TOOL_TIMEOUT_MS, type ChatProcess, type StartOptions } from './types.js';

const SID = '6f1c2a0e-1111-4222-8333-944455556666';
const MCP = { name: 'orch', url: 'http://127.0.0.1:4000/mcp/chat-1', headers: { Authorization: 'Bearer t' } };
const started: ChatProcess[] = [];

afterEach(async () => {
  await Promise.all(started.splice(0).map((c) => c.stop()));
});

function setup(body: Record<string, unknown>, home = tempDir()) {
  const sc = scenario(home, body);
  const adapter = createClaudeAdapter({ command: process.execPath, commandArgs: [FAKE_CLAUDE, sc.file], home });
  const start = async (options: Partial<StartOptions> = {}) => {
    const chat = await adapter.start({
      account: account('claude'),
      cwd: home,
      model: 'haiku',
      effort: 'low',
      permissionMode: 'manual',
      resumeSessionId: SID,
      instructions: 'You are a chat in Orchestrator.',
      mcp: MCP,
      ...options,
    });
    started.push(chat);
    return chat;
  };
  return { adapter, start, records: sc.records, home };
}

const assistant = (content: unknown[], parent: string | null = null, usage?: object) => ({
  out: { type: 'assistant', parent_tool_use_id: parent, session_id: SID, message: { model: 'claude-haiku-5-5', content, usage } },
});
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
  it('maps a turn of stream-json to transcript items and events', async () => {
    const { start } = setup({
      turns: [
        [
          { out: { type: 'system', subtype: 'init', session_id: SID } },
          assistant([{ type: 'thinking', thinking: 'pondering' }, { type: 'text', text: 'Hello' }], null, {
            input_tokens: 10,
            cache_creation_input_tokens: 100,
            cache_read_input_tokens: 1000,
            output_tokens: 5,
          }),
          assistant([{ type: 'tool_use', id: 'toolu_A', name: 'Agent', input: { description: 'Look around' } }]),
          { out: { type: 'system', subtype: 'task_started', task_id: 't1', tool_use_id: 'toolu_A', description: 'Look around', task_type: 'local_agent' } },
          assistant([{ type: 'text', text: 'subagent words' }, { type: 'tool_use', id: 'toolu_B', name: 'Read', input: { file_path: 'a' } }], 'toolu_A'),
          toolResult('toolu_B', 'file text', 'toolu_A'),
          { out: { type: 'system', subtype: 'task_progress', task_id: 't1', tool_use_id: 'toolu_A', description: 'Look around' } },
          { out: { type: 'system', subtype: 'task_notification', task_id: 't1', tool_use_id: 'toolu_A', description: 'Look around', status: 'completed' } },
          toolResult('toolu_A', 'found it'),
          { out: { type: 'system', subtype: 'task_started', task_id: 'b1', tool_use_id: 'toolu_C', description: 'sleep', task_type: 'local_bash' } },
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
    const { events, waitFor } = recorder(chat);
    chat.prompt('Hi');
    await waitFor((e) => e.type === 'state' && e.state === 'idle');

    expect(events).toEqual([
      { type: 'session', sessionId: SID },
      { type: 'state', state: 'working' },
      { type: 'item', item: { type: 'thinking', text: 'pondering' } },
      { type: 'item', item: { type: 'assistant_text', text: 'Hello' } },
      { type: 'item', item: { type: 'tool_call', callId: 'toolu_A', name: 'Agent', input: { description: 'Look around' }, subagentOf: null } },
      { type: 'item', item: { type: 'subagent', callId: 'toolu_A', status: 'started', description: 'Look around' } },
      { type: 'item', item: { type: 'tool_call', callId: 'toolu_B', name: 'Read', input: { file_path: 'a' }, subagentOf: 'toolu_A' } },
      { type: 'item', item: { type: 'tool_result', callId: 'toolu_B', ok: true, text: 'file text' } },
      { type: 'item', item: { type: 'subagent', callId: 'toolu_A', status: 'progress', description: 'Look around' } },
      { type: 'item', item: { type: 'subagent', callId: 'toolu_A', status: 'done', description: 'Look around' } },
      { type: 'item', item: { type: 'tool_result', callId: 'toolu_A', ok: true, text: 'found it' } },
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
          contextTokens: 1115,
          contextWindow: 1_000_000,
        },
      },
      { type: 'state', state: 'idle' },
    ]);
  });

  it('starts a new chat or resumes one with the account config folder and the app MCP server', async () => {
    const { start, records, home } = setup({});
    const before = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = '/somewhere/else';
    try {
      const fresh = await start({ resumeSessionId: null, account: account('claude', '~/.claude-personal') });
      const { waitFor } = recorder(fresh);
      const session = await waitFor((e) => e.type === 'session');
      await start({ resumeSessionId: SID, account: account('claude', null), permissionMode: 'auto' });
      await waitFor(() => records().filter((r) => r.kind === 'start').length === 2);

      const [first, second] = records().filter((r) => r.kind === 'start');
      const flag = (args: string[], name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

      expect(flag(first.args, '--session-id')).toBe((session as { sessionId: string }).sessionId);
      expect(first.args).not.toContain('--resume');
      expect(flag(second.args, '--resume')).toBe(SID);
      expect(second.args).not.toContain('--session-id');
      expect(flag(first.args, '--permission-mode')).toBe('manual');
      expect(flag(second.args, '--permission-mode')).toBe('auto');
      for (const { args } of [first, second]) {
        expect(args).not.toContain('--strict-mcp-config');
        expect(JSON.parse(flag(args, '--mcp-config')!)).toEqual({ mcpServers: { orch: { type: 'http', url: MCP.url, headers: MCP.headers } } });
        expect(flag(args, '--allowedTools')).toBe('mcp__orch__*');
        expect(flag(args, '--permission-prompt-tool')).toBe('stdio');
        expect(flag(args, '--append-system-prompt')).toBe('You are a chat in Orchestrator.');
      }
      expect(first.env.CLAUDE_CONFIG_DIR).toBe(path.join(home, '.claude-personal'));
      expect(second.env.CLAUDE_CONFIG_DIR).toBeNull();
      expect(Number(first.env.MCP_TOOL_TIMEOUT)).toBeGreaterThanOrEqual(TOOL_TIMEOUT_MS);
    } finally {
      if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = before;
    }
  });

  it('asks the user in manual mode and passes the answers back to the CLI', async () => {
    const { start, records } = setup({
      turns: [
        [
          { ask: { request_id: 'req-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'touch x' } } } },
          { ask: { request_id: 'req-2', request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: 'y' } } } },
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
      { type: 'item', item: { type: 'permission_request', requestId: 'req-1', tool: 'Bash', input: { command: 'touch x' } } },
    ]);
    chat.answerPermission('req-1', true);
    await waitFor((e) => e.type === 'item' && e.item.type === 'permission_request' && e.item.requestId === 'req-2');
    chat.answerPermission('req-2', false);
    await waitFor((e) => e.type === 'turn_end');

    const answers = records().filter((r) => r.kind === 'answer');
    expect(answers[0]).toEqual({ kind: 'answer', request_id: 'req-1', response: { behavior: 'allow', updatedInput: { command: 'touch x' } } });
    expect(answers[1].response.behavior).toBe('deny');
  });

  it('reports an account limit after the turn the account refused', async () => {
    const { start } = setup({
      turns: [
        [
          { out: { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1797555000 } } },
          result({ is_error: true, result: 'You have hit your limit', subtype: 'error_during_execution' }),
        ],
      ],
    });
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    chat.prompt('Hi');
    await waitFor((e) => e.type === 'account_limit');
    expect(events.map((e) => e.type).slice(-4)).toEqual(['item', 'turn_end', 'state', 'account_limit']);
    expect(events.at(-1)).toEqual({ type: 'account_limit', resetsAt: new Date(1797555000_000).toISOString() });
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
      { subtype: 'set_model', model: 'sonnet' },
      { subtype: 'apply_flag_settings', settings: { effortLevel: 'high' } },
      { subtype: 'set_permission_mode', mode: 'auto' },
    ]);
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

  it('probes the account without a model call', async () => {
    const signedIn = setup({
      init: {
        account: { email: 'someone@example.com', subscriptionType: 'Claude Max' },
        models: [{ value: 'haiku', displayName: 'Haiku', supportsEffort: true, supportedEffortLevels: ['low', 'high', 'turbo'] }],
      },
    });
    expect(await signedIn.adapter.probe(account('claude'))).toEqual({
      signedIn: true,
      plan: 'Claude Max',
      models: [{ id: 'haiku', label: 'Haiku', efforts: ['low', 'high'], contextWindow: null }],
      cliVersion: '2.1.352',
      testedVersion: true,
    });
    const start = signedIn.records().find((r) => r.kind === 'start' && r.args.includes('-p'));
    expect(start.args).toContain('--no-session-persistence');

    const signedOut = setup({ init: { account: { tokenSource: 'none' }, models: [] }, version: '2.0.1' });
    expect(await signedOut.adapter.probe(account('claude'))).toMatchObject({ signedIn: false, plan: null, testedVersion: false });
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
    fs.writeFileSync(path.join(sessions, '1.json'), JSON.stringify({ pid: process.pid, sessionId: 'named' }));
    fs.writeFileSync(path.join(sessions, '2.json'), JSON.stringify({ pid: 2 ** 22 + 12345, sessionId: 'untitled' }));
    fs.writeFileSync(path.join(sessions, '3.json'), JSON.stringify({ pid: ownPid, sessionId: 'big' }));
    // Another account's folder is not mixed in.
    const personal = path.join(home, '.claude-personal', 'projects', '-tmp-b');
    fs.mkdirSync(personal, { recursive: true });
    write(personal, 'personal', [user('personal chat')]);

    const adapter = createClaudeAdapter({ home });
    const chats = await adapter.listExisting(account('claude'));
    const byId = Object.fromEntries(chats.map((c) => [c.sessionId, c]));
    expect(Object.keys(byId).sort()).toEqual(['big', 'named', 'untitled']);
    expect(byId.named).toMatchObject({ accountId: 'claude-account', cwd: '/tmp/a', title: 'My title', model: 'claude-sonnet-5-5', openElsewhere: true });
    expect(byId.untitled!.title).toBe(long.slice(0, 79) + '…');
    expect(byId.untitled).toMatchObject({ model: 'claude-haiku-5-5', openElsewhere: false });
    expect(byId.big).toMatchObject({ title: 'Big title', model: 'claude-opus-5-5', openElsewhere: false });
    expect(byId.big!.lastUsedAt).toMatch(/^\d{4}-\d\d-\d\dT/);

    const personalChats = await adapter.listExisting(account('claude', '~/.claude-personal'));
    expect(personalChats.map((c) => [c.sessionId, c.title])).toEqual([['personal', 'personal chat']]);
    await own.stop();
  });
});

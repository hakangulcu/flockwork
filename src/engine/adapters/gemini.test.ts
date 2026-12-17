import { afterEach, describe, expect, it } from 'vitest';
import { createGeminiAdapter } from './gemini.js';
import { FAKE_AGY, account, recorder, scenario, tempDir } from './__fixtures__/harness.js';
import type { ChatProcess, StartOptions } from './types.js';

const MCP = { name: 'orch', url: 'http://127.0.0.1:4000/mcp/chat-2', headers: { Authorization: 'Bearer t' } };
const select = (id: string, currentValue: string, values: string[]) => ({
  id,
  name: id,
  type: 'select',
  currentValue,
  options: values.map((value) => ({ value, name: value })),
});
const CONFIG = [
  select('model', 'gemini-4-neon', ['gemini-4-neon', 'gemini-4-carbon']),
  select('thought_level', 'high', ['low', 'medium', 'high', 'xhigh']),
  select('mode', 'default', ['default', 'accept-edits', 'auto', 'plan']),
];
const MCP_CALL = { ServerName: 'orch', ToolName: 'list_chats', Arguments: {} };
const started: ChatProcess[] = [];

afterEach(async () => {
  await Promise.all(started.splice(0).map((c) => c.stop()));
});

function setup(body: Record<string, unknown>) {
  const dir = tempDir();
  const sc = scenario(dir, { sessionId: 'gem-1', configOptions: CONFIG, ...body });
  const adapter = createGeminiAdapter({ command: process.execPath, commandArgs: [FAKE_AGY, sc.file] });
  const start = async (options: Partial<StartOptions> = {}) => {
    const chat = await adapter.start({
      account: account('gemini'),
      cwd: dir,
      model: 'gemini-4-carbon',
      effort: 'max',
      permissionMode: 'manual',
      resumeSessionId: null,
      instructions: 'You are a chat in Orchestrator.',
      mcp: MCP,
      ...options,
    });
    started.push(chat);
    return chat;
  };
  const requests = (method: string) => sc.records().filter((r) => r.kind === 'request' && r.method === method).map((r) => r.params);
  return { adapter, start, records: sc.records, requests, dir };
}

describe('gemini adapter', () => {
  it('opens a new session with the app MCP server and maps a turn, asking the user in manual mode', async () => {
    const { start, requests, records } = setup({
      turns: [
        [
          { update: { sessionUpdate: 'agent_thought_chunk', messageId: 't1', content: { type: 'text', text: 'Think' } } },
          { update: { sessionUpdate: 'agent_thought_chunk', messageId: 't1', content: { type: 'text', text: 'ing' } } },
          { update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'Hel' } } },
          { update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'lo' } } },
          { update: { sessionUpdate: 'tool_call', toolCallId: 'c1', name: 'call_mcp_tool', title: 'MCP Tool list_chats', status: 'pending', rawInput: MCP_CALL } },
          { permission: { toolCallId: 'c1', title: 'MCP Tool list_chats', name: 'call_mcp_tool', rawInput: MCP_CALL } },
          {
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'c1',
              status: 'completed',
              content: [{ type: 'content', content: { type: 'text', text: 'Alpha, Beta' } }],
            },
          },
          { update: { sessionUpdate: 'usage_update', used: 500, size: 1000 } },
          { update: { sessionUpdate: 'agent_message_chunk', messageId: 'm2', content: { type: 'text', text: 'Done' } } },
          { respond: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 3, cachedReadTokens: 7 } } },
        ],
      ],
    });
    const chat = await start();
    const { events, waitFor } = recorder(chat);

    expect(requests('session/new')).toEqual([
      { cwd: expect.any(String), mcpServers: [{ type: 'http', name: 'orch', url: MCP.url, headers: [{ name: 'Authorization', value: 'Bearer t' }] }] },
    ]);
    // Effort max is not offered: the nearest level below it. The mode is already "default".
    expect(requests('session/set_config_option').map((p) => [p.configId, p.value])).toEqual([
      ['model', 'gemini-4-carbon'],
      ['thought_level', 'xhigh'],
    ]);

    chat.prompt('List the chats');
    await waitFor((e) => e.type === 'item' && e.item.type === 'permission_request');
    chat.answerPermission('perm-1', true);
    await waitFor((e) => e.type === 'state' && e.state === 'idle');

    expect(requests('session/prompt')[0].prompt[0].text).toBe('You are a chat in Orchestrator.\n\n---\n\nList the chats');
    expect(records().filter((r) => r.kind === 'answer')).toEqual([{ kind: 'answer', answer: { outcome: { outcome: 'selected', optionId: 'allow' } } }]);
    expect(events).toEqual([
      { type: 'session', sessionId: 'gem-1' },
      { type: 'state', state: 'working' },
      { type: 'item', item: { type: 'thinking', text: 'Thinking' } },
      { type: 'item', item: { type: 'assistant_text', text: 'Hello' } },
      { type: 'item', item: { type: 'tool_call', callId: 'c1', name: 'mcp__orch__list_chats', input: MCP_CALL, subagentOf: null } },
      { type: 'state', state: 'needs_permission' },
      { type: 'item', item: { type: 'permission_request', requestId: 'perm-1', tool: 'mcp__orch__list_chats', input: MCP_CALL } },
      { type: 'state', state: 'working' },
      { type: 'item', item: { type: 'tool_result', callId: 'c1', ok: true, text: 'Alpha, Beta' } },
      { type: 'item', item: { type: 'assistant_text', text: 'Done' } },
      {
        type: 'turn_end',
        resultText: 'Done',
        usage: { inputTokens: 10, outputTokens: 3, cacheReadTokens: 7, costUsd: null, contextTokens: 500, contextWindow: 1000 },
      },
      { type: 'state', state: 'idle' },
    ]);
  });

  it('continues a session with session/load, without the replay, and allows by itself in auto mode', async () => {
    const { start, requests, records } = setup({
      replay: [{ sessionUpdate: 'agent_message_chunk', messageId: 'old', content: { type: 'text', text: 'old answer' } }],
      turns: [[{ permission: { toolCallId: 'c2', title: 'Run', name: 'run_command', rawInput: { CommandLine: 'ls' } } }]],
    });
    const chat = await start({ resumeSessionId: 'gem-old', permissionMode: 'auto', effort: 'low' });
    const { events, waitFor } = recorder(chat);
    chat.prompt('Go on');
    await waitFor((e) => e.type === 'turn_end');

    expect(requests('session/load')).toEqual([{ sessionId: 'gem-old', cwd: expect.any(String), mcpServers: expect.any(Array) }]);
    expect(requests('session/new')).toEqual([]);
    expect(requests('session/set_config_option').map((p) => [p.configId, p.value])).toContainEqual(['mode', 'auto']);
    expect(requests('session/prompt')[0].prompt[0].text).toBe('Go on');
    expect(records().filter((r) => r.kind === 'answer')).toEqual([{ kind: 'answer', answer: { outcome: { outcome: 'selected', optionId: 'allow' } } }]);
    expect(events.some((e) => e.type === 'item' && (e.item.type === 'assistant_text' || e.item.type === 'permission_request'))).toBe(false);
    expect(events[0]).toEqual({ type: 'session', sessionId: 'gem-old' });
  });

  it('sends a message written during a turn as the next prompt', async () => {
    const { start, requests } = setup({
      turns: [[{ permission: { toolCallId: 'c3', title: 'Run', name: 'run_command', rawInput: {} } }], []],
    });
    const chat = await start({ instructions: '' });
    const { events, waitFor } = recorder(chat);
    chat.prompt('First');
    await waitFor((e) => e.type === 'state' && e.state === 'needs_permission');
    chat.sendNow('Second');
    expect(requests('session/prompt')).toHaveLength(1);
    chat.answerPermission('perm-1', false);
    await waitFor(() => events.filter((e) => e.type === 'turn_end').length === 2);
    expect(requests('session/prompt').map((p) => p.prompt[0].text)).toEqual(['First', 'Second']);
  });

  it('probes and lists without creating a session, in an empty folder', async () => {
    const { adapter, records } = setup({
      sessions: [
        { sessionId: 'a', cwd: '/tmp/x', title: 'Older', updatedAt: '2026-12-01T10:00:00Z' },
        { sessionId: 'b', cwd: '/tmp/y', title: null, updatedAt: '2026-12-02T10:00:00Z' },
      ],
    });
    expect(await adapter.probe(account('gemini'))).toEqual({
      signedIn: true,
      plan: null,
      models: [
        { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'high'], contextWindow: null },
        { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)', efforts: [], contextWindow: null },
      ],
      cliVersion: '1.6.0',
      testedVersion: true,
    });
    expect(await adapter.listExisting(account('gemini'))).toEqual([
      { accountId: 'gemini-account', sessionId: 'b', cwd: '/tmp/y', title: 'Untitled chat', model: null, lastUsedAt: '2026-12-02T10:00:00.000Z', openElsewhere: false },
      { accountId: 'gemini-account', sessionId: 'a', cwd: '/tmp/x', title: 'Older', model: null, lastUsedAt: '2026-12-01T10:00:00.000Z', openElsewhere: false },
    ]);
    const runs = records().filter((r) => r.kind === 'start');
    expect(runs.map((r) => r.args[0])).toEqual(['--version', 'models', 'acp']);
    for (const run of runs) expect(run.cwd).not.toBe(process.cwd());
    expect(records().some((r) => r.kind === 'request' && r.method === 'session/new')).toBe(false);
  });
});

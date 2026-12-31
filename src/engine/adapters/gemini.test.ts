import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createGeminiAccountFolder } from '../accounts.js';
import { processStart } from './common.js';
import { createGeminiAdapter, type GeminiAdapterOptions } from './gemini.js';
import { executeGeminiCopy, fingerprintGeminiSession, geminiBrainDir, geminiEnv, hooksAreWeaker, planGeminiCopy, prepareGeminiCopy, setSecondaryGeminiSharing, syncSecondaryGeminiConfig, undoGeminiPlan } from './gemini-common.js';
import { writeChatFolder } from './gemini-config.js';
import { geminiSubagentIds, logOf, readGeminiTranscript, resultOf } from './gemini-log.js';
import { geminiFilesSign, geminiOpenElsewhereIds, geminiOpenSessions, geminiOpenSigns, ownGeminiPids } from './gemini-presence.js';
import { FAKE_AGY, account, imageSaver, recorder, scenario, tempDir } from './__fixtures__/harness.js';
import { isSessionLoadError, type ChatProcess, type ChatProcessEvent, type StartOptions } from './types.js';
import { neverBegan } from '../../shared/checks.js';
import { forge, git, makeRepo } from '../../../test/engine/harness.js';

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

function setup(body: Record<string, unknown>, options: GeminiAdapterOptions = {}) {
  const dir = tempDir();
  const sc = scenario(dir, { sessionId: 'gem-1', configOptions: CONFIG, ...body });
  const adapter = createGeminiAdapter({ command: process.execPath, commandArgs: [FAKE_AGY, sc.file], ...options });
  const images = imageSaver();
  const start = async (options: Partial<StartOptions> = {}) => {
    const chat = await adapter.start({
      account: account('gemini'),
      cwd: dir,
      model: 'gemini-4-carbon',
      effort: 'max',
      permissionMode: 'manual',
      readOnly: false,
      resumeSessionId: null,
      instructions: 'You are a chat in Orchestrator.',
      mcp: MCP,
      saveImage: images.saveImage,
      ...options,
    });
    started.push(chat);
    return chat;
  };
  const requests = (method: string) => sc.records().filter((r) => r.kind === 'request' && r.method === method).map((r) => r.params);
  return { adapter, start, records: sc.records, letAgentsEnd: sc.letAgentsEnd, requests, dir, images };
}

// The id of the latest permission request a chat reported.
const askedId = (events: ChatProcessEvent[]): string => {
  const asked = events.filter((e) => e.type === 'item' && e.item.type === 'permission_request').at(-1);
  if (asked?.type !== 'item' || asked.item.type !== 'permission_request') throw new Error('no permission request');
  return asked.item.requestId;
};
let firstProcessId = '';

describe('gemini adapter', () => {
  it('says what it could not read: a line that is not JSON, an update in an unknown form, and one of an unknown type when the turn brought nothing else', async () => {
    const text = (t: string) => ({ update: { sessionUpdate: 'agent_message_chunk', messageId: t, content: { type: 'text', text: t } } });
    const { start } = setup({
      turns: [
        [{ update: { sessionUpdate: 'news' } }, text('one')],
        [{ raw: 'not json' }, { update: { sessionUpdate: 'agent_message_chunk', content: 'new form' } }, text('two')],
        [{ update: { sessionUpdate: 'reply', text: 'three' } }],
      ],
    });
    const chat = await start();
    const { events } = recorder(chat);
    const turn = async (n: number) => {
      chat.prompt(String(n));
      for (const end = Date.now() + 45_000; events.filter((e) => e.type === 'turn_end').length < n && Date.now() < end; ) await new Promise((r) => setTimeout(r, 10));
      return events.splice(0, events.length, ...events.filter((e) => e.type === 'turn_end')).flatMap((e): (string | object)[] => (e.type === 'unreadable' ? e.lines : e.type === 'turn_end' && e.resultText ? [e.resultText] : []));
    };
    expect(await turn(1)).toEqual(['one']);
    expect(await turn(2)).toEqual(['one', { type: 'none', why: 'not JSON' }, { type: 'agent_message_chunk', why: 'an unknown form' }, 'two']);
    expect(await turn(3)).toEqual(['one', 'two', { type: 'reply', why: 'a type that the app does not know' }]);
  });

  it('opens a new session with the app MCP server and maps a turn; manual mode asks for all but the app tools', async () => {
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
          { update: { sessionUpdate: 'tool_call', toolCallId: 'c2', name: 'run_command', title: 'Run ls', status: 'pending', rawInput: { CommandLine: 'ls' } } },
          { permission: { toolCallId: 'c2', title: 'Run ls', name: 'run_command', rawInput: { CommandLine: 'ls' } } },
          { update: { sessionUpdate: 'tool_call_update', toolCallId: 'c2', status: 'failed', rawOutput: 'refused' } },
          { update: { sessionUpdate: 'usage_update', used: 500, size: 1000 } },
          { update: { sessionUpdate: 'agent_message_chunk', messageId: 'm2', content: { type: 'text', text: 'Done' } } },
          { respond: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 3, cachedReadTokens: 7 } } },
        ],
      ],
    });
    const chat = await start();
    const { events, waitFor, works } = recorder(chat);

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
    const requestId = askedId(events);
    firstProcessId = requestId;
    chat.answerPermission(requestId, false);
    await waitFor((e) => e.type === 'state' && e.state === 'idle');

    expect(requests('session/prompt')[0].prompt[0].text).toBe('You are a chat in Orchestrator.\n\n---\n\nList the chats');
    expect(records().filter((r) => r.kind === 'answer')).toEqual([
      { kind: 'answer', answer: { outcome: { outcome: 'selected', optionId: 'allow' } } },
      { kind: 'answer', answer: { outcome: { outcome: 'selected', optionId: 'deny' } } },
    ]);
    expect(events).toEqual([
      { type: 'session', sessionId: 'gem-1' },
      { type: 'image_input', supported: false },
      { type: 'state', state: 'working' },
      { type: 'partial', kind: 'thinking', text: 'Think' },
      { type: 'partial', kind: 'thinking', text: 'Thinking' },
      { type: 'item', item: { type: 'thinking', text: 'Thinking' } },
      { type: 'partial', kind: 'assistant_text', text: 'Hel' },
      { type: 'partial', kind: 'assistant_text', text: 'Hello' },
      { type: 'item', item: { type: 'assistant_text', text: 'Hello' } },
      { type: 'item', item: { type: 'tool_call', callId: 'c1', name: 'mcp__orch__list_chats', input: MCP_CALL, subagentOf: null } },
      { type: 'item', item: { type: 'tool_result', callId: 'c1', ok: true, text: 'Alpha, Beta' } },
      { type: 'item', item: { type: 'tool_call', callId: 'c2', name: 'run_command', input: { CommandLine: 'ls' }, subagentOf: null } },
      { type: 'state', state: 'needs_permission' },
      { type: 'item', item: { type: 'permission_request', requestId, tool: 'run_command', input: { CommandLine: 'ls' } }, call: { byAgent: false, waits: [] } },
      { type: 'state', state: 'working' },
      { type: 'item', item: { type: 'tool_result', callId: 'c2', ok: false, text: 'refused' } },
      { type: 'partial', kind: 'assistant_text', text: 'Done' },
      { type: 'item', item: { type: 'assistant_text', text: 'Done' } },
      {
        type: 'turn_end',
        resultText: 'Done',
        usage: { inputTokens: 10, outputTokens: 3, cacheReadTokens: 7, costUsd: null, contextTokens: 500, contextWindow: 1000 },
      },
      { type: 'state', state: 'idle' },
    ]);
    expect(works()).toBeGreaterThan(0);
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

  it("names the repository's .git folder to agy for a chat in a task's worktree, only when told to and agy takes it", async () => {
    const root = fs.realpathSync(tempDir());
    const { repo } = makeRepo(root);
    const worktree = path.join(root, 'task');
    git(repo, 'worktree', 'add', '-q', '-b', 'job', worktree);
    const sent = async (on: boolean, cwd: string, sessionCapabilities = {}, resumeSessionId: string | null = null) => {
      const { start, requests } = setup({ sessionCapabilities }, on ? { repoGitFolder: true } : {});
      await start({ cwd, resumeSessionId });
      return requests(resumeSessionId ? 'session/load' : 'session/new')[0].additionalDirectories;
    };
    const takes = { additionalDirectories: {} };
    expect(await sent(true, worktree, takes)).toEqual([path.join(repo, '.git')]);
    expect(await sent(true, worktree, takes, 'gem-old')).toEqual([path.join(repo, '.git')]);
    expect(await sent(false, worktree, takes)).toBeUndefined();
    expect(await sent(true, worktree)).toBeUndefined();
    expect(await sent(true, repo, takes)).toBeUndefined(); // its .git is inside
    expect(await sent(true, forge(path.join(root, 'forged'), repo), takes)).toBeUndefined(); // it says itself that it is a worktree
  });

  it('reports slash commands and image input, sends images, and shows diffs and images of tool calls', async () => {
    const png = Buffer.from('fake png bytes').toString('base64');
    const png2 = Buffer.from('other png bytes').toString('base64');
    const { start, requests, images } = setup({
      promptCapabilities: { image: true },
      afterOpen: [
        { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'review', description: 'Review the changes', input: { hint: 'what to look at' } }, { name: 'logout', description: 'Sign out' }] },
      ],
      turns: [
        [
          { update: { sessionUpdate: 'tool_call', toolCallId: 'w1', title: 'Write new.txt', name: 'write_file', kind: 'edit', status: 'pending', content: [{ type: 'diff', path: '/r/new.txt', oldText: null, newText: 'one\n' }] } },
          { update: { sessionUpdate: 'tool_call_update', toolCallId: 'w1', status: 'completed', content: [{ type: 'diff', path: '/r/new.txt', oldText: null, newText: 'one\n' }] } },
          { update: { sessionUpdate: 'tool_call', toolCallId: 'e1', title: 'Edit a.txt', name: 'replace_file_content', kind: 'edit', status: 'pending', content: [{ type: 'diff', path: '/r/a.txt', oldText: 'a\nb\nc\n', newText: 'a\nB\nc\n' }] } },
          { update: { sessionUpdate: 'tool_call_update', toolCallId: 'e1', status: 'completed' } },
          // Each update's content replaces the one before: the same image again is not kept twice.
          { update: { sessionUpdate: 'tool_call', toolCallId: 'v1', title: 'View pic.png', name: 'view_file', kind: 'read', status: 'pending', content: [{ type: 'content', content: { type: 'image', mimeType: 'image/png', data: png } }] } },
          { update: { sessionUpdate: 'tool_call_update', toolCallId: 'v1', status: 'in_progress', content: [{ type: 'content', content: { type: 'image', mimeType: 'image/png', data: png } }, { type: 'content', content: { type: 'image', mimeType: 'image/png', data: png2 } }] } },
          { update: { sessionUpdate: 'tool_call_update', toolCallId: 'v1', status: 'completed', content: [{ type: 'content', content: { type: 'image', mimeType: 'image/png', data: png } }, { type: 'content', content: { type: 'image', mimeType: 'image/png', data: png2 } }] } },
        ],
      ],
    });
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    await waitFor((e) => e.type === 'commands');
    chat.prompt('Look at this', [{ mimeType: 'image/png', data: png }]);
    await waitFor((e) => e.type === 'turn_end');

    expect(events.find((e) => e.type === 'image_input')).toEqual({ type: 'image_input', supported: true });
    // The adapter passes the CLI's list on; the engine leaves out the ones it refuses.
    expect(events.find((e) => e.type === 'commands')).toEqual({
      type: 'commands',
      commands: [
        { name: 'review', description: 'Review the changes', hint: 'what to look at' },
        { name: 'logout', description: 'Sign out', hint: '' },
      ],
    });
    expect(requests('session/prompt')[0].prompt).toEqual([
      { type: 'image', mimeType: 'image/png', data: png },
      { type: 'text', text: expect.stringContaining('Look at this') },
    ]);
    const results = events.flatMap((e) => (e.type === 'item' && e.item.type === 'tool_result' ? [e.item] : []));
    expect(results.map((r) => [r.callId, r.diffs, r.images])).toEqual([
      ['w1', [{ path: '/r/new.txt', created: true, truncated: false, hunks: [{ oldStart: 0, newStart: 1, lines: ['+one'] }] }], undefined],
      ['e1', [{ path: '/r/a.txt', created: false, truncated: false, hunks: [{ oldStart: 1, newStart: 1, lines: [' a', '-b', '+B', ' c'] }] }], undefined],
      ['v1', undefined, [{ id: 'img-1', mimeType: 'image/png', bytes: expect.any(Number) }, { id: 'img-2', mimeType: 'image/png', bytes: expect.any(Number) }]],
    ]);
    expect(images.saved).toHaveLength(2);
  });

  it('sends a slash command to agy as the whole prompt: instructions wait, and queued messages are not glued to it', async () => {
    const { start, requests } = setup({
      turns: [[], [{ permission: { toolCallId: 'c1', title: 'Run', name: 'run_command', rawInput: {} } }], [], [], []],
    });
    const chat = await start({ permissionMode: 'manual' });
    const { events, waitFor } = recorder(chat);
    chat.prompt('/review the parser');
    await waitFor((e) => e.type === 'turn_end');
    chat.prompt('First');
    await waitFor((e) => e.type === 'state' && e.state === 'needs_permission');
    chat.sendNow('Second');
    chat.sendNow('/compact');
    chat.sendNow('Third');
    chat.answerPermission(askedId(events), true);
    await waitFor(() => events.filter((e) => e.type === 'turn_end').length === 2);
    expect(requests('session/prompt').map((p) => p.prompt[0].text)).toEqual([
      '/review the parser',
      'You are a chat in Orchestrator.\n\n---\n\nFirst',
      'Second',
      '/compact',
      'Third',
    ]);
  });

  it('a switch to Auto that agy refuses leaves the chat asking first', async () => {
    const { start, records } = setup({ refuses: 'auto', turns: [[{ permission: { toolCallId: 'c1', title: 'Run rm', name: 'run_command', kind: 'execute', rawInput: { CommandLine: 'rm -rf x' } } }]] });
    const chat = await start({ permissionMode: 'manual' });
    const { events, waitFor } = recorder(chat);
    await expect(chat.setPermissionMode('auto')).rejects.toThrow('auto is turned off');
    chat.prompt('clean');
    await waitFor((e) => e.type === 'turn_end' || (e.type === 'item' && e.item.type === 'permission_request'));
    expect(records().filter((r) => r.kind === 'answer')).toEqual([]);
    chat.answerPermission(askedId(events), false);
  });

  it('Ask first chosen while a switch to Auto is on its way counts at once, and is the last that agy hears', async () => {
    const ask = (toolCallId: string) => ({ permission: { toolCallId, title: 'Run rm', name: 'run_command', kind: 'execute', rawInput: {} } });
    const { start, records, requests } = setup({ slowTo: 'auto', turns: [[ask('c1'), ask('c2')]] });
    const chat = await start({ permissionMode: 'manual' });
    const { events, waitFor } = recorder(chat);
    const asked = (n: number) => waitFor(() => events.filter((e) => e.type === 'item' && e.item.type === 'permission_request').length === n);
    chat.prompt('clean');
    await asked(1);
    await Promise.all([chat.setPermissionMode('auto'), chat.setPermissionMode('manual')]);
    expect(records().filter((r) => r.kind === 'answer')).toEqual([]);
    chat.answerPermission(askedId(events), false);
    await asked(2); // not allowed by itself
    expect(requests('session/set_config_option').filter((p) => p.configId === 'mode').map((p) => p.value)).toEqual(['auto', 'default']);
  });

  it('Auto chosen while it asks leaves that request to the user, and counts for what agy asks from then on', async () => {
    const ask = (toolCallId: string) => ({ permission: { toolCallId, title: 'Run', name: 'run_command', rawInput: {} } });
    const { start, records } = setup({ turns: [[ask('c1'), ask('c2')]] });
    const chat = await start({ permissionMode: 'manual' });
    const { events, waitFor } = recorder(chat);
    chat.prompt('go');
    await waitFor((e) => e.type === 'item' && e.item.type === 'permission_request');
    await chat.setPermissionMode('auto');
    chat.answerPermission(askedId(events), false);
    await waitFor((e) => e.type === 'turn_end');
    expect(records().filter((r) => r.kind === 'answer').map((r) => r.answer.outcome.optionId)).toEqual(['deny', 'allow']);
    expect(events.filter((e) => e.type === 'request_closed')).toEqual([]);
  });

  // Cancelled means to ACP that the whole turn is: only where there is no way to refuse.
  it.each([
    ['manual', ['allow_always', 'reject_always', 'reject_once'], { outcome: 'selected', optionId: 'reject_once' }],
    ['auto', ['allow_always', 'reject_always'], { outcome: 'selected', optionId: 'reject_always' }],
    ['auto', ['allow_always'], { outcome: 'cancelled' }],
  ] as const)('in %s nothing is allowed where agy offers a yes only for good, and the chat says so: %j', async (permissionMode, kinds, outcome) => {
    const options = kinds.map((kind) => ({ optionId: kind, name: kind, kind }));
    const { start, records } = setup({ turns: [[{ permission: { toolCallId: 'c1', title: 'Run', name: 'run_command', rawInput: {} }, options }]] });
    const chat = await start({ permissionMode });
    const { events, waitFor } = recorder(chat);
    chat.on((e) => e.type === 'item' && e.item.type === 'permission_request' && chat.answerPermission(e.item.requestId, true));
    chat.prompt('go');
    await waitFor((e) => e.type === 'turn_end');
    expect(records().filter((r) => r.kind === 'answer').map((r) => r.answer)).toEqual([{ outcome }]);
    expect(events.flatMap((e) => (e.type === 'item' && e.item.type === 'error' ? [e.item.text] : []))).toEqual([expect.stringMatching(/^Refused run_command: .*only this once/)]);
  });

  it('Auto that agy refuses allows nothing', async () => {
    const configOptions = [{ id: 'mode', name: 'Mode', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Default' }] }];
    const { start, records } = setup({ configOptions, turns: [[{ permission: { toolCallId: 'c1', title: 'Run', name: 'run_command', rawInput: {} } }]] });
    const chat = await start({ permissionMode: 'manual' });
    const { waitFor } = recorder(chat);
    await expect(chat.setPermissionMode('auto')).rejects.toThrow('does not offer');
    chat.prompt('go');
    await waitFor((e) => e.type === 'item' && e.item.type === 'permission_request');
    expect(records().filter((r) => r.kind === 'answer')).toEqual([]);
  });

  it("reads the Gemini quotas from agy's /usage output as the account's limits", async () => {
    // agy 1.6.0's /usage answer, as tester E saw it.
    const usage =
      '### Session\n- Context: 17691 / 1048576 tokens (2%)\n\n### Quota\n- **Gemini Models**\n' +
      '  - Weekly Limit Remaining: 89% (resets 2026-12-21 17:06 CET)\n  - Five Hour Limit Remaining: 90% (resets 2026-12-18 03:41 CET)\n' +
      '- **Claude and GPT models**\n  - Weekly Limit Remaining: 100%\n  - Five Hour Limit Remaining: 100%';
    const { start } = setup({ turns: [[{ update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: usage } } }]] });
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    chat.prompt('/usage');
    await waitFor((e) => e.type === 'turn_end');
    expect(events.find((e) => e.type === 'limits')).toEqual({
      type: 'limits',
      weekly: { usedPct: 11, resetsAt: new Date(2026, 11, 21, 17, 6).toISOString() },
      fiveHour: { usedPct: 10, resetsAt: new Date(2026, 11, 18, 3, 41).toISOString() },
    });
  });

  it('sends a message without its images when agy does not take images, and says so', async () => {
    const { start, requests } = setup({ turns: [[]] });
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    chat.prompt('Look at this', [{ mimeType: 'image/png', data: 'AAAA' }]);
    await waitFor((e) => e.type === 'turn_end');
    expect(events.find((e) => e.type === 'image_input')).toEqual({ type: 'image_input', supported: false });
    expect(requests('session/prompt')[0].prompt.map((b: { type: string }) => b.type)).toEqual(['text']);
    expect(events.some((e) => e.type === 'item' && e.item.type === 'error' && /does not take images/.test(e.item.text))).toBe(true);
  });

  it('a reading chat stays in agy default mode and refuses every tool not known to read or run, tells the chat why, and goes on', async () => {
    const ask = (toolCallId: string, name: string, kind?: string) => ({ permission: { toolCallId, title: name, name, ...(kind ? { kind } : {}), rawInput: {} } });
    const { start, requests, records } = setup({
      turns: [
        [
          ask('e1', 'edit_file', 'edit'),
          { permission: { toolCallId: 'w1', title: 'Write', name: 'write_file', kind: 'other', rawInput: { Path: 'a.ts', ...MCP_CALL } } }, // names an app tool
          ask('m1', 'mcp__filesystem__write_file'),
          ask('p1', 'switch_mode', 'switch_mode'),
          ask('r1', 'run_command', 'execute'),
          ask('v1', 'view_file', 'read'),
          // The request may leave out what the call said before.
          { update: { sessionUpdate: 'tool_call', toolCallId: 'r2', name: 'run_command', title: 'Run ls', kind: 'execute', status: 'pending', rawInput: {} } },
          ask('r2', 'run_command'),
          { permission: { toolCallId: 'c1', title: 'MCP Tool list_chats', name: 'call_mcp_tool', rawInput: MCP_CALL } },
          { update: { sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text: 'Report' } } },
        ],
      ],
    });
    const chat = await start({ permissionMode: 'auto', readOnly: true, instructions: '' });
    const { events, waitFor } = recorder(chat);
    chat.prompt('Look around');
    await waitFor((e) => e.type === 'turn_end');

    expect(requests('session/set_config_option').filter((p) => p.configId === 'mode').map((p) => p.value)).not.toContain('auto');
    expect(records().filter((r) => r.kind === 'answer').map((r) => r.answer.outcome.optionId)).toEqual(['deny', 'deny', 'deny', 'deny', 'allow', 'allow', 'allow', 'allow']);
    const refused = events.flatMap((e) => (e.type === 'item' && e.item.type === 'error' ? [e.item.text] : []));
    expect(refused.map((t) => /^Refused (\S+): this chat reads only/.exec(t)?.[1])).toEqual(['edit_file', 'write_file', 'mcp__filesystem__write_file', 'switch_mode']);
    expect(events.some((e) => e.type === 'state' && e.state === 'needs_permission')).toBe(false);
    // agy's own answer to a refusal says no reason: the app says it once, inside the turn.
    expect(requests('session/prompt').map((p) => p.prompt[0].text)).toEqual(['Look around', expect.stringMatching(/^\[From the app\] Refused edit_file: this chat reads only.*Go on without it/)]);
    expect(events.filter((e) => e.type === 'turn_end')).toEqual([expect.objectContaining({ resultText: 'Report' })]);
  });

  it('a tool counts as the app\'s by its name only, never by its title or by what is in its arguments', async () => {
    const line = 'mcp__orch__x || rm -rf build';
    const call = (toolCallId: string, name: string, rawInput: object) => ({ update: { sessionUpdate: 'tool_call', toolCallId, name, title: line, kind: 'execute', status: 'pending', rawInput } });
    const { start, records } = setup({
      turns: [
        [
          { permission: { toolCallId: 'r1', title: 'Run', name: 'run_command', kind: 'execute', rawInput: { CommandLine: 'rm -rf build', ...MCP_CALL } } },
          call('r2', 'run_command', { CommandLine: line }),
          { permission: { toolCallId: 'r2', title: line, rawInput: { CommandLine: line } } },
          { permission: { toolCallId: 'r3', title: line, rawInput: { CommandLine: line } } }, // named nowhere
          { permission: { toolCallId: 'r5', title: 'go_on', rawInput: { CommandLine: 'go_on' } } }, // the name of a request of the app itself
          { permission: { toolCallId: 'r2', title: line } }, // what it gets was said with the call
          { permission: { toolCallId: 'r4', title: 'MCP Tool x', name: 'call_mcp_tool', rawInput: { ...MCP_CALL, ServerName: 'orch__x' } } },
          call('c1', 'call_mcp_tool', MCP_CALL),
          { permission: { toolCallId: 'c1', title: 'MCP Tool list_chats', rawInput: MCP_CALL } },
        ],
      ],
    });
    const answers = () => records().filter((r) => r.kind === 'answer').map((r) => r.answer.outcome.optionId);
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    chat.on((e) => {
      if (e.type === 'item' && e.item.type === 'permission_request') chat.answerPermission(e.item.requestId, false);
    });
    chat.prompt('go');
    await waitFor((e) => e.type === 'turn_end');
    expect(answers()).toEqual(['deny', 'deny', 'deny', 'deny', 'deny', 'deny', 'allow']);
    const asked = events.flatMap((e) => (e.type === 'item' && e.item.type === 'permission_request' ? [e.item] : []));
    expect(asked.map((x) => x.tool)).toEqual(['run_command', 'run_command', line, 'a tool without a name', 'run_command', 'mcp__orch__x__list_chats']);
    expect(asked[4]!.input).toEqual({ CommandLine: line });
  });

  it('keeps what a reading chat wrote before and after a refused tool, as the app\'s sentence makes it go on', async () => {
    const say = (messageId: string, text: string) => ({ update: { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } } });
    const { start } = setup({
      turns: [
        [
          say('m1', 'The report: 42 findings.'),
          { update: { sessionUpdate: 'tool_call', toolCallId: 'w1', name: 'write_file', title: 'Write', kind: 'edit', status: 'pending', rawInput: {} } },
          { permission: { toolCallId: 'w1', title: 'Write', name: 'write_file', kind: 'edit', rawInput: {} } },
          say('m2', 'It is not saved.'),
          { hold: true }, // until the app's sentence comes
        ],
        [say('m3', 'See the report above.')],
      ],
    });
    const chat = await start({ permissionMode: 'auto', readOnly: true });
    const { waitFor } = recorder(chat);
    chat.prompt('Report');
    expect(await waitFor((e) => e.type === 'turn_end')).toMatchObject({ earlierText: 'The report: 42 findings.\n\nIt is not saved.', resultText: 'See the report above.' });
  });

  it('a shell command that exits nonzero is a failed tool result, though agy says completed', async () => {
    const run = (id: string) => ({ update: { sessionUpdate: 'tool_call', toolCallId: id, name: 'run_command', title: 'Run', status: 'pending', rawInput: { CommandLine: 'touch x' } } });
    const text = (t: string) => [{ type: 'content', content: { type: 'text', text: t } }];
    const { start } = setup({
      turns: [
        [
          run('s1'),
          { update: { sessionUpdate: 'tool_call_update', toolCallId: 's1', status: 'completed', content: text('Command exited with code 1.\n\nCommand output:\ntouch: x: Operation not permitted') } },
          run('s2'),
          { update: { sessionUpdate: 'tool_call_update', toolCallId: 's2', status: 'completed', rawOutput: { exitCode: 2 }, content: text('no such file') } },
          run('s3'),
          { update: { sessionUpdate: 'tool_call_update', toolCallId: 's3', status: 'completed', content: text('Command exited with code 0.\n\nCommand output:\nok') } },
        ],
      ],
    });
    const chat = await start({ permissionMode: 'auto' });
    const { events, waitFor } = recorder(chat);
    chat.prompt('Run it');
    await waitFor((e) => e.type === 'turn_end');
    const results = events.flatMap((e) => (e.type === 'item' && e.item.type === 'tool_result' ? [[e.item.callId, e.item.ok, e.item.exitCode]] : []));
    expect(results).toEqual([
      ['s1', false, 1],
      ['s2', false, 2],
      ['s3', true, undefined],
    ]);
    expect(resultOf({ callId: 's4', name: 'run_command', args: {} }, { content: 'no such file', exit_code: 2 })).toMatchObject({ ok: false, exitCode: 2 }); // on its own screen
    expect(resultOf({ callId: 's5', name: 'view_file', args: {} }, { status: 'INVALID', content: 'no such tool' })).toMatchObject({ ok: false, text: 'no such tool' });
  });

  it('a subagent that rested and is written to again ends again, also when it says no word to its parent', async () => {
    const home = tempDir();
    const reports = [{ type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'send_message', args: { Recipient: 'gem-1', Message: 'there are 3' } }] }, { type: 'GENERIC', content: 'Message sent' }, { type: 'PLANNER_RESPONSE', content: 'told it' }];
    const woken = [{ type: 'SYSTEM_MESSAGE', content: '[Message] timestamp=now sender=gem-1 priority=MESSAGE_PRIORITY_HIGH content=and the folders?' }, { type: 'PLANNER_RESPONSE', content: 'I leave it at that' }];
    const setUp = setup(
      {
        brain: geminiBrainDir({ configDir: null }, home),
        turns: [
          [
            { update: { sessionUpdate: 'tool_call', toolCallId: 'inv', name: 'invoke_subagent', title: 'invoke_subagent', status: 'in_progress', rawInput: { Role: 'Counter' } } },
            { subagent: { id: 'kid-1', role: 'Counter', lines: [{ type: 'USER_INPUT', content: 'count' }, ...reports], later: woken } },
            { update: { sessionUpdate: 'tool_call_update', toolCallId: 'inv', status: 'completed' } },
          ],
        ],
      },
      { home },
    );
    const chat = await setUp.start();
    const { events } = recorder(chat);
    const said = () => events.flatMap((e) => (e.type === 'item' && e.item.type === 'subagent' ? [e.item.status] : []));
    chat.prompt('count');
    await vi.waitFor(() => expect(said()).toEqual(['started', 'done']), 45_000);
    await new Promise((r) => setTimeout(r, 600)); // nothing of it works: the adapter looks no more
    setUp.letAgentsEnd();
    await vi.waitFor(() => expect(said()).toEqual(['started', 'done', 'started', 'done']), 45_000);
  });

  it('a subagent whose tool the user denied, and that agy then ends without a word, is not at work for ever', async () => {
    const home = tempDir();
    const lines = [
      { type: 'USER_INPUT', content: 'touch s.txt' },
      { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'touch s.txt' } }] },
      { type: 'GENERIC', status: 'ERROR', content: 'Encountered error in step execution: permission check failed for command "touch s.txt": user denied permission to run command:\ntouch s.txt' },
    ];
    const { start } = setup(
      {
        brain: geminiBrainDir({ configDir: null }, home),
        turns: [
          [
            { update: { sessionUpdate: 'tool_call', toolCallId: 'inv', name: 'invoke_subagent', title: 'invoke_subagent', status: 'in_progress', rawInput: { Role: 'Toucher' } } },
            { subagent: { id: 'kid-1', role: 'Toucher', lines } },
            { update: { sessionUpdate: 'tool_call_update', toolCallId: 'inv', status: 'completed' } },
          ],
        ],
      },
      { home },
    );
    const chat = await start();
    const { events } = recorder(chat);
    chat.prompt('go');
    await vi.waitFor(() => expect(events.flatMap((e) => (e.type === 'item' && e.item.type === 'subagent' ? [e.item.status] : []))).toEqual(['started', 'failed']), 20_000);
  });

  it('a subagent whose tool the user denied ends whatever agy writes of it, and one that he stopped too; one whose question agy gave up goes on', async () => {
    const home = tempDir();
    const [denied, other] = ['a26b0922-41d5-487f-aea3-1343d30ff4fd', '61f78d4f-c7d0-4218-a5b3-8856c34c6028'];
    const runs = (CommandLine: string) => ({ type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine } }] });
    const invoke = (toolCallId: string, Role: string) => ({ update: { sessionUpdate: 'tool_call', toolCallId, name: 'invoke_subagent', title: 'invoke_subagent', status: 'in_progress', rawInput: { Role } } });
    const invoked = (toolCallId: string) => ({ update: { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' } });
    const asks = (id: string, CommandLine: string) => ({ toolCallId: `${id}:call_1`, title: 'run_command', name: 'run_command', kind: 'execute', rawInput: { CommandLine } });
    const timedOut = { type: 'GENERIC', status: 'ERROR', content: 'Encountered error in step execution: permission check failed for command "touch b.txt": timed out waiting for user response' };
    const { start, letAgentsEnd } = setup(
      {
        brain: geminiBrainDir({ configDir: null }, home),
        turns: [
          [
            ...[invoke('inv-a', 'A'), { subagent: { id: denied, role: 'A', lines: [runs('touch a.txt')], later: [{ type: 'PLANNER_RESPONSE', content: 'then without it' }] } }, invoked('inv-a')],
            ...[invoke('inv-b', 'B'), { subagent: { id: other, role: 'B', lines: [runs('touch b.txt'), timedOut, runs('sleep 60')] } }, invoked('inv-b')],
            { permission: asks(other, 'touch b.txt'), givesUp: 'cancel' },
            { permission: asks(denied, 'touch a.txt') },
            { hold: true },
          ],
        ],
      },
      { home },
    );
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    const said = (callId: string) => events.flatMap((e) => (e.type === 'item' && e.item.type === 'subagent' && e.item.callId === callId ? [e.item.status] : []));
    chat.prompt('go');
    await waitFor((e) => e.type === 'request_closed');
    const asked = await waitFor((e) => e.type === 'item' && e.item.type === 'permission_request' && JSON.stringify(e.item.input).includes('a.txt'));
    await vi.waitFor(() => expect([said('inv-a'), said('inv-b')]).toEqual([['started'], ['started']]));
    chat.answerPermission((asked as any).item.requestId, false);
    await vi.waitFor(() => expect(said('inv-a')).toEqual(['started', 'failed']), 20_000);
    letAgentsEnd(); // it goes on after all
    await vi.waitFor(() => expect(said('inv-a')).toEqual(['started', 'failed', 'started', 'done']), 20_000);
    expect(said('inv-b')).toEqual(['started']);
    await chat.interrupt();
    await vi.waitFor(() => expect(said('inv-b')).toEqual(['started', 'failed']), 20_000);
  });

  it('gives agy a message while a command runs; the turn ends once, with the last open prompt, and loses no answer', async () => {
    const say = (id: string, text: string) => ({ update: { sessionUpdate: 'agent_message_chunk', messageId: id, content: { type: 'text', text } } });
    const call = (id: string, name: string, rawInput: object) => ({ update: { sessionUpdate: 'tool_call', toolCallId: id, name, title: name, status: 'in_progress', rawInput } });
    const { start, requests, records } = setup({
      turns: [
        [call('s1', 'run_command', { CommandLine: 'sleep 40' }), { hold: true }, { update: { sessionUpdate: 'tool_call_update', toolCallId: 's1', status: 'completed' } }, say('m1', 'the sleep is over')],
        [call('t1', 'call_mcp_tool', { ServerName: 'orch', ToolName: 'tell' }), say('m2', 'told Asker'), { respond: { stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 1 } } }],
      ],
    });
    const chat = await start({ permissionMode: 'auto' });
    const { events, waitFor } = recorder(chat);
    chat.prompt('Run it');
    await waitFor((e) => e.type === 'item' && e.item.type === 'tool_call');
    chat.sendNow('What is 17 times 3?');
    await waitFor((e) => e.type === 'state' && e.state === 'idle');
    expect(records().some((r) => r.kind === 'overlap')).toBe(true); // it went in while the command ran
    expect(requests('session/prompt')[1].prompt[0].text).toBe('What is 17 times 3?'); // the app's instructions go once
    const ends = events.filter((e) => e.type === 'turn_end');
    expect(ends).toHaveLength(1);
    // What started the turn got its answer before the message was handled: both texts come back.
    expect(ends[0]).toMatchObject({ earlierText: 'the sleep is over', resultText: 'told Asker', usage: { inputTokens: 5 } });
  });

  it('keeps the answer it was writing when a message came, whatever tools follow', async () => {
    const say = (id: string, text: string) => ({ update: { sessionUpdate: 'agent_message_chunk', messageId: id, content: { type: 'text', text } } });
    const call = { update: { sessionUpdate: 'tool_call', toolCallId: 'r1', name: 'view_file', title: 'view', status: 'completed', rawInput: {} } };
    const { start } = setup({
      turns: [
        [{ update: { sessionUpdate: 'tool_call', toolCallId: 'r0', name: 'view_file', title: 'view', status: 'completed', rawInput: {} } }, say('m1', 'the answer '), { hold: true }, say('m1', 'is 42')],
        [call, say('m2', 'told Asker')],
      ],
    });
    const chat = await start({ permissionMode: 'auto' });
    let alive = 0;
    chat.on((e) => void (e.type === 'alive' && alive++));
    const { events, waitFor } = recorder(chat);
    chat.prompt('Run it');
    while (alive < 2) await new Promise((r) => setTimeout(r, 5)); // it writes its answer
    chat.sendNow('What is 17 times 3?');
    await waitFor((e) => e.type === 'state' && e.state === 'idle');
    expect(events.find((e) => e.type === 'turn_end')).toMatchObject({ earlierText: 'the answer is 42', resultText: 'told Asker' });
  });

  it('keeps every text after a message came: each may answer what came before; a plain turn gives only its last', async () => {
    const say = (id: string, text: string) => ({ update: { sessionUpdate: 'agent_message_chunk', messageId: id, content: { type: 'text', text } } });
    const call = (id: string, status: string) => ({ update: { sessionUpdate: 'tool_call', toolCallId: id, name: 'run_command', title: 'run', status, rawInput: { CommandLine: 'sleep 40' } } });
    const job = [say('m0', 'I run it'), call('r1', 'in_progress'), { hold: true }, { update: { sessionUpdate: 'tool_call_update', toolCallId: 'r1', status: 'completed' } }, say('m1', 'the sleep is over')];
    const { start } = setup({ turns: [job, [call('r2', 'completed'), say('m2', 'told Asker')], [say('m3', 'I look'), call('r3', 'completed'), say('m4', 'done')]] });
    const chat = await start({ permissionMode: 'auto' });
    const { events, waitFor } = recorder(chat);
    const ends = () => events.filter((e) => e.type === 'turn_end');
    chat.prompt('Run it');
    await waitFor((e) => e.type === 'item' && e.item.type === 'tool_call');
    chat.sendNow('What is 17 times 3?');
    await waitFor((e) => e.type === 'state' && e.state === 'idle');
    expect(ends()[0]).toMatchObject({ earlierText: 'the sleep is over', resultText: 'told Asker' });
    chat.prompt('Look');
    while (ends().length < 2) await new Promise((r) => setTimeout(r, 5));
    expect(ends()[1]).toMatchObject({ resultText: 'done' });
    expect(ends()[1]).not.toHaveProperty('earlierText');
  });

  it('an interrupt ends the running command and the turn, and the chat takes the next prompt', async () => {
    const { start } = setup({
      turns: [
        [{ update: { sessionUpdate: 'tool_call', toolCallId: 's1', name: 'run_command', title: 'tail', status: 'in_progress', rawInput: { CommandLine: 'tail -f /dev/null' } } }, { hold: true }],
        [{ update: { sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text: 'READY' } } }],
      ],
    });
    const chat = await start({ permissionMode: 'auto' });
    const { events, waitFor } = recorder(chat);
    chat.prompt('Run it');
    await waitFor((e) => e.type === 'item' && e.item.type === 'tool_call');
    await chat.interrupt();
    await waitFor((e) => e.type === 'state' && e.state === 'idle');
    chat.prompt('Say READY');
    await waitFor((e) => e.type === 'turn_end' && e.resultText === 'READY');
    expect(events.filter((e) => e.type === 'turn_end')).toHaveLength(2);
  });

  it('an interrupt hands back a message agy took when the model said nothing since', async () => {
    const call = (id: string) => ({ update: { sessionUpdate: 'tool_call', toolCallId: id, name: 'run_command', title: 'tail', status: 'in_progress', rawInput: {} } });
    const { start, requests } = setup({ turns: [[call('s1'), { hold: true }], [call('s2'), { hold: true }], [call('b1707f15-cd6b-4370-9537-418808b4ec56:call_1'), { hold: true }]] });
    const chat = await start({ permissionMode: 'auto' });
    const { events, waitFor, works } = recorder(chat);
    const calls = () => events.filter((e) => e.type === 'item' && e.item.type === 'tool_call').length;
    chat.prompt('First');
    await waitFor(() => calls() === 1);
    chat.sendNow('Second');
    await waitFor(() => calls() === 2); // the model went on with it
    chat.sendNow('Third');
    await waitFor(() => requests('session/prompt').length === 3);
    await waitFor(() => calls() === 3); // a subagent's: no word of the model
    expect([await chat.interrupt(), works()]).toEqual([['Third'], 2]);
  });

  it('ends a prompt with one turn_end that covers a message held while a permission request was open', async () => {
    const { start, requests, records } = setup({
      turns: [
        [{ permission: { toolCallId: 'c3', title: 'Run', name: 'run_command', rawInput: {} } }],
        [{ update: { sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text: 'both done' } } }],
        [],
      ],
    });
    const chat = await start({ instructions: '' });
    const { events, waitFor } = recorder(chat);
    // A listener that starts the next prompt from inside turn_end must not overlap a running one.
    let again = true;
    chat.on((e) => {
      if (e.type === 'turn_end' && again) {
        again = false;
        chat.prompt('Third');
      }
    });
    chat.prompt('First');
    await waitFor((e) => e.type === 'state' && e.state === 'needs_permission');
    chat.sendNow('Second');
    // Ids differ between processes: the window must not take a new process's request for one already answered.
    expect(askedId(events)).not.toBe(firstProcessId);
    chat.answerPermission(askedId(events), false);
    await waitFor(() => events.filter((e) => e.type === 'turn_end').length === 2);
    await waitFor((e) => e.type === 'state' && e.state === 'idle' && events.filter((x) => x.type === 'turn_end').length === 2);

    expect(requests('session/prompt').map((p) => p.prompt[0].text)).toEqual(['First', 'Second', 'Third']);
    // Second waited for the user's answer to the request, then went in.
    const order = records().filter((r) => r.kind === 'answer' || (r.kind === 'request' && r.params.prompt?.[0].text === 'Second'));
    expect(order).toHaveLength(2);
    const ends = events.filter((e) => e.type === 'turn_end');
    expect(ends[0]).toMatchObject({ resultText: 'both done' });
    const states = events.filter((e) => e.type === 'state').map((e) => (e as { state: string }).state);
    expect(states.slice(0, 4)).toEqual(['working', 'needs_permission', 'working', 'idle']);
  });

  // agy 1.6.4 refuses a prompt until it has left the question. A no ends its turn, after a yes it goes on.
  const RUN = { toolCallId: 'c1', title: 'Run', name: 'run_command', rawInput: { CommandLine: 'touch s.txt' } };
  const behind = async (body: Record<string, unknown>, leaves: object[] = []) => {
    const setUp = setup({ promptCapabilities: { image: true }, turns: [[{ permission: RUN }, ...leaves]], ...body });
    const chat = await setUp.start({ instructions: '' });
    const rec = recorder(chat);
    chat.prompt('First');
    await rec.waitFor((e) => e.type === 'item' && e.item.type === 'permission_request');
    const errors = () => rec.events.flatMap((e) => (e.type === 'item' && e.item.type === 'error' ? [e.item.text] : []));
    const ends = () => rec.events.flatMap((e) => (e.type === 'turn_end' ? [e.error ?? 'whole'] : []));
    const took = () => setUp.requests('session/prompt').map((p) => p.prompt.map((b: { text?: string; type: string }) => b.text ?? b.type).join('+'));
    const refused = () => setUp.records().filter((r) => r.kind === 'refused').length;
    return { chat, ...rec, errors, ends, took, refused };
  };

  it.each([
    ['yes', 'one message', false],
    ['no', 'one message', false],
    ['yes', 'two with a picture, and one right after the answer', true],
    ['no', 'two with a picture, and one right after the answer', true],
  ])('after a %s, %s: what waited behind the question goes in once and in order, however often agy refuses it first', async (answer, _, more) => {
    const { chat, events, waitFor, errors, ends, took, refused } = await behind({ leavesMs: 120 }, answer === 'yes' ? [{ hold: true }] : []);
    chat.sendNow('Second');
    if (more) chat.sendNow('Third', [{ mimeType: 'image/png', data: 'AAAA' }]);
    chat.answerPermission(askedId(events), answer === 'yes');
    if (more) {
      await vi.waitFor(() => expect(refused()).toBeGreaterThan(0), 45_000);
      chat.sendNow('Fourth');
    }
    await waitFor((e) => e.type === 'turn_end');
    expect(took()).toEqual(['First', more ? 'image+Second\n\nThird\n\nFourth' : 'Second']);
    expect([errors(), ends(), refused() > 0]).toEqual([[], ['whole'], true]);
  });

  it('a Stop while agy refuses the message that waited hands it back once, and the chat takes the next prompt', async () => {
    const { chat, events, waitFor, errors, ends, took, refused } = await behind({ leavesMs: 400 }, [{ hold: true }]);
    chat.sendNow('Second');
    chat.answerPermission(askedId(events), true);
    await vi.waitFor(() => expect(refused()).toBeGreaterThan(0), 45_000);
    expect(await chat.interrupt()).toEqual(['Second']);
    await waitFor((e) => e.type === 'turn_end');
    chat.prompt('Third');
    await waitFor(() => ends().length === 2);
    expect([took(), errors(), ends()]).toEqual([['First', 'Third'], [], ['whole', 'whole']]);
  });

  it('a message that agy never takes is tried a few times only; then the turn ends with the reason', async () => {
    const { chat, events, waitFor, errors, ends, took, refused } = await behind({ takes: 1 });
    chat.sendNow('Second');
    chat.answerPermission(askedId(events), true);
    await waitFor((e) => e.type === 'turn_end');
    const tries = refused();
    await new Promise((r) => setTimeout(r, 1_000));
    expect([took(), refused(), tries <= 10, ends(), errors()]).toEqual([['First'], tries, true, errors(), [expect.stringContaining("Can't add this prompt")]]);
  });

  it.each(['call', 'empty', 'cancel'])('a question that agy has given up (%s) closes with a word, its command did not run, a late yes does nothing, and what waited goes in', async (givesUp) => {
    const { chat, events, waitFor, ends, took } = await behind({ turns: [[{ permission: RUN, givesUp }, { hold: true }]] });
    const requestId = askedId(events);
    chat.sendNow('Second');
    await waitFor((e) => e.type === 'request_closed' && e.requestId === requestId && e.allow === undefined);
    chat.answerPermission(requestId, true);
    await waitFor((e) => e.type === 'turn_end');
    expect(events.flatMap((e) => (e.type === 'item' && e.item.type === 'note' ? [e.item.text] : []))).toEqual([expect.stringContaining('no longer waits for your answer')]);
    expect([took(), ends()]).toEqual([['First', 'Second'], ['whole']]);
    const results = events.flatMap((e) => (e.type === 'item' && e.item.type === 'tool_result' ? [e.item] : []));
    expect(results.map((r) => [r.ok, neverBegan(r.text)])).toEqual(givesUp === 'cancel' ? [] : [[false, true]]);
  });

  it('says why agy ended a turn before its work was done, and keeps what it wrote', async () => {
    const { start } = setup({
      turns: [
        [{ update: { sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text: 'The first of three faults is' } } }, { respond: { stopReason: 'max_tokens' } }],
        [{ respond: { stopReason: 'refusal' } }],
        [{ respond: { stopReason: 'a new reason' } }],
      ],
    });
    const chat = await start();
    const { events, waitFor } = recorder(chat);
    const ends = () => events.flatMap((e) => (e.type === 'turn_end' ? [[e.resultText, e.error]] : []));
    for (const n of [1, 2, 3]) {
      chat.prompt('go');
      await waitFor(() => ends().length === n);
    }
    expect(ends()).toEqual([['The first of three faults is', expect.stringContaining('is cut')], ['', expect.stringContaining('agy refused')], ['', undefined]]);
    expect(events.flatMap((e) => (e.type === 'item' && e.item.type === 'error' ? [e.item.text] : []))).toEqual(ends().slice(0, 2).map(([, why]) => why));
  });

  it('reports an account limit before the turn ends', async () => {
    const done = { update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', rawOutput: 'the answer' } };
    const { start } = setup({ turns: [[done, { fail: 'Resource exhausted: quota for Gemini models reached' }]] });
    const chat = await start();
    const { events, waitFor, works } = recorder(chat);
    chat.prompt('Hi');
    await waitFor((e) => e.type === 'state' && e.state === 'idle');
    expect(events.map((e) => e.type).slice(-4)).toEqual(['item', 'account_limit', 'turn_end', 'state']);
    expect(works()).toBe(0); // the model has not read the prompt
  });

  it("a limit of agy's Claude and GPT models is not the account's", async () => {
    const model = select('model', 'claude-opus-5', ['gemini-4-neon', 'claude-opus-5', 'gpt-oss-120b']);
    const { start } = setup({ configOptions: [model, ...CONFIG.slice(1)], turns: Array(3).fill([{ fail: 'RESOURCE_EXHAUSTED (code 429)' }]) });
    const chat = await start({ model: 'claude-opus-5' });
    const { events, waitFor } = recorder(chat);
    const full = () => events.flatMap((e) => (e.type === 'account_limit' ? [e.model ?? null] : []));
    for (const [n, id] of ['claude-opus-5', 'gpt-oss-120b', 'gemini-4-neon'].entries()) {
      await chat.setModel(id);
      chat.prompt('Hi');
      await waitFor(() => events.filter((e) => e.type === 'turn_end').length === n + 1);
    }
    expect(full()).toEqual(['opus', 'gpt-oss-120b', null]);
  });

  it('answers "not installed" when agy is missing, and says why agy failed to start', async () => {
    const missing = createGeminiAdapter({ command: '/nonexistent/agy' });
    expect(await missing.probe(account('gemini'))).toMatchObject({ installed: false, signedIn: false, models: [], cliVersion: null });
    expect(await missing.listExisting(account('gemini'))).toEqual([]);
    const dir = tempDir();
    await expect(
      missing.start({ account: account('gemini'), cwd: dir, model: 'm', effort: null, permissionMode: 'auto', readOnly: false, resumeSessionId: null, instructions: '', mcp: MCP, saveImage: () => null }),
    ).rejects.toThrow(/not installed|ENOENT/);

    // Found neither on PATH nor in ~/.local/bin.
    const before = { PATH: process.env.PATH, HOME: process.env.HOME };
    process.env.PATH = dir;
    process.env.HOME = dir;
    try {
      expect(await createGeminiAdapter().listExisting(account('gemini'))).toEqual([]);
    } finally {
      process.env.PATH = before.PATH;
      process.env.HOME = before.HOME;
    }

    const { start } = setup({ crash: 'agy: not signed in' });
    await expect(start()).rejects.toThrow(/agy: not signed in/);

    // `agy models` failing says nothing about the sign-in unless agy says so.
    const offline = setup({ modelsFail: 'Error: request timed out' });
    expect(await offline.adapter.probe(account('gemini'))).toMatchObject({ installed: true, signedIn: null, models: [], cliVersion: '1.6.0' });
    const signedOut = setup({ modelsFail: 'You are not signed in. Run agy to sign in.' });
    expect(await signedOut.adapter.probe(account('gemini'))).toMatchObject({ installed: true, signedIn: false });
  });

  it('does not start a chat on a screen whose model agy no longer lists: it would run on another one without a word', async () => {
    const { start, records } = setup({});
    await expect(start({ model: 'gemini-3-gone', screen: { cols: 80, rows: 24 } })).rejects.toThrow('agy does not offer model "gemini-3-gone" (it offers: gemini-4-neon,');
    expect(records().filter((r) => r.kind === 'start').map((r) => r.args)).toEqual([['models']]);
  });

  it('probes and lists without creating a session, in an empty folder', async () => {
    const { adapter, records } = setup({
      loginStatus: 'Signed in as alex@example.com (Google OAuth).',
      sessions: [
        { sessionId: 'a', cwd: '/tmp/x', title: 'Older', updatedAt: '2026-12-01T10:00:00Z' },
        { sessionId: 'b', cwd: '/tmp/y', title: null, updatedAt: '2026-12-02T10:00:00Z' },
      ],
    });
    expect(await adapter.probe(account('gemini'))).toEqual({
      installed: true,
      signedIn: true,
      plan: null,
      email: 'alex@example.com',
      orgName: null,
      loginExpiresAt: null,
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
    expect(runs.map((r) => r.args[0])).toEqual(['--version', 'login', 'models', 'acp']);
    for (const run of runs) expect(run.cwd).not.toBe(process.cwd());
    expect(records().some((r) => r.kind === 'request' && r.method === 'session/new')).toBe(false);
  });

  it('reads sign-in email from `agy login --status`, detects signed-out state, and runs `agy logout` without leaking stderr', async () => {
    const signedIn = setup({ loginStatus: 'Signed in as alex@example.com (Google OAuth).' });
    expect(await signedIn.adapter.probe(account('gemini'))).toMatchObject({
      installed: true,
      signedIn: true,
      email: 'alex@example.com',
      orgName: null,
      loginExpiresAt: null,
    });
    const loggedOut = setup({ loginStatus: null });
    expect(await loggedOut.adapter.probe(account('gemini'))).toMatchObject({
      installed: true,
      signedIn: false,
      email: null,
      plan: null,
      models: [],
    });
    expect(loggedOut.records().filter((r) => r.kind === 'start').map((r) => r.args[0])).toEqual(['--version', 'login']);
    await signedIn.adapter.signOut!(account('gemini'));
    expect(signedIn.records().some((r) => r.kind === 'start' && r.args[0] === 'logout')).toBe(true);
    const logoutFails = setup({ logoutFail: 'token=SECRET_AGY_TOKEN' });
    await logoutFails.adapter.signOut!(account('gemini')).catch((e: Error) => {
      expect(e.message).toBe('agy logout failed (exit 1).');
      expect(e.message).not.toContain('SECRET_AGY_TOKEN');
    });
  });

  it('finds subagent sessions and tail-reads large or corrupt Gemini logs cleanly', async () => {
    const dir = tempDir();
    const brain = path.join(dir, '.gemini/antigravity-cli/brain');
    fs.mkdirSync(path.join(brain, 'parent-1', '.system_generated/subagents'), { recursive: true });
    fs.writeFileSync(path.join(brain, 'parent-1', '.system_generated/subagents', 'sub-1.json'), JSON.stringify({ state: 'DONE' }));
    expect([...(await geminiSubagentIds(brain))]).toEqual(['sub-1']);

    const logFile = logOf(brain, 'parent-1');
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    const pad = JSON.stringify({ type: 'SYSTEM_MESSAGE', content: 'p'.repeat(1000) });
    const lines = [
      JSON.stringify({ type: 'USER_INPUT', created_at: '2026-12-01T10:00:00Z', content: '<USER_REQUEST>\nearly\n</USER_REQUEST>' }),
      ...Array.from({ length: 2400 }, () => pad),
      'corrupt line',
      JSON.stringify({
        type: 'USER_INPUT',
        created_at: '2026-12-02T10:00:00Z',
        media: [{ data: 'base64-dropped' }],
        content: '<USER_REQUEST>\ncheck retry backoff\n</USER_REQUEST>\n<ADDITIONAL_METADATA>now</ADDITIONAL_METADATA>',
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        step_index: 2,
        status: 'DONE',
        created_at: '2026-12-02T10:00:01Z',
        thinking: 'reading queue',
        content: 'Looking at retry.ts.',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test' } }],
      }),
      JSON.stringify({ type: 'GENERIC', status: 'DONE', created_at: '2026-12-02T10:00:02Z', content: `Command exited with code 1.\n\nCommand output:\n${'y\n'.repeat(3000)} 3 failed\n${'z\n'.repeat(1000)}the last line` }),
    ];
    fs.writeFileSync(logFile, lines.join('\n') + '\n');

    const tr = await readGeminiTranscript(brain, 'parent-1');
    expect(tr).not.toBeNull();
    expect(tr!.truncated).toBe(true);
    expect(tr!.model).toBeNull();
    expect(tr!.userPrompts).toEqual(['check retry backoff']);
    expect(tr!.entries.map((e) => e.item.type)).toEqual(['user_text', 'thinking', 'assistant_text', 'tool_call', 'tool_result']);
    const result = tr!.entries[4]!.item;
    if (result.type === 'tool_result') {
      expect(result.text.length).toBeLessThan(4100);
      expect(result.text).toContain('(truncated)');
      expect(result.text).toMatch(/the last line$/); // it can say that the command runs on in the background
      expect(result.ok).toBe(false); // most logs have the exit code only in the text
    }
    expect(await readGeminiTranscript(brain, '../escape')).toBeNull();
  });

  it('reads Gemini limits from `agy usage --json` without a session, and distinguishes unsupported from failed/slow/signed-out', async () => {
    const sample = {
      status: 'SUCCESS',
      response: '…',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.7284240126609802, reset_time: '2026-12-21T16:06:10Z' },
                { id: 'gemini-5h', window: '5h', remaining_fraction: 1 },
              ],
            },
            {
              name: 'Claude and GPT models',
              buckets: [
                { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.1 },
                { id: '3p-5h', window: '5h', remaining_fraction: 0.2 },
              ],
            },
          ],
        },
      },
    };
    const ok = setup({ usage: sample });
    // While it runs it counts as the app's own, so that nobody looks for a session that it could have open.
    const before = new Set(ownGeminiPids);
    const asks = ok.adapter.readLimits!(account('gemini'));
    await vi.waitFor(() => expect(ownGeminiPids.size).toBe(before.size + 1), { interval: 1 });
    await asks;
    expect(ownGeminiPids).toEqual(before);
    expect(await ok.adapter.readLimits!(account('gemini'))).toEqual({
      fiveHour: { usedPct: 0, resetsAt: null },
      weekly: { usedPct: 27, resetsAt: '2026-12-21T16:06:10Z' },
    });
    const run = ok.records().find((r) => r.kind === 'start');
    expect(run?.args).toEqual(['usage', '--json']);
    expect(run?.cwd).not.toBe(process.cwd());
    expect(ok.records().some((r) => r.kind === 'request' && r.method === 'session/new')).toBe(false);

    // A little that is left is not a full account.
    const last = { status: 'SUCCESS', command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-5h', remaining_fraction: 0.004 }, { id: 'gemini-weekly', remaining_fraction: 0 }] }] } } };
    expect(await setup({ usage: last }).adapter.readLimits!(account('gemini'))).toMatchObject({ fiveHour: { usedPct: 99 }, weekly: { usedPct: 100 } });

    // Failed, signed-out, non-SUCCESS, slow, aborted, or missing CLI -> null (keeps last reading).
    expect(await setup({ usageFail: 'You are not signed in.' }).adapter.readLimits!(account('gemini'))).toBeNull();
    expect(await setup({ usage: { status: 'ERROR', response: 'boom' } }).adapter.readLimits!(account('gemini'))).toBeNull();
    expect(await setup({ usage: 'not json at all' }).adapter.readLimits!(account('gemini'))).toBeNull();
    expect(await setup({ usage: sample, usageDelayMs: 5_000 }).adapter.readLimits!(account('gemini'), { timeoutMs: 80 })).toBeNull();
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 40);
    expect(await setup({ usage: sample, usageDelayMs: 5_000 }).adapter.readLimits!(account('gemini'), { signal: ac.signal })).toBeNull();
    expect(await createGeminiAdapter({ command: '/nonexistent/agy' }).readLimits!(account('gemini'))).toBeNull();

    // Only an agy that does not know `usage` or `--json` returns 'unsupported'.
    expect(await setup({ usageFail: "error: unknown command 'usage'" }).adapter.readLimits!(account('gemini'))).toBe('unsupported');
    expect(await setup({ usageFail: "error: unknown option '--json'" }).adapter.readLimits!(account('gemini'))).toBe('unsupported');
  });

  it('with a proxy set, what a chat on a screen tells the app goes to the app and never to the proxy, also when Node reads the proxy', async () => {
    const atApp: (string | undefined)[] = [];
    const atProxy: (string | undefined)[] = [];
    const listen = async (to: (string | undefined)[]) => {
      const server = http.createServer((req, res) => (to.push(req.headers.authorization), res.end('{"jsonrpc":"2.0","id":1,"result":{}}')));
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
    };
    const [app, proxy] = [await listen(atApp), await listen(atProxy)];
    try {
      const dir = tempDir();
      fs.writeFileSync(path.join(dir, 'mcp.json'), JSON.stringify({ url: `${app.url}/mcp/x`, headers: { Authorization: 'Bearer t' } }));
      const env = geminiEnv(account('gemini'), dir, { forChat: true, baseEnv: { PATH: process.env.PATH, http_proxy: proxy.url, NODE_USE_ENV_PROXY: '1' } });
      const bridge = spawn(process.execPath, [fileURLToPath(new URL('./gemini-bridge.ts', import.meta.url)), dir], { env });
      bridge.stdin.end('{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n');
      await new Promise((r) => bridge.on('exit', r));
      expect({ atApp, atProxy }).toEqual({ atApp: ['Bearer t'], atProxy: [] });
    } finally {
      app.server.close();
      proxy.server.close();
    }
  });

  it('isolates two Gemini accounts side by side across probe, limits, auth, chats, import and transcripts, and passes geminiEnv on every agy spawn', async () => {
    const home = tempDir();
    const secondHome = path.join(home, '.gemini-second');
    fs.mkdirSync(path.join(home, '.gemini/antigravity-cli/brain/s1/.system_generated/logs'), { recursive: true });
    fs.mkdirSync(path.join(secondHome, '.gemini/antigravity-cli/brain/s2/.system_generated/logs'), { recursive: true });
    fs.writeFileSync(
      logOf(path.join(home, '.gemini/antigravity-cli/brain'), 's1'),
      JSON.stringify({ type: 'USER_INPUT', content: 'from account 1', created_at: '2026-12-20T10:00:00Z' }) + '\n',
    );
    fs.writeFileSync(
      logOf(path.join(secondHome, '.gemini/antigravity-cli/brain'), 's2'),
      JSON.stringify({ type: 'USER_INPUT', content: 'from account 2', created_at: '2026-12-20T10:00:00Z' }) + '\n',
    );

    const acc1 = { ...account('gemini'), id: 'gem-1', name: 'Gemini', configDir: null };
    const acc2 = { ...account('gemini'), id: 'gem-2', name: 'Gemini Second', configDir: secondHome };

    const { adapter, start, records } = setup(
      {
        loginStatus: 'Signed in as one@example.com (Google OAuth).',
        modelsOutput: 'gemini-4-neon-high\tGemini 4 Neon (High)\n',
        tier: 'Tier One',
        usage: { status: 'SUCCESS', command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-5h', remaining_fraction: 0.9 }, { id: 'gemini-weekly', remaining_fraction: 0.8 }] }] } } },
        sessions: [{ sessionId: 's1', cwd: home, title: 'Chat One', updatedAt: '2026-12-20T10:00:00Z' }],
        byHome: {
          [secondHome]: {
            loginStatus: 'Signed in as two@example.com (Google OAuth).',
            modelsOutput: 'gemini-4-carbon-low\tGemini 4 Carbon (Low)\n',
            tier: 'Tier Two',
            usage: { status: 'SUCCESS', command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-5h', remaining_fraction: 0.2 }, { id: 'gemini-weekly', remaining_fraction: 0.4 }] }] } } },
            sessions: [{ sessionId: 's2', cwd: home, title: 'Chat Two', updatedAt: '2026-12-20T11:00:00Z' }],
          },
        },
      },
      { home },
    );

    const [p1, p2] = await Promise.all([adapter.probe(acc1), adapter.probe(acc2)]);
    expect(p1.email).toBe('one@example.com');
    expect(p2.email).toBe('two@example.com');
    expect(p1.models.map((m) => m.id)).toEqual(['gemini-4-neon']);
    expect(p2.models.map((m) => m.id)).toEqual(['gemini-4-carbon']);

    expect(await adapter.readLimits!(acc1)).toEqual({ fiveHour: { usedPct: 10, resetsAt: null }, weekly: { usedPct: 20, resetsAt: null } });
    expect(await adapter.readLimits!(acc2)).toEqual({ fiveHour: { usedPct: 80, resetsAt: null }, weekly: { usedPct: 60, resetsAt: null } });

    const c1 = await start({ account: acc1, model: 'gemini-4-neon', effort: 'high' });
    const c2 = await start({ account: acc2, model: 'gemini-4-carbon', effort: 'low' });
    expect(c1.provider).toBe('gemini');
    expect(c2.provider).toBe('gemini');
    // Plan/tier does not bleed between accounts.
    expect((await adapter.probe(acc1)).plan).toBe('Tier One');
    expect((await adapter.probe(acc2)).plan).toBe('Tier Two');

    expect((await adapter.listExisting(acc1)).map((c) => c.sessionId)).toEqual(['s1']);
    expect((await adapter.listExisting(acc2)).map((c) => c.sessionId)).toEqual(['s2']);
    expect((await adapter.readTranscript!(acc1, 's1', home))?.userPrompts).toEqual(['from account 1']);
    expect((await adapter.readTranscript!(acc2, 's2', home))?.userPrompts).toEqual(['from account 2']);

    const signInProc = await adapter.signIn!(acc2);
    await signInProc.done;
    await adapter.signOut!(acc2);

    // Every secondary-account spawn got HOME=secondHome and AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true (never set on primary);
    // ACP starts WITHOUT --settings and with ZDOTDIR=secondHome.
    const starts = records().filter((r) => r.kind === 'start');
    const secondaryStarts = starts.filter((r) => r.home === secondHome);
    expect(secondaryStarts.length).toBeGreaterThanOrEqual(6);
    for (const s of secondaryStarts) expect(s.forceFileTokenStorage).toBe('true');
    const primaryStarts = starts.filter((r) => r.home !== secondHome && r.args[0] !== '--version');
    expect(primaryStarts.length).toBeGreaterThanOrEqual(3);
    for (const s of primaryStarts) expect(s.forceFileTokenStorage).toBeNull();
    const acp2 = starts.find((r) => r.args[0] === 'acp' && r.home === secondHome && r.zdotdir === secondHome);
    expect(acp2).toMatchObject({
      args: ['acp'],
      home: secondHome,
      zdotdir: secondHome,
      bashenv: process.env.BASH_ENV ?? null,
      gitConfigGlobal: process.env.GIT_CONFIG_GLOBAL ?? null,
      forceFileTokenStorage: 'true',
      realHome: home,
    });
    expect(starts.some((r) => r.args[0] === 'login' && !r.args.includes('--status') && r.home === secondHome)).toBe(true);
    expect(starts.some((r) => r.args[0] === 'logout' && r.home === secondHome)).toBe(true);
    expect(starts.some((r) => r.args[0] === 'usage' && r.home === secondHome)).toBe(true);

    // Typed SessionLoadError ONLY when session/load rejects (NOT on crash/setOption failure).
    const loadFail = setup({ loadFail: 'conversation not found' });
    let loadErr: unknown;
    try {
      await loadFail.start({ resumeSessionId: 'missing-sid' });
    } catch (e) {
      loadErr = e;
    }
    expect(isSessionLoadError(loadErr)).toBe(true);
    const badModel = setup({ configOptions: [select('model', 'gemini-4-neon', ['gemini-4-neon']), select('mode', 'auto', ['default', 'auto'])] });
    let modelErr: unknown;
    try {
      await badModel.start({ model: 'nonexistent-model' });
    } catch (e) {
      modelErr = e;
    }
    expect(modelErr).toBeInstanceOf(Error);
    expect(isSessionLoadError(modelErr)).toBe(false);

    // Fake mirrors real agy 1.6.1: `agy acp --settings <file>` fails immediately with exit 1 ("Usage: agy acp").
    const badSc = scenario(tempDir(), {});
    let badExit: number | null = null;
    try {
      execFileSync(process.execPath, [FAKE_AGY, badSc.file, 'acp', '--settings', '/dev/null'], { stdio: 'pipe' });
    } catch (e: any) {
      badExit = e.status;
      expect(String(e.stderr)).toContain('Usage: agy acp');
    }
    expect(badExit).toBe(1);

    // Structural guard: fails if ANY agy spawn across gemini*.ts bypasses envFor()/geminiEnv() (except binary --version).
    const adapterDir = fileURLToPath(new URL('.', import.meta.url));
    const geminiFiles = fs.readdirSync(adapterDir).filter((f) => /^gemini.*\.ts$/.test(f) && !f.endsWith('.test.ts') && f !== 'gemini-common.ts');
    let checkedSpawns = 0;
    for (const file of geminiFiles) {
      const src = fs.readFileSync(path.join(adapterDir, file), 'utf8');
      for (const m of src.matchAll(/\b(runCommand|runAuthCommand|startAuthPty|spawnPty|spawnAcp|spawn|execFile|execFileSync)\s*\(/g)) {
        const idx = m.index!;
        const call = src.slice(idx, idx + 260);
        // Ignore helper definitions, imports, and non-agy spawns (binary --version).
        if (/^(import |export )/.test(src.slice(Math.max(0, idx - 40), idx))) continue;
        if (call.includes("'--version'")) continue;
        if (file === 'gemini.ts' && call.startsWith('spawnAcp(') && call.includes('env: NodeJS.ProcessEnv')) continue;
        if (file === 'gemini.ts' && call.startsWith('spawn(agy,')) continue; // inside spawnAcp(agy, ..., env)
        checkedSpawns++;
        const before = src.slice(Math.max(0, idx - 600), idx);
        const usesHelper = /\benvFor\s*\(/.test(call) || (/\benv\b/.test(call) && /\benv\s*=\s*(?:\{\s*\.\.\.)?envFor\s*\(/.test(before));
        expect(usesHelper, `${file}: agy spawn must get env from envFor(): ${call.slice(0, 120)}`).toBe(true);
      }
    }
    expect(checkedSpawns).toBeGreaterThanOrEqual(8);
  });

  it('syncs protections into secondary settings.json (also when sharing is unticked), removes withdrawn primary rules, checks whole hook entries, and fails closed', async () => {
    const home = tempDir();
    fs.mkdirSync(path.join(home, '.gemini/antigravity-cli'), { recursive: true });
    fs.mkdirSync(path.join(home, '.gemini/config/hooks'), { recursive: true });
    fs.mkdirSync(path.join(home, '.gemini/config/plugins'), { recursive: true });
    fs.writeFileSync(path.join(home, '.gemini/config/hooks/guard.sh'), '#!/bin/sh\necho ok\n', { mode: 0o700 });
    fs.writeFileSync(
      path.join(home, '.gemini/antigravity-cli/settings.json'),
      JSON.stringify({
        permissions: { allow: ['Bash(echo *)'], deny: ['Bash(rm -rf *)', 'Bash(sudo *)'], ask: ['Bash(git push *)'] },
        enableTerminalSandbox: true,
        allowNonWorkspaceAccess: false,
        trustedWorkspaces: ['/repo/one'],
      }),
    );
    fs.writeFileSync(
      path.join(home, '.gemini/config/hooks.json'),
      JSON.stringify({ PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'sh ~/.gemini/config/hooks/guard.sh', timeout: 30 }] }] }),
    );
    fs.writeFileSync(
      path.join(home, '.gemini/config/mcp_config.json'),
      JSON.stringify({
        mcpServers: {
          local: { command: 'node', args: ['srv.js'] },
          pinned: { command: 'node', args: ['p.js'], env: { HOME: '/custom/home', AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'custom' } },
          remote: { url: 'https://mcp.example' },
        },
      }),
    );
    fs.writeFileSync(path.join(home, '.gemini/config/AGENTS.md'), '# personal rules\n');

    // 1. Account created with shareSettings = false:
    const unsharedDir = path.join(home, '.gemini-unshared');
    createGeminiAccountFolder(unsharedDir, home, false);
    const unsharedSettingsPath = path.join(unsharedDir, '.gemini/antigravity-cli/settings.json');
    // settings.json is a real 0600 file (NOT linked), gets protections without trustedWorkspaces or primary allow rules.
    expect(fs.lstatSync(unsharedSettingsPath).isSymbolicLink()).toBe(false);
    expect(fs.statSync(unsharedSettingsPath).mode & 0o777).toBe(0o600);
    const initialSecSettings = JSON.parse(fs.readFileSync(unsharedSettingsPath, 'utf8'));
    expect(initialSecSettings.permissions.deny).toEqual(['Bash(rm -rf *)', 'Bash(sudo *)']);
    expect(initialSecSettings.permissions.ask).toEqual(['Bash(git push *)']);
    expect(initialSecSettings.permissions.allow).toBeUndefined();
    expect(initialSecSettings.enableTerminalSandbox).toBe(true);
    expect(initialSecSettings.allowNonWorkspaceAccess).toBe(false);
    expect(initialSecSettings.trustedWorkspaces).toBeUndefined();

    // Owner adds their own trustedWorkspaces, theme and own deny rule into the second account's settings.json.
    fs.writeFileSync(
      unsharedSettingsPath,
      JSON.stringify({ ...initialSecSettings, trustedWorkspaces: ['/repo/two'], theme: 'ocean', permissions: { ...initialSecSettings.permissions, deny: [...initialSecSettings.permissions.deny, 'Bash(own *)'] } }),
    );

    // Plugins, mcp_config.json and AGENTS.md are NOT shared; hooks ARE linked & synced with real HOME.
    expect(fs.existsSync(path.join(unsharedDir, '.gemini/config/plugins'))).toBe(false);
    expect(fs.existsSync(path.join(unsharedDir, '.gemini/config/mcp_config.json'))).toBe(false);
    expect(fs.existsSync(path.join(unsharedDir, '.gemini/config/AGENTS.md'))).toBe(false);
    expect(fs.lstatSync(path.join(unsharedDir, '.gemini/config/hooks')).isSymbolicLink()).toBe(true);
    const syncedHooks = JSON.parse(fs.readFileSync(path.join(unsharedDir, '.gemini/config/hooks.json'), 'utf8'));
    expect(syncedHooks.PreToolUse[0].hooks[0].command).toBe(`unset AGY_CLI_FORCE_FILE_TOKEN_STORAGE; export HOME='${home}'; sh ~/.gemini/config/hooks/guard.sh`);
    expect(fs.statSync(path.join(unsharedDir, '.gemini/config/hooks.json')).mode & 0o777).toBe(0o600);

    // ACP chat on the unshared account reads protections from its own settings.json (no --settings arg!) and preserves owner keys.
    const unsharedAcc = { ...account('gemini'), id: 'gem-u', name: 'Gemini Unshared', configDir: unsharedDir };
    const { adapter, start, records, dir } = setup({ loginStatus: 'Signed in as u@example.com (Google OAuth).' }, { home });
    const inoBefore = fs.statSync(unsharedSettingsPath).ino;
    await start({ account: unsharedAcc, permissionMode: 'auto' });
    expect(fs.statSync(unsharedSettingsPath).ino).toBe(inoBefore); // unchanged -> NOT rewritten
    const acpStart = records().find((r) => r.kind === 'start' && r.args[0] === 'acp');
    expect(acpStart?.args).toEqual(['acp']);
    expect(acpStart?.settings.permissions.deny).toEqual(['Bash(rm -rf *)', 'Bash(sudo *)', 'Bash(own *)']);
    expect(acpStart?.settings.permissions.ask).toEqual(['Bash(git push *)']);
    expect(acpStart?.settings.permissions.allow).toBeUndefined();
    expect(acpStart?.settings.enableTerminalSandbox).toBe(true);
    expect(acpStart?.settings.allowNonWorkspaceAccess).toBe(false);
    expect(acpStart?.settings.trustedWorkspaces).toEqual(['/repo/two']);
    expect(acpStart?.settings.theme).toBe('ocean');

    // Screen-mode writeChatFolder gets the exact same security floor when shareSettings = false.
    const screenDir = tempDir();
    writeChatFolder(
      screenDir,
      home,
      {
        account: unsharedAcc,
        cwd: dir,
        model: 'gemini-4-neon',
        effort: 'high',
        permissionMode: 'auto',
        readOnly: false,
        resumeSessionId: null,
        instructions: 'test',
        mcp: MCP,
        saveImage: () => null,
      },
      false,
    );
    const screenSettings = JSON.parse(fs.readFileSync(path.join(screenDir, 'settings.json'), 'utf8'));
    expect(screenSettings.permissions.deny).toContain('Bash(rm -rf *)');
    expect(screenSettings.permissions.ask).toContain('Bash(git push *)');
    expect(screenSettings.permissions.allow).not.toContain('Bash(echo *)');
    expect(screenSettings.enableTerminalSandbox).toBe(true);
    expect(screenSettings.allowNonWorkspaceAccess).toBe(false);

    // Owner later removes `Bash(sudo *)` and turns off enableTerminalSandbox in primary -> removed from secondary because Orchestrator added them, while owner's `Bash(own *)` stays!
    fs.writeFileSync(
      path.join(home, '.gemini/antigravity-cli/settings.json'),
      JSON.stringify({
        permissions: { allow: ['Bash(echo *)'], deny: ['Bash(rm -rf *)'], ask: ['Bash(git push *)'] },
        enableTerminalSandbox: false,
        allowNonWorkspaceAccess: false,
      }),
    );
    syncSecondaryGeminiConfig(unsharedAcc, home);
    const afterPrimaryRemoval = JSON.parse(fs.readFileSync(unsharedSettingsPath, 'utf8'));
    expect(afterPrimaryRemoval.permissions.deny).toEqual(['Bash(rm -rf *)', 'Bash(own *)']);
    expect(afterPrimaryRemoval.enableTerminalSandbox).toBeUndefined();
    expect(afterPrimaryRemoval.allowNonWorkspaceAccess).toBe(false);
    expect(afterPrimaryRemoval.trustedWorkspaces).toEqual(['/repo/two']);
    expect(afterPrimaryRemoval.theme).toBe('ocean');

    // 2. Account created with shareSettings = true: shared allow rules + MCP stdio real HOME and cleared AGY_CLI_FORCE_FILE_TOKEN_STORAGE (owner's own env wins); edited file left alone & flagged.
    const sharedDir = path.join(home, '.gemini-shared');
    createGeminiAccountFolder(sharedDir, home, true);
    expect(JSON.parse(fs.readFileSync(path.join(sharedDir, '.gemini/antigravity-cli/settings.json'), 'utf8')).permissions.allow).toEqual(['Bash(echo *)']);
    const mcp = JSON.parse(fs.readFileSync(path.join(sharedDir, '.gemini/config/mcp_config.json'), 'utf8'));
    expect(mcp.mcpServers.local.env.HOME).toBe(home);
    expect(mcp.mcpServers.local.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('');
    expect(mcp.mcpServers.pinned.env.HOME).toBe('/custom/home');
    expect(mcp.mcpServers.pinned.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('custom');
    expect(mcp.mcpServers.remote.env).toBeUndefined();
    expect(fs.readFileSync(path.join(sharedDir, '.gemini/config/AGENTS.md'), 'utf8')).toBe('# personal rules\n');
    expect(fs.lstatSync(path.join(sharedDir, '.gemini/config/plugins')).isSymbolicLink()).toBe(true);

    // Turning sharing OFF removes everything Orchestrator put there: app-added allow rules, unchanged managed mcp_config.json,
    // and shared folder symlinks pointing to ~/.gemini, while keeping hooks, owner-edited files, and custom symlinks.
    const customSkillsTarget = tempDir();
    fs.symlinkSync(customSkillsTarget, path.join(sharedDir, '.gemini/config/skills'));
    fs.writeFileSync(path.join(sharedDir, '.gemini/config/AGENTS.md'), '# edited by owner\n');
    const sharedAcc = { ...account('gemini'), id: 'gem-s', name: 'Gemini Shared', configDir: sharedDir };
    setSecondaryGeminiSharing(sharedAcc, home, false);
    expect(JSON.parse(fs.readFileSync(path.join(sharedDir, '.gemini/antigravity-cli/settings.json'), 'utf8')).permissions.allow).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(path.join(sharedDir, '.gemini/antigravity-cli/settings.json'), 'utf8')).permissions.deny).toContain('Bash(rm -rf *)');
    expect(fs.existsSync(path.join(sharedDir, '.gemini/config/mcp_config.json'))).toBe(false); // unchanged managed file removed
    expect(fs.readFileSync(path.join(sharedDir, '.gemini/config/AGENTS.md'), 'utf8')).toBe('# edited by owner\n'); // owner edit kept
    expect(fs.existsSync(path.join(sharedDir, '.gemini/config/plugins'))).toBe(false); // shared link to ~/.gemini removed
    expect(fs.lstatSync(path.join(sharedDir, '.gemini/config/skills')).isSymbolicLink()).toBe(true); // custom link elsewhere kept
    expect(fs.lstatSync(path.join(sharedDir, '.gemini/config/hooks')).isSymbolicLink()).toBe(true); // hooks always kept

    // Turn sharing back ON, then edit mcp_config.json externally -> left alone on next start, Setup warns.
    setSecondaryGeminiSharing(sharedAcc, home, true);
    expect(fs.lstatSync(path.join(sharedDir, '.gemini/config/plugins')).isSymbolicLink()).toBe(true);
    fs.writeFileSync(path.join(sharedDir, '.gemini/config/mcp_config.json'), '{"mcpServers":{"custom":{"command":"x"}}}\n');
    const sharedProbe = await adapter.probe(sharedAcc);
    expect(sharedProbe.securityWarning).toContain('mcp_config.json');
    await start({ account: sharedAcc, permissionMode: 'auto' });
    expect(fs.readFileSync(path.join(sharedDir, '.gemini/config/mcp_config.json'), 'utf8')).toContain('"custom"');

    // 3. Whole-entry hooksAreWeaker checks: enabled: false or shorter timeout counts as weaker; extra hooks/groups/events are fine.
    const primaryHooksRaw = fs.readFileSync(path.join(home, '.gemini/config/hooks.json'), 'utf8');
    const cmd = `unset AGY_CLI_FORCE_FILE_TOKEN_STORAGE; export HOME='${home}'; sh ~/.gemini/config/hooks/guard.sh`;
    // Additions (extra hook, extra group, extra event, reordered keys) -> NOT weaker.
    expect(
      hooksAreWeaker(
        primaryHooksRaw,
        JSON.stringify({
          PreToolUse: [
            {
              matcher: 'Bash',
              hooks: [
                { timeout: 30, command: cmd, type: 'command' },
                { type: 'command', command: 'echo extra' },
              ],
            },
            { matcher: 'Edit', hooks: [{ type: 'command', command: 'echo edit' }] },
          ],
          PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo post' }] }],
        }),
        home,
      ),
    ).toBe(false);
    // Disabled hook (`enabled: false`) -> WEAKER!
    expect(
      hooksAreWeaker(primaryHooksRaw, JSON.stringify({ PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: cmd, timeout: 30, enabled: false }] }] }), home),
    ).toBe(true);
    // Disabled matcher group (`enabled: false`) -> WEAKER!
    expect(
      hooksAreWeaker(primaryHooksRaw, JSON.stringify({ PreToolUse: [{ matcher: 'Bash', enabled: false, hooks: [{ type: 'command', command: cmd, timeout: 30 }] }] }), home),
    ).toBe(true);
    // Shortened timeout -> WEAKER!
    expect(
      hooksAreWeaker(primaryHooksRaw, JSON.stringify({ PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: cmd, timeout: 1 }] }] }), home),
    ).toBe(true);
    // Top-level enabled: false -> WEAKER!
    expect(
      hooksAreWeaker(primaryHooksRaw, JSON.stringify({ enabled: false, PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: cmd, timeout: 30 }] }] }), home),
    ).toBe(true);

    // Disabled hook on disk -> Setup warns AND Auto mode is refused without spawning agy, while manual mode still starts.
    fs.writeFileSync(
      path.join(unsharedDir, '.gemini/config/hooks.json'),
      JSON.stringify({ PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: cmd, timeout: 30, enabled: false }] }] }) + '\n',
    );
    const weakProbe = await adapter.probe(unsharedAcc);
    expect(weakProbe.securityWarning).toContain('weaker');
    const startsBefore = records().filter((r) => r.kind === 'start' && r.args[0] === 'acp').length;
    await expect(start({ account: unsharedAcc, permissionMode: 'auto' })).rejects.toThrow(/Auto mode.*hooks\.json is weaker/);
    expect(records().filter((r) => r.kind === 'start' && r.args[0] === 'acp').length).toBe(startsBefore);
    await expect(start({ account: unsharedAcc, permissionMode: 'manual' })).resolves.toBeTruthy();

    // 4. Validate-all-before-writing & manifest-before-settings:
    // (a) Corrupt primary mcp_config.json on a shared account throws BEFORE writing a new deny rule into settings.json.
    const orderDir = path.join(home, '.gemini-order');
    createGeminiAccountFolder(orderDir, home, true);
    const orderAcc = { ...account('gemini'), id: 'gem-o', name: 'Gemini Order', configDir: orderDir };
    const orderSettingsPath = path.join(orderDir, '.gemini/antigravity-cli/settings.json');
    fs.writeFileSync(
      path.join(home, '.gemini/antigravity-cli/settings.json'),
      JSON.stringify({ permissions: { allow: ['Bash(echo *)'], deny: ['Bash(rm -rf *)', 'Bash(new-rule *)'], ask: ['Bash(git push *)'] } }),
    );
    const origMcpRaw = fs.readFileSync(path.join(home, '.gemini/config/mcp_config.json'), 'utf8');
    fs.writeFileSync(path.join(home, '.gemini/config/mcp_config.json'), '{ broken mcp');
    expect(() => syncSecondaryGeminiConfig(orderAcc, home)).toThrow(/mcp_config\.json/);
    expect(JSON.parse(fs.readFileSync(orderSettingsPath, 'utf8')).permissions.deny).not.toContain('Bash(new-rule *)');
    fs.writeFileSync(path.join(home, '.gemini/config/mcp_config.json'), origMcpRaw);

    // (b) If a later file write fails (make orderDir read-only so writing <orderDir>/.zshenv fails after settings.json),
    // the manifest ALREADY recorded `Bash(new-rule *)` BEFORE settings.json was written, so withdrawing it removes it cleanly!
    fs.rmSync(path.join(orderDir, '.zshenv'));
    fs.chmodSync(orderDir, 0o500);
    try {
      expect(() => syncSecondaryGeminiConfig(orderAcc, home)).toThrow(/\.zshenv/);
    } finally {
      fs.chmodSync(orderDir, 0o700);
    }
    expect(JSON.parse(fs.readFileSync(orderSettingsPath, 'utf8')).permissions.deny).toContain('Bash(new-rule *)');
    fs.writeFileSync(
      path.join(home, '.gemini/antigravity-cli/settings.json'),
      JSON.stringify({ permissions: { allow: ['Bash(echo *)'], deny: ['Bash(rm -rf *)'], ask: ['Bash(git push *)'] } }),
    );
    syncSecondaryGeminiConfig(orderAcc, home);
    expect(JSON.parse(fs.readFileSync(orderSettingsPath, 'utf8')).permissions.deny).not.toContain('Bash(new-rule *)');

    // 5. Unreadable/broken primary OR secondary settings.json -> fails closed, chat does not start.
    fs.writeFileSync(unsharedSettingsPath, '{ broken secondary');
    await expect(start({ account: unsharedAcc, permissionMode: 'manual' })).rejects.toThrow(/cannot read .*settings\.json/i);
    fs.writeFileSync(path.join(home, '.gemini/antigravity-cli/settings.json'), '{ broken primary');
    await expect(start({ account: sharedAcc, permissionMode: 'manual' })).rejects.toThrow(/cannot read .*settings\.json/i);
  });

  it('places shell shim in <account>/.zshenv and harmless git identity in <account>/.gitconfig, strips AGY_CLI_FORCE_FILE_TOKEN_STORAGE, and reports external edits in Setup', async () => {
    const realHome = tempDir();
    const secondHome = path.join(realHome, '.gemini-two');
    const customZdot = tempDir();
    fs.writeFileSync(path.join(realHome, '.zshenv'), 'export FROM_HOME_ZSHENV=yes\n');
    fs.writeFileSync(path.join(customZdot, '.zshenv'), 'export FROM_CUSTOM_ZDOTDIR=yes\n');
    fs.writeFileSync(
      path.join(realHome, '.gitconfig'),
      '[user]\n\tname = Ada Lovelace\n\temail = ada@example.com\n[credential]\n\thelper = top-secret-helper\n',
    );

    createGeminiAccountFolder(secondHome, realHome, false);
    const acc2 = { ...account('gemini'), id: 'gem-2', name: 'Gemini Two', configDir: secondHome };

    // 1. Outside sandbox: geminiEnv sets AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true; zsh reads <account>/.zshenv,
    // restores HOME, unsets ZDOTDIR, ORCHESTRATOR_* and AGY_CLI_FORCE_FILE_TOKEN_STORAGE, and bash below inherits both.
    const env1 = geminiEnv(acc2, realHome, { forChat: true, baseEnv: { PATH: process.env.PATH } });
    expect(env1.HOME).toBe(secondHome);
    expect(env1.ZDOTDIR).toBe(secondHome);
    expect(env1.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('true');
    expect(env1.BASH_ENV).toBeUndefined();
    expect(env1.GIT_CONFIG_GLOBAL).toBeUndefined();
    expect(env1.SHLVL).toBeUndefined();
    const envPrimary = geminiEnv({ configDir: null }, realHome, { forChat: true, baseEnv: { PATH: process.env.PATH } });
    expect(envPrimary.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBeUndefined();
    const zshOut1 = execFileSync(
      '/bin/zsh',
      [
        '-c',
        'printf "%s|%s|%s|%s|%s|%s" "$HOME" "${ZDOTDIR:-UNSET}" "${FROM_HOME_ZSHENV:-}" "${ORCHESTRATOR_REAL_HOME:-UNSET}" "${AGY_CLI_FORCE_FILE_TOKEN_STORAGE:-UNSET}" "$(/bin/bash -c \'printf "%s:%s" "$HOME" "${AGY_CLI_FORCE_FILE_TOKEN_STORAGE:-UNSET}"\')"',
      ],
      { env: env1, encoding: 'utf8' },
    );
    expect(zshOut1).toBe(`${realHome}|UNSET|yes|UNSET|UNSET|${realHome}:UNSET`);

    // 2. Custom ZDOTDIR set: restored and its .zshenv sourced.
    const env2 = geminiEnv(acc2, realHome, { forChat: true, baseEnv: { PATH: process.env.PATH, ZDOTDIR: customZdot } });
    const zshOut2 = execFileSync(
      '/bin/zsh',
      ['-c', 'printf "%s|%s|%s" "$HOME" "$ZDOTDIR" "${FROM_CUSTOM_ZDOTDIR:-}"'],
      { env: env2, encoding: 'utf8' },
    );
    expect(zshOut2).toBe(`${realHome}|${customZdot}|yes`);

    // 3. Inside --sandbox (where <account>/.zshenv is unreadable so HOME stays <account>): git reads <account>/.gitconfig with safe identity and NO credential.helper.
    const gitOut = execFileSync(
      '/bin/zsh',
      ['-f', '-c', 'printf "%s|%s|%s" "$(git config --global user.name)" "$(git config --global user.email)" "$(git config --global credential.helper || true)"'],
      { cwd: secondHome, env: { PATH: process.env.PATH, HOME: secondHome }, encoding: 'utf8' },
    );
    expect(gitOut).toBe('Ada Lovelace|ada@example.com|');

    // 4. Externally edited .zshenv or .gitconfig is left alone and flagged in Setup.
    fs.writeFileSync(path.join(secondHome, '.zshenv'), '# custom user zshenv\n');
    fs.writeFileSync(path.join(secondHome, '.gitconfig'), '[user]\n\tname = Custom\n');
    const { adapter } = setup({ loginStatus: 'Signed in as two@example.com (Google OAuth).' }, { home: realHome });
    const probed = await adapter.probe(acc2);
    expect(probed.securityWarning).toContain('.zshenv');
    expect(probed.securityWarning).toContain('.gitconfig');
    syncSecondaryGeminiConfig(acc2, realHome);
    expect(fs.readFileSync(path.join(secondHome, '.zshenv'), 'utf8')).toBe('# custom user zshenv\n');
    expect(fs.readFileSync(path.join(secondHome, '.gitconfig'), 'utf8')).toBe('[user]\n\tname = Custom\n');
  });

  it('fills empty unrecorded managed files without false warnings, and treats an unreadable manifest as do-not-share with a Setup warning', async () => {
    const home = tempDir();
    fs.mkdirSync(path.join(home, '.gemini/antigravity-cli'), { recursive: true });
    fs.mkdirSync(path.join(home, '.gemini/config'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.gemini/antigravity-cli/settings.json'),
      JSON.stringify({ permissions: { allow: ['Bash(echo *)'], deny: ['Bash(rm -rf *)'] }, enableTerminalSandbox: true }),
    );
    fs.writeFileSync(
      path.join(home, '.gemini/config/hooks.json'),
      JSON.stringify({ PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hook' }] }] }),
    );
    fs.writeFileSync(
      path.join(home, '.gemini/config/mcp_config.json'),
      JSON.stringify({ mcpServers: { srv: { command: 'node', args: ['s.js'] } } }),
    );
    fs.writeFileSync(path.join(home, '.gemini/config/AGENTS.md'), '# rules\n');
    fs.writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = Ada\n');

    // 1. A discovered folder with NO manifest defaults to NOT shared (protections + empty hooks.json still apply);
    // once sharing is enabled, empty unrecorded files left by `agy login` are filled without false warnings.
    const freshDir = path.join(home, '.gemini-fresh');
    fs.mkdirSync(path.join(freshDir, '.gemini/config'), { recursive: true });
    fs.mkdirSync(path.join(freshDir, '.gemini/antigravity-cli'), { recursive: true });
    fs.writeFileSync(path.join(freshDir, '.gemini/config/mcp_config.json'), '');
    fs.writeFileSync(path.join(freshDir, '.gemini/config/hooks.json'), '{}\n');
    fs.writeFileSync(path.join(freshDir, '.gemini/config/AGENTS.md'), '   \n');
    fs.writeFileSync(path.join(freshDir, '.gitconfig'), '');

    const freshAcc = { ...account('gemini'), id: 'gem-f', name: 'Gemini Fresh', configDir: freshDir };
    const { adapter } = setup({ loginStatus: 'Signed in as f@example.com (Google OAuth).' }, { home });

    // Missing manifest -> shareSettings is false, no false warning.
    const freshProbe0 = await adapter.probe(freshAcc);
    expect(freshProbe0.shareSettings).toBe(false);
    expect(freshProbe0.securityWarning).toBeUndefined();
    const unsharedSync = syncSecondaryGeminiConfig(freshAcc, home);
    expect(unsharedSync.shareSettings).toBe(false);
    expect(unsharedSync.warnings).toEqual([]);
    expect(JSON.parse(fs.readFileSync(path.join(freshDir, '.gemini/antigravity-cli/settings.json'), 'utf8')).permissions.allow).toBeUndefined();
    expect(fs.readFileSync(path.join(freshDir, '.gemini/config/mcp_config.json'), 'utf8')).toBe(''); // still unshared

    // Enable sharing via Edit: empty unrecorded mcp_config.json, AGENTS.md, hooks.json and .gitconfig are all filled with no warnings.
    const synced = setSecondaryGeminiSharing(freshAcc, home, true);
    expect(synced.shareSettings).toBe(true);
    expect(synced.warnings).toEqual([]);
    expect(synced.hooksWeaker).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(freshDir, '.gemini/config/mcp_config.json'), 'utf8')).mcpServers.srv.env.HOME).toBe(home);
    expect(JSON.parse(fs.readFileSync(path.join(freshDir, '.gemini/config/hooks.json'), 'utf8')).PreToolUse[0].hooks[0].command).toBe(
      `unset AGY_CLI_FORCE_FILE_TOKEN_STORAGE; export HOME='${home}'; echo hook`,
    );
    expect(fs.readFileSync(path.join(freshDir, '.gemini/config/AGENTS.md'), 'utf8')).toBe('# rules\n');
    expect(fs.readFileSync(path.join(freshDir, '.gitconfig'), 'utf8')).toContain('Ada');

    // Once recorded, wiping hooks.json back to `{}` IS caught as weaker (never silently refilled).
    fs.writeFileSync(path.join(freshDir, '.gemini/config/hooks.json'), '{}\n');
    expect(syncSecondaryGeminiConfig(freshAcc, home).hooksWeaker).toBe(true);

    // 2. Existing folder added with shareSettings = false records the choice in the manifest so next start does NOT share allow rules or MCP/AGENTS.
    const existDir = path.join(home, '.gemini-exist');
    fs.mkdirSync(path.join(existDir, '.gemini/antigravity-cli'), { recursive: true });
    fs.writeFileSync(path.join(existDir, '.gemini/antigravity-cli/settings.json'), '{"theme":"dark"}');
    createGeminiAccountFolder(existDir, home, false);
    const existAcc = { ...account('gemini'), id: 'gem-e', name: 'Gemini Exist', configDir: existDir };
    const existSync = syncSecondaryGeminiConfig(existAcc, home);
    expect(existSync.shareSettings).toBe(false);
    const existSettings = JSON.parse(fs.readFileSync(path.join(existDir, '.gemini/antigravity-cli/settings.json'), 'utf8'));
    expect(existSettings.permissions.deny).toEqual(['Bash(rm -rf *)']);
    expect(existSettings.permissions.allow).toBeUndefined();
    expect(existSettings.theme).toBe('dark');
    expect(fs.existsSync(path.join(existDir, '.gemini/config/mcp_config.json'))).toBe(false);
    expect(fs.existsSync(path.join(existDir, '.gemini/config/AGENTS.md'))).toBe(false);

    // 3. Corrupt/unreadable manifest counts as do-not-share (never defaults to share) and warns in Setup without overwriting the manifest.
    const corruptDir = path.join(home, '.gemini-corrupt');
    fs.mkdirSync(path.join(corruptDir, '.gemini/config'), { recursive: true });
    fs.mkdirSync(path.join(corruptDir, '.gemini/antigravity-cli'), { recursive: true });
    fs.writeFileSync(path.join(corruptDir, '.gemini/config/.orchestrator-managed.json'), '{ corrupt');
    const corruptAcc = { ...account('gemini'), id: 'gem-c', name: 'Gemini Corrupt', configDir: corruptDir };
    const corruptProbe = await adapter.probe(corruptAcc);
    expect(corruptProbe.securityWarning).toContain('sharing with ~/.gemini is off');
    const corruptSync = syncSecondaryGeminiConfig(corruptAcc, home);
    expect(corruptSync.shareSettings).toBe(false);
    const corruptSettings = JSON.parse(fs.readFileSync(path.join(corruptDir, '.gemini/antigravity-cli/settings.json'), 'utf8'));
    expect(corruptSettings.permissions.deny).toEqual(['Bash(rm -rf *)']);
    expect(corruptSettings.permissions.allow).toBeUndefined();
    expect(fs.existsSync(path.join(corruptDir, '.gemini/config/mcp_config.json'))).toBe(false);
    expect(fs.existsSync(path.join(corruptDir, '.gemini/config/AGENTS.md'))).toBe(false);
    expect(fs.readFileSync(path.join(corruptDir, '.gemini/config/.orchestrator-managed.json'), 'utf8')).toBe('{ corrupt');
  });

  it('copies a Gemini SQLite conversation with WAL consistently without modifying the source or overwriting existing files', async () => {
    const srcHome = tempDir();
    const dstHome = tempDir();
    const convDir = path.join(srcHome, '.gemini/antigravity-cli/conversations');
    const brainDir = path.join(srcHome, '.gemini/antigravity-cli/brain/conv-1/.system_generated/logs');
    fs.mkdirSync(convDir, { recursive: true });
    fs.mkdirSync(brainDir, { recursive: true });
    fs.writeFileSync(path.join(brainDir, 'transcript_full.jsonl'), '{"type":"USER_INPUT","content":"hello"}\n');

    const srcDb = path.join(convDir, 'conv-1.db');
    const db = new DatabaseSync(srcDb);
    db.exec("PRAGMA journal_mode = WAL; CREATE TABLE msgs (id INTEGER PRIMARY KEY, body TEXT); INSERT INTO msgs VALUES (1, 'from-wal');");
    // Keep WAL uncheckpointed while copying!
    const copied = prepareGeminiCopy({ srcHome, dstHome, sessionId: 'conv-1' });
    db.close();

    expect(copied).not.toBeNull();
    const verify = new DatabaseSync(copied!.copiedDbPath, { readOnly: true });
    expect(verify.prepare('SELECT body FROM msgs').all()).toEqual([{ body: 'from-wal' }]);
    verify.close();
    expect(fs.readFileSync(path.join(copied!.copiedBrainPath!, '.system_generated/logs/transcript_full.jsonl'), 'utf8')).toContain('hello');

    // Never overwrites an existing file on a second copy.
    expect(prepareGeminiCopy({ srcHome, dstHome, sessionId: 'conv-1' })).toBeNull();

    // Copying a closed DB (no -wal/-shm present) goes through staging and NEVER creates -wal or -shm in the source folder.
    const cleanSrc = tempDir();
    const cleanDst = tempDir();
    const cleanConvDir = path.join(cleanSrc, '.gemini/antigravity-cli/conversations');
    fs.mkdirSync(cleanConvDir, { recursive: true });
    const cleanDbPath = path.join(cleanConvDir, 'conv-clean.db');
    const cleanDb = new DatabaseSync(cleanDbPath);
    cleanDb.exec("PRAGMA journal_mode = WAL; CREATE TABLE msgs (id INTEGER PRIMARY KEY, body TEXT); INSERT INTO msgs VALUES (1, 'clean');");
    cleanDb.close();
    const beforeFiles = fs.readdirSync(cleanConvDir).sort();
    expect(beforeFiles).toEqual(['conv-clean.db']);
    const cleanCopied = prepareGeminiCopy({ srcHome: cleanSrc, dstHome: cleanDst, sessionId: 'conv-clean' });
    expect(cleanCopied).not.toBeNull();
    expect(fs.readdirSync(cleanConvDir).sort()).toEqual(beforeFiles);
    const verifyClean = new DatabaseSync(cleanCopied!.copiedDbPath, { readOnly: true });
    expect(verifyClean.prepare('SELECT body FROM msgs').all()).toEqual([{ body: 'clean' }]);
    verifyClean.close();
  });

  it('reads who waits for the user in the list of agy, and leaves no trace there; what it cannot read there it does not know', () => {
    const home = tempDir();
    const cli = path.join(home, '.gemini/antigravity-cli');
    fs.mkdirSync(cli, { recursive: true });
    const { adapter } = setup({}, { home });
    const waits = (...ids: string[]) => [...adapter.waitForUser!(account('gemini'), ids)];
    expect(waits('a')).toEqual([]);
    const file = path.join(cli, 'conversation_summaries.db');
    let agy = new DatabaseSync(file);
    agy.exec("PRAGMA journal_mode = WAL; CREATE TABLE conversation_summaries (conversation_id text PRIMARY KEY, title text); INSERT INTO conversation_summaries VALUES ('a', 'x'), ('b', 'x');");
    expect(waits('a')).toEqual([]); // an older agy
    agy.exec("ALTER TABLE conversation_summaries ADD COLUMN has_waiting_steps NUMERIC NOT NULL DEFAULT 0; UPDATE conversation_summaries SET has_waiting_steps = 1 WHERE conversation_id = 'b';");
    const traces = () => fs.readdirSync(cli).map((f) => [f, fs.statSync(path.join(cli, f)).size, fs.statSync(path.join(cli, f)).mtimeMs]);
    const open = traces();
    expect(open).toHaveLength(3); // with -wal and -shm
    expect(waits('a', 'b', 'c')).toEqual(['b']);
    expect(traces()).toEqual(open);
    agy.close();
    const shut = traces();
    expect(shut).toHaveLength(1);
    expect(waits('a', 'b')).toEqual(['b']);
    expect(traces()).toEqual(shut);
    agy = new DatabaseSync(file);
    agy.exec('DROP TABLE conversation_summaries');
    expect(waits('b')).toEqual([]);
    agy.close();
  });

  it('undoes a copy to the byte wherever the engine died in it, and in the undo itself', async () => {
    const sessionId = 'conv-1';
    const files = ['conversations/conv-1.db', 'conversations/conv-1.db-wal', 'conversations/conv-1.db-shm', 'brain/conv-1/log'];
    // A conversation whose newest row stands only in its -wal, as an agy that was killed leaves it.
    const conversation = (row: string) => {
      const [live, home] = [tempDir(), tempDir()];
      const cli = path.join(home, '.gemini/antigravity-cli');
      for (const dir of ['conversations', 'brain/conv-1']) fs.mkdirSync(path.join(cli, dir), { recursive: true });
      const db = new DatabaseSync(path.join(live, 'conv-1.db'));
      db.exec(`PRAGMA journal_mode = WAL; CREATE TABLE t (x); PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO t VALUES ('${row}');`);
      for (const f of fs.readdirSync(live)) fs.copyFileSync(path.join(live, f), path.join(cli, 'conversations', f));
      db.close();
      fs.writeFileSync(path.join(cli, 'brain/conv-1/log'), row);
      return home;
    };
    const [srcHome, older] = [conversation('newer'), conversation('older')];
    const read = (home: string) => files.map((f) => fs.readFileSync(path.join(home, '.gemini/antigravity-cli', f), 'base64'));
    vi.stubEnv('TMPDIR', tempDir()); // what a run that dies leaves there
    // From its n-th step on it changes no file any more. True: it ended before that.
    const diesAt = (n: number, run: () => void): boolean => {
      let step = 0;
      const spies = (['renameSync', 'linkSync', 'rmSync'] as const).map((name) => {
        const real = fs[name] as (...args: unknown[]) => void;
        return vi.spyOn(fs, name).mockImplementation((...args: unknown[]) => {
          if (step++ >= n) throw new Error('killed');
          real(...args);
        });
      });
      try {
        run();
      } catch {
        // as the engine: it is gone
      } finally {
        for (const s of spies) s.mockRestore();
      }
      return step <= n;
    };
    for (let copy = 0, copied = false; !copied; copy++) {
      for (let undo = 0, undone = false; !undone; undo++) {
        const dstHome = tempDir();
        fs.cpSync(older, dstHome, { recursive: true });
        const plan = planGeminiCopy({ srcHome, dstHome, sessionId, replaceIfMatches: fingerprintGeminiSession(older, sessionId) })!;
        copied = diesAt(copy, () => executeGeminiCopy(plan));
        undone = diesAt(undo, () => undoGeminiPlan(plan));
        undoGeminiPlan(plan);
        expect(read(dstHome), `died at step ${copy} of the copy and ${undo} of the undo`).toEqual(read(older));
      }
    }
    vi.unstubAllEnvs();
  });

  it('detects Gemini chats open elsewhere via presence/<id>.lock (held vs released, own PID excluded) and falls back to recent writes', async () => {
    const home = tempDir();
    const cliDir = path.join(home, '.gemini/antigravity-cli');
    const presenceDir = path.join(cliDir, 'presence');
    const brain = path.join(cliDir, 'brain');
    fs.mkdirSync(presenceDir, { recursive: true });
    const heldLock = path.join(presenceDir, 'held-1.lock');
    const staleLock = path.join(presenceDir, 'stale-1.lock');
    fs.writeFileSync(heldLock, '');
    fs.writeFileSync(staleLock, '');
    // Write fresh transcript logs for both locked and stale sessions to prove an unlocked .lock file
    // gives an immediate false (not kept read-only by recent writes).
    for (const sid of ['held-1', 'stale-1', 'nolock-recent', 'nolock-old']) {
      const f = logOf(brain, sid);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, JSON.stringify({ type: 'USER_INPUT', content: sid }) + '\n');
    }
    const oldTime = new Date(Date.now() - 10 * 60_000);
    fs.utimesSync(logOf(brain, 'nolock-old'), oldTime, oldTime);

    // Spawn a real process that keeps held-1.lock open until told to exit.
    const holder = spawn(process.execPath, [
      '-e',
      `const fs=require('node:fs'); const fd=fs.openSync(${JSON.stringify(heldLock)}, 'r'); process.stdout.write('READY\\n'); process.stdin.resume(); process.stdin.on('end', () => { fs.closeSync(fd); process.exit(0); });`,
    ]);
    await new Promise<void>((resolve, reject) => {
      holder.once('error', reject);
      holder.stdout.on('data', (d) => {
        if (String(d).includes('READY')) resolve();
      });
    });

    const acc = account('gemini');
    try {
      const { adapter } = setup(
        {
          sessions: [
            { sessionId: 'held-1', cwd: home, title: 'Held', updatedAt: '2026-12-20T10:00:00Z' },
            { sessionId: 'stale-1', cwd: home, title: 'Stale', updatedAt: '2026-12-20T09:00:00Z' },
            { sessionId: 'nolock-recent', cwd: home, title: 'No lock recent', updatedAt: '2026-12-20T08:00:00Z' },
            { sessionId: 'nolock-old', cwd: home, title: 'No lock old', updatedAt: '2026-12-20T07:00:00Z' },
          ],
        },
        { home },
      );

      const listed = await adapter.listExisting(acc);
      const byId = Object.fromEntries(listed.map((c) => [c.sessionId, c.openElsewhere]));
      expect(byId).toEqual({
        'held-1': true,
        'stale-1': false,
        'nolock-recent': true,
        'nolock-old': false,
      });

      // A look may answer from the last one, but sees the holder go at once.
      expect([...(await adapter.openElsewhereIds!(acc, ['held-1', 'stale-1'], { look: true }))]).toEqual(['held-1']);
      expect([...(await adapter.openElsewhereIds!(acc, ['held-1', 'stale-1'], { look: true }))]).toEqual(['held-1']);
      // What the app itself wrote is no sign of somebody else.
      expect([...(await adapter.openElsewhereIds!(acc, ['nolock-recent'], { ownUntil: new Map([['nolock-recent', Date.now()]]) }))]).toEqual([]);

      // Nor is a copy that it made, unless a process has it open.
      const copied = new Map(['held-1', 'nolock-recent'].map((id) => [id, geminiFilesSign(acc, home, id)]));
      expect([...(await adapter.openElsewhereIds!(acc, ['held-1', 'nolock-recent'], { copied }))]).toEqual(['held-1']);

      // A look over all processes finds the conversation of that one, without agy's own list. Of one that runs a prompt only when it is asked for.
      const proc = { pid: holder.pid!, ppid: 1, tty: 'ttys001', startedAt: (await processStart(holder.pid!))!, command: '/opt/bin/agy --model x' };
      const find = (command = proc.command) => adapter.openSessions!([acc], [{ ...proc, command }]);
      const open = { pid: holder.pid, sessionId: 'held-1', accountId: acc.id, cwd: fs.realpathSync(process.cwd()), where: 'terminal', headless: false };
      expect(await find()).toMatchObject([open]);
      expect(await find()).toMatchObject([open]);
      expect(await find('agy -r held-1 -p go')).toEqual([]);
      expect(await adapter.openSessions!([acc], [{ ...proc, tty: null, command: 'agy -r held-1 -p go' }], () => true)).toMatchObject([{ ...open, where: 'other_app', headless: true }]);
      expect(await find('agy server')).toEqual([]);
      const [found] = await find();
      expect(await adapter.describeSession!(acc, { ...found!, sessionId: 'held-1' })).toMatchObject({ sessionId: 'held-1', title: 'held-1', openElsewhere: true });

      // Orchestrator's own agy PID is never reported as open elsewhere.
      ownGeminiPids.add(holder.pid!);
      try {
        expect(await find()).toEqual([]);
        expect([...(await adapter.openElsewhereIds!(acc, ['held-1', 'stale-1']))]).toEqual([]);
      } finally {
        ownGeminiPids.delete(holder.pid!);
      }

      // Release the lock by exiting the holder process: 0-byte .lock file stays, openElsewhere flips false immediately.
      holder.stdin.end();
      await new Promise<void>((resolve) => holder.once('exit', () => resolve()));
      expect(fs.existsSync(heldLock)).toBe(true);
      expect([...(await adapter.openElsewhereIds!(acc, ['held-1', 'stale-1'], { look: true }))]).toEqual([]);
      expect([...(await adapter.openElsewhereIds!(acc, ['held-1', 'stale-1']))]).toEqual([]);

      // When lsof cannot run, falls back to recent writes on the session's files.
      const fallback = await geminiOpenElsewhereIds(acc, home, ['held-1', 'nolock-old'], { lsofCommand: '/nonexistent/lsof' });
      expect([...fallback]).toEqual(['held-1']);
    } finally {
      if (holder.exitCode === null) holder.kill();
    }
  });

  it('starts lsof at a look only when a session changed or something runs that could hold one', async () => {
    const [home, bin] = [tempDir(), tempDir()];
    const cli = path.join(home, '.gemini/antigravity-cli');
    for (const d of ['presence', 'brain']) fs.mkdirSync(path.join(cli, d), { recursive: true });
    const lock = (id: string) => path.join(cli, 'presence', `${id}.lock`);
    for (const id of ['one', 'two']) fs.writeFileSync(lock(id), '');
    // Both programs count their runs and say what stands in their file; pgrep the processes there whose name has the pattern
    // in it, with the first 15 letters of it, as the real one does.
    const says = { lsof: 'cat', pgrep: `for pattern; do :; done; while read -r pid name; do echo "$name" | grep -Eqi -- "$pattern" && echo "$pid $(printf %.15s "$name")"; done; exit 0` };
    const [lsofCommand, pgrepCommand] = (['lsof', 'pgrep'] as const).map((name) => {
      const file = path.join(bin, name);
      fs.writeFileSync(`${file}.says`, '');
      fs.writeFileSync(file, `#!/bin/sh\necho >> '${file}.runs'\nexec < '${file}.says'\n${says[name]}\n`, { mode: 0o755 });
      return file;
    }) as [string, string];
    const lsofs = () => (fs.existsSync(`${lsofCommand}.runs`) ? fs.readFileSync(`${lsofCommand}.runs`, 'utf8').length : 0);
    const acc = account('gemini');
    const opts = { lsofCommand, pgrepCommand, ownPids: new Set<number>() };
    let signs: string[] | null = [];
    // A look every two seconds.
    const looks = async (seconds: number) => {
      let open: string[] = [];
      for (let s = 0; s < seconds; s += 2) {
        vi.setSystemTime(Date.now() + 2_000);
        signs = await geminiOpenSigns([acc], home, null, opts);
        open = [...(await geminiOpenElsewhereIds(acc, home, ['one', 'two'], { ...opts, look: true }))];
      }
      return open;
    };
    const runs = (name: string) => fs.writeFileSync(`${pgrepCommand}.says`, `${child.pid} ${name}\n`);
    const holds = (id: string) => fs.writeFileSync(`${lsofCommand}.says`, `p${child.pid}\0\nf9\0n${lock(id)}\0\n`);
    vi.useFakeTimers({ toFake: ['Date'] });
    const child = spawn('sleep', ['60']);
    try {
      expect(await looks(60)).toEqual([]);
      expect(lsofs()).toBe(1);

      // A program with another name that could hold one, and does so without a change of any file.
      runs('Language_server_macos_arm');
      await looks(2);
      expect(signs).not.toContain(String(child.pid)); // it is no agy: nothing for the finder
      holds('one');
      expect(await looks(16)).toEqual(['one']);

      // An agy that starts brings a question at once.
      fs.writeFileSync(`${lsofCommand}.says`, '');
      fs.writeFileSync(`${pgrepCommand}.says`, '');
      await looks(60);
      const before = lsofs();
      runs('agy');
      holds('two');
      expect(await looks(2)).toEqual(['two']);
      expect(signs).toContain(String(child.pid));
      expect(lsofs()).toBe(before + 1);

      // Before a turn it is always asked anew.
      for (let i = 0; i < 2; i++) await geminiOpenElsewhereIds(acc, home, ['two'], opts);
      expect(lsofs()).toBe(before + 3);

      // agy under another name on disk, and the real pgrep.
      runs('agy-of-a-very-long-name');
      expect(await geminiOpenSigns([acc], home, '/bin/agy-of-a-very-long-name', opts)).toContain(String(child.pid));
      runs('AGY');
      expect(await geminiOpenSigns([acc], home, null, opts)).toContain(String(child.pid));
      expect(await geminiOpenSigns([acc], home, '/bin/sleep', { ownPids: new Set() })).toContain(String(child.pid));
    } finally {
      vi.useRealTimers();
      child.kill('SIGKILL');
    }
  });

  it('finds the conversation of an agy -p at the next look, without lsof at every look before it', async () => {
    const [home, bin] = [tempDir(), tempDir()];
    const presence = path.join(home, '.gemini/antigravity-cli/presence');
    fs.mkdirSync(presence, { recursive: true });
    const lock = (id: string) => path.join(presence, `${id}.lock`);
    fs.writeFileSync(lock('old'), '');
    const lsofCommand = path.join(bin, 'lsof'); // says what stands in its file, and counts its runs
    fs.writeFileSync(lsofCommand, `#!/bin/sh\necho >> '${bin}/runs'\ncat '${bin}/says'\n`, { mode: 0o755 });
    const holds = (id: string | null) => fs.writeFileSync(path.join(bin, 'says'), `p${child.pid}\0\nfcwd\0n${home}\0\n${id ? `f9\0n${lock(id)}\0\n` : ''}`);
    const lsofs = () => fs.readFileSync(path.join(bin, 'runs'), 'utf8').length;
    const child = spawn('sleep', ['60']);
    vi.useFakeTimers({ toFake: ['Date'] });
    const starts = (command: string) => ({ pid: child.pid!, ppid: 1, tty: null, startedAt: new Date().toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) (\S+) GMT$/, '$1 $3 $2 $5 $4'), command });
    // A look every second. The last one counts.
    const looks = async (seconds: number, p: ReturnType<typeof starts>) => {
      let found: (string | null)[] = [];
      for (let s = 0; s < seconds; s++) {
        vi.setSystemTime(Date.now() + 1_000);
        found = (await geminiOpenSessions([account('gemini')], home, [p], { lsofCommand, ownPids: new Set() }, () => true)).map((x) => x.sessionId);
      }
      return found;
    };
    try {
      const asks = starts('agy --model x -p go');
      holds(null);
      expect(await looks(20, asks)).toEqual([null]);
      expect(lsofs()).toBeLessThan(10);
      // It begins its conversation: a new presence file.
      fs.writeFileSync(lock('new'), '');
      holds('new');
      expect(await looks(1, asks)).toEqual(['new']);

      // One that goes on with a conversation opens the file that is there, for a second or two: no file changes.
      for (const command of ['agy -r old -p go', 'agy -p go --conversation=old', 'agy -cp go']) {
        vi.setSystemTime(Date.now() + 60_000);
        const goesOn = starts(command);
        holds(null);
        expect(await looks(3, goesOn)).toEqual([null]);
        holds('old');
        expect(await looks(1, goesOn)).toEqual(['old']);
      }
    } finally {
      vi.useRealTimers();
      child.kill('SIGKILL');
    }
  });

  it('toggles Gemini settings and tools independently while keeping safety blocks, sandbox and hooks always on', () => {
    const home = tempDir();
    const pGem = path.join(home, '.gemini');
    fs.mkdirSync(path.join(pGem, 'config', 'hooks'), { recursive: true });
    fs.mkdirSync(path.join(pGem, 'config', 'rules'), { recursive: true });
    fs.mkdirSync(path.join(pGem, 'config', 'skills'), { recursive: true });
    fs.mkdirSync(path.join(pGem, 'antigravity-cli', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(pGem, 'config', 'hooks.json'), JSON.stringify({ PreToolUse: [{ command: 'echo guard' }] }, null, 2));
    fs.writeFileSync(path.join(pGem, 'config', 'AGENTS.md'), '# Main rules\n');
    fs.writeFileSync(path.join(pGem, 'config', 'mcp_config.json'), JSON.stringify({ mcpServers: { s1: { command: 'node', args: ['x.js'] } } }, null, 2));
    fs.writeFileSync(
      path.join(pGem, 'antigravity-cli', 'settings.json'),
      JSON.stringify({
        permissions: { deny: ['Bash(rm -rf *)'], ask: ['Bash(git push *)'], allow: ['read_file(*)'] },
        enableTerminalSandbox: true,
        allowNonWorkspaceAccess: false,
      }),
    );

    // 1. Settings ON, Tools OFF
    const secDir = path.join(home, '.gemini-split');
    createGeminiAccountFolder(secDir, home, { settings: true, tools: false });
    const secAcc = { ...account('gemini'), id: 'gem-split', name: 'Gemini Split', configDir: secDir };
    const s1 = JSON.parse(fs.readFileSync(path.join(secDir, '.gemini/antigravity-cli/settings.json'), 'utf8'));
    expect(s1.permissions.deny).toEqual(['Bash(rm -rf *)']);
    expect(s1.permissions.ask).toEqual(['Bash(git push *)']);
    expect(s1.permissions.allow).toEqual(['read_file(*)']);
    expect(s1.enableTerminalSandbox).toBe(true);
    expect(s1.allowNonWorkspaceAccess).toBe(false);
    expect(fs.existsSync(path.join(secDir, '.gemini/config/hooks.json'))).toBe(true);
    expect(fs.lstatSync(path.join(secDir, '.gemini/config/hooks')).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(secDir, '.gemini/config/AGENTS.md'))).toBe(true);
    expect(fs.lstatSync(path.join(secDir, '.gemini/config/rules')).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(secDir, '.gemini/config/mcp_config.json'))).toBe(false);
    expect(fs.existsSync(path.join(secDir, '.gemini/config/skills'))).toBe(false);
    expect(fs.existsSync(path.join(secDir, '.gemini/antigravity-cli/workflows'))).toBe(false);

    // 2. Flip to Settings OFF, Tools ON
    const flipped = setSecondaryGeminiSharing(secAcc, home, { settings: false, tools: true });
    expect(flipped.shareRules).toBe(false);
    expect(flipped.shareTools).toBe(true);
    const s2 = JSON.parse(fs.readFileSync(path.join(secDir, '.gemini/antigravity-cli/settings.json'), 'utf8'));
    expect(s2.permissions.deny).toEqual(['Bash(rm -rf *)']);
    expect(s2.permissions.ask).toEqual(['Bash(git push *)']);
    expect(s2.permissions.allow).toBeUndefined();
    expect(s2.enableTerminalSandbox).toBe(true);
    expect(s2.allowNonWorkspaceAccess).toBe(false);
    expect(fs.existsSync(path.join(secDir, '.gemini/config/hooks.json'))).toBe(true);
    expect(fs.existsSync(path.join(secDir, '.gemini/config/AGENTS.md'))).toBe(false);
    expect(fs.existsSync(path.join(secDir, '.gemini/config/rules'))).toBe(false);
    expect(fs.existsSync(path.join(secDir, '.gemini/config/mcp_config.json'))).toBe(true);
    expect(fs.lstatSync(path.join(secDir, '.gemini/config/skills')).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(path.join(secDir, '.gemini/antigravity-cli/workflows')).isSymbolicLink()).toBe(true);
  });
});

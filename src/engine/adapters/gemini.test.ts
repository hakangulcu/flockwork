import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createGeminiAdapter, type GeminiAdapterOptions } from './gemini.js';
import { geminiSubagentIds, logOf, readGeminiTranscript } from './gemini-log.js';
import { FAKE_AGY, account, imageSaver, recorder, scenario, tempDir } from './__fixtures__/harness.js';
import type { ChatProcess, ChatProcessEvent, StartOptions } from './types.js';
import { git, makeRepo } from '../../../test/engine/harness.js';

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
  return { adapter, start, records: sc.records, requests, dir, images };
}

// The id of the latest permission request a chat reported.
const askedId = (events: ChatProcessEvent[]): string => {
  const asked = events.filter((e) => e.type === 'item' && e.item.type === 'permission_request').at(-1);
  if (asked?.type !== 'item' || asked.item.type !== 'permission_request') throw new Error('no permission request');
  return asked.item.requestId;
};
let firstProcessId = '';

describe('gemini adapter', () => {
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
      { type: 'item', item: { type: 'permission_request', requestId, tool: 'run_command', input: { CommandLine: 'ls' } } },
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
          { update: { sessionUpdate: 'tool_call', toolCallId: 'w1', title: 'Write new.txt', name: 'write_to_file', kind: 'edit', status: 'pending', content: [{ type: 'diff', path: '/r/new.txt', oldText: null, newText: 'one\n' }] } },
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
          ask('w1', 'write_to_file', 'other'),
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
    expect(refused.map((t) => /^Refused (\S+): this chat reads only/.exec(t)?.[1])).toEqual(['edit_file', 'write_to_file', 'mcp__filesystem__write_file', 'switch_mode']);
    expect(events.some((e) => e.type === 'state' && e.state === 'needs_permission')).toBe(false);
    // agy's own answer to a refusal says no reason: the app says it once, inside the turn.
    expect(requests('session/prompt').map((p) => p.prompt[0].text)).toEqual(['Look around', expect.stringMatching(/^\[From the app\] Refused edit_file: this chat reads only.*Go on without it/)]);
    expect(events.filter((e) => e.type === 'turn_end')).toEqual([expect.objectContaining({ resultText: 'Report' })]);
  });

  it('keeps what a reading chat wrote before and after a refused tool, as the app\'s sentence makes it go on', async () => {
    const say = (messageId: string, text: string) => ({ update: { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } } });
    const { start } = setup({
      turns: [
        [
          say('m1', 'The report: 42 findings.'),
          { update: { sessionUpdate: 'tool_call', toolCallId: 'w1', name: 'write_to_file', title: 'Write', kind: 'edit', status: 'pending', rawInput: {} } },
          { permission: { toolCallId: 'w1', title: 'Write', name: 'write_to_file', kind: 'edit', rawInput: {} } },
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
    const results = events.flatMap((e) => (e.type === 'item' && e.item.type === 'tool_result' ? [[e.item.callId, e.item.ok]] : []));
    expect(results).toEqual([
      ['s1', false],
      ['s2', false],
      ['s3', true],
    ]);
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
    const { start, requests } = setup({ turns: [[call('s1'), { hold: true }], [call('s2'), { hold: true }], [{ hold: true }]] });
    const chat = await start({ permissionMode: 'auto' });
    const { events, waitFor } = recorder(chat);
    const calls = () => events.filter((e) => e.type === 'item' && e.item.type === 'tool_call').length;
    chat.prompt('First');
    await waitFor(() => calls() === 1);
    chat.sendNow('Second');
    await waitFor(() => calls() === 2); // the model went on with it
    chat.sendNow('Third');
    await waitFor(() => requests('session/prompt').length === 3);
    expect(await chat.interrupt()).toEqual(['Third']);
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
        tool_calls: [{ name: 'read_file', args: { Path: 'retry.ts' } }],
      }),
      JSON.stringify({ type: 'GENERIC', status: 'DONE', created_at: '2026-12-02T10:00:02Z', content: 'y'.repeat(5000) }),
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
    expect(await ok.adapter.readLimits!(account('gemini'))).toEqual({
      fiveHour: { usedPct: 0, resetsAt: null },
      weekly: { usedPct: 27, resetsAt: '2026-12-21T16:06:10Z' },
    });
    const run = ok.records().find((r) => r.kind === 'start');
    expect(run?.args).toEqual(['usage', '--json']);
    expect(run?.cwd).not.toBe(process.cwd());
    expect(ok.records().some((r) => r.kind === 'request' && r.method === 'session/new')).toBe(false);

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
});

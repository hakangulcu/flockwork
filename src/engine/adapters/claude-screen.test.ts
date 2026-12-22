// The requests of a Claude chat on a screen, straight from its hooks: whose they are, and what closes them.
import { afterEach, expect, it } from 'vitest';
import { ScreenChat } from './claude-screen.js';
import { recorder, tempDir } from './__fixtures__/harness.js';

let end: () => void;
afterEach(() => end());

function begin() {
  const dir = tempDir();
  let ended: (e: { exitCode: number }) => void = () => {};
  const none = { dispose() {} };
  const pty = { pid: 999_999, cols: 80, rows: 24, write() {}, resize() {}, pause() {}, resume() {}, kill() {}, onData: () => none, onExit: (f: typeof ended) => ((ended = f), none) };
  const chat = new ScreenChat({ pty: pty as never, sessionId: 's', resumed: false, configRoot: dir, dir, permissionMode: 'manual', costSoFar: 0, stopGraceMs: 10, saveImage: () => null, commands: async () => [], onExit: () => {} });
  end = () => ended({ exitCode: 0 });
  const { events } = recorder(chat);
  // What the CLI gets back from the hook, once it does.
  const hook = (event: string, body: Record<string, unknown> = {}) => {
    const replies: unknown[] = [];
    chat.onHook({ event, body: { session_id: 's', permission_mode: 'default', ...body }, reply: (a: unknown) => void replies.push(a ?? 'nothing'), onDropped: () => {} } as never);
    return replies;
  };
  hook('SessionStart', { source: 'startup' });
  hook('UserPromptSubmit', { prompt: 'go' });
  const requests = () => events.flatMap((e) => (e.type === 'item' && e.item.type === 'permission_request' ? [e.item.requestId] : []));
  const closed = () => events.flatMap((e) => (e.type === 'request_closed' ? [requests().indexOf(e.requestId)] : []));
  const state = () => events.flatMap((e) => (e.type === 'state' ? [e.state] : [])).at(-1);
  const ends = () => events.flatMap((e) => (e.type === 'turn_end' ? [e.open?.map((id) => requests().indexOf(id))] : []));
  return { chat, hook, requests, closed, state, ends };
}
const test = { tool_name: 'Bash', tool_input: { command: 'npm test' } };
const agent = (id: string) => ({ agent_id: id, agent_type: 'general-purpose' });

it('a command that ran after Allow closes no other request for the same: not of another agent, nor of the same one', () => {
  const { chat, hook, requests, closed, state } = begin();
  hook('PermissionRequest', { ...test, ...agent('one') });
  const others = [hook('PermissionRequest', { ...test, ...agent('two') }), hook('PermissionRequest', { ...test, ...agent('one') })];
  chat.answerPermission(requests()[0]!, true);
  hook('PostToolUse', { ...test, ...agent('one'), tool_use_id: 't1', tool_response: 'ok' });
  expect([state(), others, closed()]).toEqual(['needs_permission', [[], []], []]);
  hook('PostToolUse', { ...test, ...agent('one'), tool_use_id: 't2', tool_response: 'ok' }); // this one was allowed on the screen
  expect([state(), others, closed()]).toEqual(['needs_permission', [[], ['nothing']], [2]]);
});

it('the request of an agent that works on stays open when the main turn ends, until that agent ends', async () => {
  const { hook, closed, state, ends } = begin();
  const two = hook('PermissionRequest', { ...test, ...agent('two') });
  hook('PermissionRequest', { ...test, ...agent('gone') });
  hook('Stop', { last_assistant_message: 'It works in the background.', background_tasks: [{ id: 'two', type: 'subagent', status: 'running' }] });
  await new Promise((r) => setTimeout(r, 1_000)); // its last lines
  expect([state(), two, closed(), ends()]).toEqual(['needs_permission', [], [1], [[0]]]);
  hook('SubagentStop', agent('two'));
  expect([state(), closed()]).toEqual(['idle', [1, 0]]);
});

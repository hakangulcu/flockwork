// Lines of Codex's session files, written by hand from the documented shapes and the types of its source (0.179): no real
// chat was read. The older kind has what the user sees as events of their own, the newer one as whole items.
import fs from 'node:fs';
import path from 'node:path';

type Json = Record<string, unknown>;

export const line = (type: string, payload: Json, at = new Date().toISOString()): Json => ({ timestamp: at, type, payload });
export const event = (type: string, payload: Json = {}, at?: string): Json => line('event_msg', { type, ...payload }, at);

export const asked = (message: string, at?: string): Json => event('user_message', { message, kind: 'plain' }, at);
export const begins = (at?: string): Json => event('task_started', { turn_id: 't1', model_context_window: 400_000 }, at);
export const ends = (words: string | null, at?: string): Json => event('task_complete', { turn_id: 't1', last_agent_message: words }, at);
export const says = (message: string, at?: string): Json => event('agent_message', { message }, at);
export const calls = (call_id: string, name: string, args: Json, at?: string): Json => line('response_item', { type: 'function_call', name, arguments: JSON.stringify(args), call_id }, at);
export const runs = (call_id: string, cmd: string, at?: string): Json => calls(call_id, 'exec_command', { cmd }, at);
export const gave = (call_id: string, output: string, at?: string): Json => line('response_item', { type: 'function_call_output', call_id, output }, at);
export const starts = (call_id: string, thread: string, name: string, at?: string): Json => event('sub_agent_activity', { event_id: call_id, occurred_at_ms: 0, agent_thread_id: thread, agent_path: `/root/${name}`, kind: 'started' }, at);
export const completed = (item: Json, at?: string): Json => event('item_completed', { thread_id: 'x', turn_id: 't1', item }, at);

export const meta = (id: string, cwd: string, parent: string | null = null): Json =>
  line('session_meta', {
    id,
    session_id: parent ?? id,
    timestamp: new Date().toISOString(),
    cwd,
    originator: 'codex_cli_rs',
    cli_version: '0.179.0',
    source: parent ? { subagent: { thread_spawn: { parent_thread_id: parent, depth: 1, agent_nickname: null, agent_role: null } } } : 'cli',
    ...(parent ? { parent_thread_id: parent } : {}),
    base_instructions: { text: 'You are Codex.' },
  });

// The id of a thread carries when it began; its file lies in the folder of that day.
export function threadId(n: number, at = Date.now()): string {
  const ms = at.toString(16).padStart(12, '0');
  return `${ms.slice(0, 8)}-${ms.slice(8)}-7000-8000-${String(n).padStart(12, '0')}`;
}

export function fileOf(codexHome: string, id: string): string {
  const d = new Date(parseInt(id.replaceAll('-', '').slice(0, 12), 16));
  const two = (n: number): string => String(n).padStart(2, '0');
  const day = [d.getFullYear(), two(d.getMonth() + 1), two(d.getDate())];
  return path.join(codexHome, 'sessions', ...day.map(String), `rollout-${day.join('-')}T10-00-00-${id}.jsonl`);
}

export function write(file: string, ...lines: Json[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
}

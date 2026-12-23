// Does a task move, or do its chats only look busy? Kept from the engine's own events: the last thing of each task that
// counts, and what its chats repeat. Pure: tally.ts asks git before it believes a stall, and keeps the last progress.
// What counts: a commit, a changed file, a check with another result than before, an answer that another chat waited for,
// and a decision of the user. A stall is only told with a reason that one can check, and rather not than wrongly: a chat
// that reads or looks something up is never the reason, and neither is a command that takes long.
import { createHash } from 'node:crypto';
import type { Chat, EngineEvent, Id, ProgressKind, TaskProgress, TranscriptEvent } from '../shared/protocol.js';
import { ranIn } from '../shared/request.js';
import { callKind, editedFile, isReading } from '../shared/trail.js';

export const STALL_MS = 30 * 60_000; // busy for so long without progress
const RESTS_MS = 5 * 60_000; // no chat of it worked for so long: what comes then is a new start
const SAME_TIMES = 5; // the same command with the same result
const MIN_STEPS = 5; // that were no reading, before "no file changed" says anything
const LONG_STEP_MS = 10 * 60_000; // one step that takes longer may well be what everybody waits for
const MANY = 200; // of anything that is kept for one chat or task
const TAIL = 4_000; // of an output: how it went stands at its end
const TEXT = 80;

export interface Kept {
  at: number;
  kind: ProgressKind;
  text: string;
}

interface TaskState {
  last: Kept | null;
  since: number; // its chats are at it since; 0: they rest
  rests: number; // since when none works
  checks: Map<string, string>; // the last result of each
  round: number; // one more with each progress: what the chats repeated before does not count any more
}

interface ChatState {
  round: number;
  calls: Map<string, { kind: 'file' | 'commit' | 'command' | 'tool'; command: string; text: string; at: number }>;
  same: Map<string, { times: number; result: string; text: string }>;
  steps: number;
  edits: boolean; // it changed files before, so its order is no reading
}

export interface Stall {
  since: number;
  why: string;
}

const CHECK = /(?:^|[\s/:])(?:vitest|jest|mocha|pytest|rspec|phpunit|ctest|tsc|mypy|pyright|eslint|e2e|tests?|typecheck|lint|build|check|verify)(?=$|[\s:;&|])/;
const COMMITTED = /^\[[^\]\n]* [0-9a-f]{7,40}\] (.+)/m; // what git says of a commit that it made: [branch 1a2b3c4] Fix it
const COUNTS = /\b\d+ (?:passed|failed|passing|failing|errors?|warnings?)\b/g;

const cut = (text: string): string => (text.length > TEXT ? `${text.slice(0, TEXT - 1)}…` : text);
// A command without the folder it runs in, in one line.
const plain = (command: string): string => command.replace(/^(?:cd\s+(?:"[^"]*"|\S+)\s*(?:;|&&|\n)\s*)+/, '').replace(/\s+/g, ' ').trim();
const clock = (at: number): string => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

function keep<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > MANY) map.delete(map.keys().next().value!);
}

// How it went, as far as two runs can differ in it: not times and other numbers, but how many tests failed.
function resultOf(ok: boolean, output: string): { counts: string; all: string } {
  const text = output.slice(-TAIL).replace(/\x1b\[[\d;]*m/g, '');
  const counts = `${ok ? 'ok' : 'failed'} ${text.match(COUNTS)?.join(', ') ?? ''}`.trim();
  return { counts, all: `${counts} ${createHash('sha1').update(text.replace(/\d+/g, '#')).digest('base64')}` };
}

export class Progress {
  private readonly tasks = new Map<Id, TaskState>();
  private readonly chats = new Map<Id, ChatState>();

  constructor(
    private readonly chat: (id: Id) => Pick<Chat, 'taskId'> | undefined,
    kept: Iterable<[Id, Kept]> = [],
    private readonly unsure: (taskId: Id, chatId: Id, since: number) => void = () => {}, // a command may have made a commit, and does not say so
  ) {
    for (const [id, last] of kept) this.task(id).last = last;
  }

  last(taskId: Id): Kept | null {
    return this.tasks.get(taskId)?.last ?? null;
  }

  // The tasks that something is known of.
  known(): IterableIterator<Id> {
    return this.tasks.keys();
  }

  private task(id: Id): TaskState {
    let t = this.tasks.get(id);
    if (!t) this.tasks.set(id, (t = { last: null, since: 0, rests: 0, checks: new Map(), round: 0 }));
    return t;
  }

  private of(chatId: Id, taskId: Id): ChatState {
    let c = this.chats.get(chatId);
    if (!c) this.chats.set(chatId, (c = { round: 0, calls: new Map(), same: new Map(), steps: 0, edits: false }));
    const { round } = this.task(taskId);
    if (c.round !== round) Object.assign(c, { round, same: new Map(), steps: 0 });
    return c;
  }

  // Something that counts. False: something newer is known.
  made(taskId: Id, at: number, kind: ProgressKind, text: string): boolean {
    const t = this.task(taskId);
    if (!(at > (t.last?.at ?? 0))) return false;
    t.last = { at, kind, text: cut(text) };
    t.round++;
    return true;
  }

  // The task that made progress, if one did.
  hears(e: EngineEvent): Id | null {
    if (e.type === 'transcript') return this.line(e.event);
    if (e.type === 'message') {
      const m = e.message;
      if (m.kind !== 'answer' || m.to === 'user' || m.status === 'failed' || m.status === 'dropped') return null;
      const taskId = this.chat(m.from)?.taskId;
      return taskId && this.made(taskId, Date.parse(m.at), 'answer', m.summary || m.text.slice(0, 2 * TEXT).replace(/\s+/g, ' ')) ? taskId : null;
    }
    if (e.type === 'task' && e.task.merged) return this.made(e.task.id, Date.parse(e.task.merged.at), 'commit', `Merged into ${e.task.baseBranch}`) ? e.task.id : null;
    return null;
  }

  private line({ chatId, at: when, item }: TranscriptEvent): Id | null {
    const taskId = this.chat(chatId)?.taskId;
    if (!taskId) return null;
    const at = Date.parse(when);
    const made = (kind: ProgressKind, text: string) => (this.made(taskId, at, kind, text) ? taskId : null);
    if (item.type === 'user_text') {
      // A new order: the time counts from here.
      const outside = item.from === 'user' || (item.from !== 'app' && this.chat(item.from)?.taskId !== taskId);
      const t = this.task(taskId);
      if (outside && t.since && at > t.since) {
        t.since = at;
        t.round++;
      }
    } else if (item.type === 'question_answered') {
      if (!/^(?:Skipped\.|Closed on its screen\.)$/.test(item.text)) return made('decision', `You answered: ${item.text.replace(/\s+/g, ' ')}`);
    } else if (item.type === 'permission_closed') {
      if (item.allow !== undefined) return made('decision', item.allow ? 'You allowed what it asked for' : 'You did not allow what it asked for');
    } else if (item.type === 'tool_call') {
      const command = ranIn(item.name, item.input);
      const ends = `${command.slice(0, TAIL)}\n${command.slice(-TAIL)}`;
      const kind = callKind(item.name, command.length > 2 * TAIL ? { [item.name === 'run_command' ? 'CommandLine' : 'command']: ends } : item.input);
      if (isReading(kind) || kind === 'agent' || kind === 'message' || kind === 'quiet') return null;
      keep(this.of(chatId, taskId).calls, item.callId, { kind, command: plain(command), text: kind === 'file' ? editedFile(item.name, item.input) : item.name, at });
    } else if (item.type === 'tool_result') {
      const c = this.of(chatId, taskId);
      const call = c.calls.get(item.callId);
      c.calls.delete(item.callId);
      if (item.ok && (item.diffs?.length || call?.kind === 'file')) {
        c.edits = true;
        return made('file', (item.diffs?.[0]?.path ?? call!.text).split('/').at(-1)!);
      }
      if (!call) return null;
      const commit = call.kind === 'commit' && item.ok && COMMITTED.exec(item.text)?.[1];
      if (commit) {
        c.edits = true;
        return made('commit', commit);
      }
      if (call.kind === 'commit' && item.ok) this.unsure(taskId, chatId, call.at);
      c.steps++;
      if (!call.command) return null;
      const result = resultOf(item.ok, item.text);
      const key = call.command.length > 300 ? createHash('sha1').update(call.command).digest('base64') : call.command;
      if (CHECK.test(call.command.slice(0, TAIL))) {
        const { checks } = this.task(taskId);
        const before = checks.get(key);
        keep(checks, key, result.counts);
        if (before !== undefined && before !== result.counts) return made('check', `${cut(call.command).slice(0, 50)}: ${result.counts}`);
      }
      const was = c.same.get(key);
      keep(c.same, key, { times: was?.result === result.all ? was.times + 1 : 1, result: result.all, text: cut(call.command) });
    }
    return null;
  }

  // Asked about once a minute, with the chats of the task that work now. Not null: they were at it for STALL_MS without
  // progress, and this says so.
  stall(taskId: Id, working: readonly Pick<Chat, 'id' | 'name' | 'isCoder' | 'step'>[], now: number): Stall | null {
    const t = this.task(taskId);
    if (!working.length) {
      t.rests ||= now;
      if (now - t.rests > RESTS_MS) t.since = 0;
      return null;
    }
    t.rests = 0;
    if (!t.since) {
      t.since = now;
      t.round++;
    }
    const since = Math.max(t.since, t.last?.at ?? 0);
    if (now - since < STALL_MS) return null;
    let still: string | null = null;
    for (const chat of working) {
      const c = this.of(chat.id, taskId);
      if (chat.step && now - Date.parse(chat.step.since) > LONG_STEP_MS) continue;
      const most = [...c.same.values()].reduce<{ times: number; text: string } | null>((a, b) => (a && a.times >= b.times ? a : b), null);
      if (most && most.times >= SAME_TIMES) return { since, why: `${chat.name} ran the same command ${most.times} times with the same result: ${most.text}` };
      if ((chat.isCoder || c.edits) && c.steps >= MIN_STEPS) still ??= `${chat.name} works, but no file changed since ${clock(since)}`;
    }
    return still ? { since, why: still } : null;
  }

  forget(chatId: Id): void {
    this.chats.delete(chatId);
  }
}

export const progressOf = (taskId: Id, last: Kept | null, stall: Stall | null): TaskProgress => ({
  taskId,
  last: last && { ...last, at: new Date(last.at).toISOString() },
  stalled: stall && { since: new Date(stall.since).toISOString(), why: stall.why },
});

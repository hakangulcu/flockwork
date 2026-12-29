// The agents that run under one chat, as a tree of any depth: built from the items its adapter sends, whatever the CLI.
// It alone decides who works. An adapter reports each start, act and end it sees, also one that does not fit what it
// reported before: an end can come too early, and a call after it puts the agent back to work until its next end.
// A chat can have a thousand of them: an item costs the same, however many there are.
import path from 'node:path';
import type { Chat, ChatAgent, EngineEvent, TranscriptItem } from '../shared/protocol.js';
import { describeTool } from '../shared/describe.js';
import { cutByUser } from '../shared/cuts.js';
import { changedIn, changesFile, isShell, ranIn } from '../shared/request.js';
import { isAnswer, resultLine } from '../shared/result.js';
import { gitDoes } from './record.js';
import { gitSteps } from './unheard-commands.js';
import { inside } from './worktrees.js';

// The calls that start an agent: Claude's, then agy's.
export const STARTS = new Set(['Agent', 'Task', 'invoke_subagent']);
const WAITED = new Set(['Agent', 'Task']); // of these the result is the agent's answer, when the call waited for it
const EARLY_MS = 60_000; // an end that came too early: within this it goes on, later it was called again
export const KEPT = 300; // so many that ended stay
export const DAY_MS = 24 * 60 * 60_000; // so long after their end
const SIGN_MS = 10_000; // a sign without a new step shows no more often than this
const WORKS = ['commit', 'cherry-pick', 'revert', 'am', 'push']; // not a merge: also one that only reads brings its worktree up to date
const PATHS = /(?<![\w.~}-])\/[^\s"'`;|&<>()]+/g;
const MOST_LETTERS = 4_000; // of a call that are looked at for a worktree

export class AgentTree {
  private readonly agents = new Map<string, ChatAgent>(); // by id, in the order they started; one that changes is replaced
  private readonly byCall = new Map<string, string>(); // each call that started or woke an agent -> its id
  private readonly starts = new Map<string, { name: string; input: Record<string, unknown>; by: string | null }>(); // callId -> the call
  private readonly calls = new Map<string, string>(); // the agents' own calls still running -> whose
  private readonly steps = new Map<string, Map<string, string>>(); // the same by agent: callId -> step
  private readonly said = new Map<string, string>(); // what an agent handed back before its end
  private readonly worktrees = new Map<string, string>(); // path -> the agent whose own it is
  private readonly writes = new Map<string, string>(); // calls still running that change a worktree -> whose
  private readonly strays = new Set<string>(); // agents without a worktree that worked in two of others
  private readonly changed = new Set<string>();
  private left = true; // some of them left since the last news, or those of a list before this one
  private since: string | undefined; // those that ended up to here were for an earlier order
  private readonly noRoom = new Map<string, string>(); // ended today, but more than stay: when each did
  private atWork = 0;
  private list: ChatAgent[] | undefined;

  constructor(private readonly now: () => string) {}

  // What a chat's `agents` says. Nobody changes this list or an agent in it.
  get shown(): ChatAgent[] | undefined {
    return this.agents.size ? (this.list ??= [...this.agents.values()]) : undefined;
  }

  get working(): number {
    return this.atWork;
  }

  // Those that left the list before their day was over.
  get gone(): ReadonlyMap<string, string> {
    return this.noRoom;
  }

  on(chat: Chat): void {
    chat.agents = this.shown;
    chat.agentsFrom = this.agents.size ? this.since : undefined;
    chat.agentsMore = this.noRoom.size || undefined;
  }

  // Those that ended before this tree began, as the app kept them. One that it has already stays as it is here.
  restore(ended: readonly ChatAgent[], gone: ReadonlyMap<string, string>, since?: string): void {
    const fresh = ended.filter((a) => !this.agents.has(a.id));
    // Of one that was read anew only its last lines were: what it changed before them the app has seen.
    for (const { id, worktree, within } of ended) {
      const a = this.agents.get(id);
      if (a?.worktree && worktree?.changedAt && !(a.worktree.changedAt! <= worktree.changedAt)) this.set(a, { worktree: { ...a.worktree, changedAt: worktree.changedAt } });
      else if (a && within && !a.within && !this.strays.has(id)) this.set(a, { within });
    }
    for (const [id, at] of gone) if (!this.agents.has(id)) this.noRoom.set(id, at);
    if (!fresh.length) return;
    const all = [...this.agents.values(), ...fresh].sort((a, b) => (a.startedAt < b.startedAt ? -1 : Number(a.startedAt > b.startedAt)));
    this.agents.clear();
    for (const a of all) {
      this.agents.set(a.id, a);
      if (a.worktree) this.worktrees.set(a.worktree.path, a.id);
    }
    for (const a of fresh) if (!this.byCall.has(a.callId)) this.byCall.set(a.callId, a.id);
    this.since ??= since ?? fresh.map((a) => a.endedAt!).sort().at(-1);
    this.list = undefined;
    this.left = true;
  }

  // What the windows have to hear since the last time: only the agents that changed.
  news(chat: Chat): EngineEvent {
    const agents = [...this.changed].flatMap((id) => this.agents.get(id) ?? []);
    const { left } = this;
    this.changed.clear();
    this.left = false;
    return left ? { type: 'chat', chat: { ...chat } } : { type: 'agents', chatId: chat.id, agents };
  }

  // Takes one item in; true when the list changed.
  follow(item: TranscriptItem): boolean {
    if (item.type === 'tool_call') {
      let changed = false;
      if (STARTS.has(item.name)) {
        this.starts.set(item.callId, { name: item.name, input: (item.input ?? {}) as Record<string, unknown>, by: item.subagentOf });
        const started = this.of(item.callId); // the CLI can report the agent before the call
        if (started) changed = this.describe(started);
      }
      const agent = item.subagentOf ? this.of(item.subagentOf) : undefined;
      if (!agent) return changed;
      if (item.name === 'SubagentHandback') this.said.set(agent.id, String((item.input as { message?: unknown } | null)?.message ?? ''));
      const step = sure(() => describeTool(item.name, item.input).slice(0, 200)) || 'Working';
      this.calls.set(item.callId, agent.id);
      if (!this.steps.has(agent.id)) this.steps.set(agent.id, new Map());
      this.steps.get(agent.id)!.set(item.callId, step);
      this.works(agent, step);
      this.touches(agent.id, item);
      return true;
    }
    if (item.type === 'tool_result') {
      let changed = false;
      const into = this.agents.get(this.writes.get(item.callId) ?? '');
      this.writes.delete(item.callId);
      if (item.ok && into?.worktree && !into.worktree.changedAt) changed = !!this.set(into, { worktree: { ...into.worktree, changedAt: this.now() } });
      const started = this.of(item.callId);
      if (!item.ok && started?.state === 'working') {
        const cut = cutByUser(item.text);
        this.ended(started, cut ? 'stopped' : 'failed', cut ? '' : item.text);
        changed = true;
      } else if (started && WAITED.has(this.starts.get(item.callId)?.name ?? '') && item.text && isAnswer(item.text)) {
        if (started.state === 'working') this.said.set(started.id, this.said.get(started.id) || item.text);
        else if (!started.result) changed = !!this.set(started, { result: sure(() => resultLine(item.text)) });
      }
      const agent = this.agents.get(this.calls.get(item.callId) ?? '');
      this.calls.delete(item.callId);
      if (agent) this.steps.get(agent.id)?.delete(item.callId);
      if (agent?.state !== 'working') return changed;
      this.set(agent, { step: [...(this.steps.get(agent.id)?.values() ?? [])].at(-1) ?? 'Thinking', lastAt: this.now() });
      return true;
    }
    if (item.type !== 'subagent') return false;
    const known = this.of(item.callId) ?? this.agents.get(item.agentId ?? '');
    if (item.status === 'progress') {
      const { worktree, model } = item;
      if (!known || (!worktree && !model)) return !!known && this.sign(known.id, Date.parse(this.now()));
      if (worktree) this.worktrees.set(worktree.path, known.id);
      return !!this.set(known, { ...(model ? { model } : {}), ...(worktree && !known.worktree ? { worktree } : {}) });
    }
    if (known) this.byCall.set(item.callId, known.id);
    if (item.status !== 'started') {
      if (!known) return false;
      // The call that waited for it failed, because somebody stopped it.
      if (known.state === 'failed' && item.stopped) return !!this.set(known, { state: 'stopped', result: undefined });
      // Said again, or an answer after all from one that seemed to have failed.
      if (known.state !== 'working' && !(known.state !== 'done' && item.status === 'done' && item.text)) return false;
      this.ended(known, item.stopped ? 'stopped' : item.status, item.text);
      return true;
    }
    if (known) {
      if (known.state === 'working') return false;
      this.works(known, 'Thinking');
      return true;
    }
    const now = this.now();
    const agent: ChatAgent = {
      id: item.agentId ?? item.callId,
      parentId: null,
      callId: item.callId,
      name: '',
      kind: item.kind ?? '',
      state: 'working',
      step: 'Thinking',
      startedAt: now,
      endedAt: null,
      lastAt: now,
      ...(item.model ? { model: item.model } : {}),
      ...(item.run ? { run: item.run } : {}),
      ...(item.worktree ? { worktree: item.worktree } : {}),
    };
    if (item.worktree) this.worktrees.set(item.worktree.path, agent.id);
    this.atWork++;
    this.noRoom.delete(agent.id);
    this.byCall.set(item.callId, agent.id);
    this.describe(this.set(agent, {}), item.description);
    return true;
  }

  // Its turn is over, but it is not: it waits, and `step` says for what. Null: it goes on. True when that shows.
  waits(id: string, step: string | null): boolean {
    const a = this.agents.get(id);
    if (a?.state !== 'working' || this.steps.get(id)?.size || a.step === (step ?? 'Thinking')) return false;
    this.set(a, { step: step ?? 'Thinking' });
    return true;
  }

  // It gave a sign that is no item, for example wrote to its file. True when that shows.
  sign(id: string, ms: number): boolean {
    const a = this.agents.get(id);
    if (a?.state !== 'working' || !(ms - Date.parse(a.lastAt ?? a.startedAt) >= SIGN_MS)) return false;
    this.set(a, { lastAt: new Date(ms).toISOString() });
    return true;
  }

  // The chat got its next message. Those that ended stay for the day, but once none works, that work is over: they are of an
  // earlier order then. Returns those of the present work.
  // stays: which of those that ended.
  nextMessage(at = this.now(), stays: (a: ChatAgent) => boolean = () => true): ReadonlySet<string> {
    if (!this.atWork && at > (this.since ?? '')) this.since = at;
    const keep = this.tidy(at, stays);
    const present = this.busy();
    if (this.atWork) for (const id of keep) if (this.agents.get(id)!.endedAt! > (this.since ?? '')) present.add(id);
    for (const [callId, { by }] of this.starts) {
      // An agent that works on may have just called another, which has not started yet.
      if (!present.has(this.byCall.get(callId) ?? '') && !(by && present.has(this.byCall.get(by) ?? ''))) this.starts.delete(callId);
    }
    return present;
  }

  // Lets those go that ended more than a day before, and the oldest of too many; never one that another still works under.
  tidy(at = this.now(), stays: (a: ChatAgent) => boolean = () => true): ReadonlySet<string> {
    const keep = this.busy();
    const day = new Date(Date.parse(at) - DAY_MS).toISOString();
    for (const [id, end] of this.noRoom) if (end < day) this.noRoom.delete(id);
    const ended = [...this.agents.values()].filter((a) => a.endedAt && a.endedAt >= day && !keep.has(a.id) && stays(a)).sort((a, b) => b.endedAt!.localeCompare(a.endedAt!));
    for (const [i, a] of ended.entries()) {
      if (i < KEPT) keep.add(a.id);
      else this.noRoom.set(a.id, a.endedAt!);
    }
    for (const id of [...this.agents.keys()]) {
      if (keep.has(id)) continue;
      this.worktrees.delete(this.agents.get(id)!.worktree?.path ?? '');
      this.agents.delete(id);
      this.steps.delete(id);
      this.said.delete(id);
      this.strays.delete(id);
      this.left = true;
      this.list = undefined;
    }
    for (const [callId, id] of this.byCall) if (!keep.has(id)) this.byCall.delete(callId);
    return keep;
  }

  // Their CLI ended, or says that none of them runs; true when one was still working. byUser: the user stopped the chat.
  stop(byUser = false): boolean {
    const working = [...this.agents.values()].filter((a) => a.state === 'working');
    for (const a of working) this.ended(a, byUser ? 'stopped' : 'failed');
    this.starts.clear();
    return working.length > 0;
  }

  // Those that work, and the ones they work under.
  private busy(): Set<string> {
    const busy = new Set<string>();
    if (!this.atWork) return busy;
    for (const a of this.agents.values()) if (a.state === 'working') for (let at: ChatAgent | undefined = a; at && !busy.has(at.id); at = this.agents.get(at.parentId ?? '')) busy.add(at.id);
    return busy;
  }

  private of(callId: string): ChatAgent | undefined {
    return this.agents.get(this.byCall.get(callId) ?? '');
  }

  private set(a: ChatAgent, x: Partial<ChatAgent>): ChatAgent {
    const next = { ...a, ...x };
    this.atWork += Number(next.state === 'working') - Number(a.state === 'working');
    this.agents.set(a.id, next);
    this.changed.add(a.id);
    this.list = undefined;
    return next;
  }

  private works(a: ChatAgent, step: string): void {
    const now = this.now();
    const again = a.endedAt !== null && Date.parse(now) - Date.parse(a.endedAt) > EARLY_MS;
    this.set(a, { state: 'working', endedAt: null, step, lastAt: now, result: undefined, ...(again ? { wokenAt: now } : {}) });
  }

  private ended(a: ChatAgent, state: 'done' | 'failed' | 'stopped', text = ''): void {
    const result = sure(() => resultLine(this.said.get(a.id) || text));
    this.said.delete(a.id);
    this.set(a, { state, endedAt: this.now(), step: null, ...(result ? { result } : {}) });
    for (const callId of this.steps.get(a.id)?.keys() ?? []) {
      this.calls.delete(callId);
      this.writes.delete(callId);
    }
    this.steps.delete(a.id);
  }

  // Whether a call of an agent changes a worktree that is an agent's own, and in which of them an agent without one works.
  private touches(id: string, { callId, name, input }: Extract<TranscriptItem, { type: 'tool_call' }>): void {
    if (!this.worktrees.size) return;
    const file = changesFile(name) ? changedIn(name, input) : null;
    const command = isShell(name) ? ranIn(name, input) : '';
    const own = this.worktreeAbove(id);
    const into = file ? this.worktreeOf(path.resolve(own ?? '/', file)) : own && works(command, own) ? own : null;
    if (into) this.writes.set(callId, this.worktrees.get(into)!);
    if (own || this.strays.has(id)) return;
    const args = (input ?? {}) as Record<string, unknown>;
    const text = [file, command, args.file_path, args.path].map((x) => (typeof x === 'string' ? x.slice(0, MOST_LETTERS) : '')).join('\n');
    for (const [p] of text.matchAll(PATHS)) {
      const there = this.worktreeOf(p);
      const a = this.agents.get(id)!;
      if (!there || there === a.within) continue;
      if (a.within) this.strays.add(id);
      this.set(a, { within: a.within ? undefined : there });
      if (a.within) return;
    }
  }

  private worktreeOf(file: string): string | null {
    for (let at = file; ; at = path.dirname(at)) {
      if (this.worktrees.has(at)) return at;
      if (at === path.dirname(at)) return null;
    }
  }

  // Its own, else that of the nearest agent above it which has one.
  private worktreeAbove(id: string): string | null {
    let a = this.agents.get(id);
    for (let n = 0; a && n < 20; a = this.agents.get(a.parentId ?? ''), n++) if (a.worktree) return a.worktree.path;
    return null;
  }

  // Who started it, and what for, from the call that started it.
  private describe(a: ChatAgent, description = ''): boolean {
    const call = this.starts.get(a.callId);
    const word = (...from: unknown[]) => from.find((x): x is string => typeof x === 'string' && x.trim() !== '')?.replace(/\s+/g, ' ').trim().slice(0, 80) ?? '';
    const by = call?.by ? this.of(call.by) : undefined;
    const kind = word(a.kind, call?.input.subagent_type, call?.input.TypeName);
    const model = word(a.model, call?.input.model);
    const about: Partial<ChatAgent> = {
      parentId: by && by.id !== a.id ? by.id : a.parentId,
      kind,
      name: word(call?.input.description, call?.input.Role, description, a.name, kind, 'Subagent'),
      ...(model ? { model } : {}),
    };
    if (Object.entries(about).every(([k, v]) => a[k as keyof ChatAgent] === v)) return false;
    this.set(a, about);
    return true;
  }
}

// Does this command commit or push from there? By the folder that it is in at that moment; where the app cannot tell it, no.
const works = (command: string, folder: string): boolean =>
  command.includes('git') &&
  gitDoes(command).some((d) => WORKS.includes(d)) &&
  !!gitSteps(command, folder)?.some(({ tool, words: [does], at }) => tool === 'git' && !!at && WORKS.includes(does ?? '') && inside(at, folder));

// Words for people. Whatever is wrong with them, the state of an agent does not hang on it.
function sure(words: () => string): string {
  try {
    return words();
  } catch {
    return '';
  }
}

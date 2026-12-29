// The agents of one Claude chat on a screen, as its hooks report them: which call started which agent, at any depth.
import type { AgentRun, AgentWorktree, TranscriptItem } from '../../shared/protocol.js';
import { aboutAgent } from './claude-agent-files.js';
import type { Json } from './claude-common.js';

const LATE_MS = 1_000; // a call that was on its way when Esc ended its agent
const META_MS = 30_000; // the CLI writes an agent's file about 30 ms after it says that it started; a busy disk takes seconds

interface Agent {
  callId: string;
  by: string | null; // the agent that started it
  mayDiffer: boolean; // it can be a teammate, whose mode the user changes alone, or the app does not know its call
  kind: string;
  description: string;
  model?: string;
  run?: AgentRun; // a workflow started it: no call did, and no turn waits for it
  worktree?: AgentWorktree;
  look?: () => void; // for its file, which was not there when it started: what it says of its worktree and model comes after the start
  returned: boolean; // its call has its result, so no turn waits for it: it started in the background, or was woken later
  working: boolean;
  cut: number; // when the turn that waited for it ended without it; 0: it did not
  byUser: boolean; // the user cut that turn
  held: ((callId: string) => TranscriptItem)[] | null; // what it did while its call is not known yet
}

interface Call {
  kind: string;
  description: string;
  by: string | null;
  named: boolean;
}

export class ClaudeAgents {
  private readonly agents = new Map<string, Agent>(); // by the CLI's id
  private readonly calls = new Map<string, Call>(); // whose agent has not started yet
  private readonly early = new Map<string, { callId: string; call?: Call }>(); // agents whose call came back before the CLI said that they started
  private readonly modes = new Map<string, { mode: string; asks: boolean }>(); // what each named last, and whether it was ever 'default'
  private readonly timers = new Set<NodeJS.Timeout>();
  private running: string[] = []; // what went on when the last prompt ended, as the CLI said

  constructor(private readonly item: (item: TranscriptItem) => void) {}

  // PreToolUse of the Agent tool, of the chat (`by` null) or of one of its agents.
  called(callId: string, input: Json | undefined, by: string | null): void {
    this.calls.set(callId, { kind: String(input?.subagent_type ?? ''), description: String(input?.description ?? ''), by, named: !!input?.name });
  }

  // The call has its result. A call that returns while its agent works on says which agent that is.
  returned(callId: string, response?: Json): void {
    const id = typeof response?.agentId === 'string' ? response.agentId : null;
    const a = id ? this.agents.get(id) : undefined;
    if (a) {
      a.returned = true;
      if (a.held) this.known(id!, a, callId);
    } else if (id) this.early.set(id, { callId, call: this.calls.get(callId) });
    this.calls.delete(callId);
  }

  // Whether this SubagentStart is of an agent that no call has announced: a workflow's.
  uncalled(body: Json): boolean {
    const kind = String(body.agent_type ?? '');
    const id = String(body.agent_id);
    return !this.agents.has(id) && !this.early.has(id) && ![...this.calls.values()].some((c) => !c.kind || c.kind === kind);
  }

  // SubagentStart names the agent and its type, not its call: the agent's own file does.
  started(body: Json): void {
    const id = String(body.agent_id);
    const kind = String(body.agent_type ?? '');
    const again = this.agents.get(id);
    if (again) {
      again.working = true;
      again.cut = 0;
      return this.report(id, (callId) => startedItem(id, again, callId));
    }
    const a: Agent = { callId: id, by: null, mayDiffer: true, kind, description: kind, returned: false, working: true, cut: 0, byUser: false, held: [] };
    this.agents.set(id, a);
    const early = this.early.get(id);
    if (early) {
      this.early.delete(id);
      if (early.call) this.calls.set(early.callId, early.call);
      a.returned = true;
      this.known(id, a, early.callId);
      return this.placed(id, a, sessionOf(body));
    }
    const session = sessionOf(body);
    const until = Date.now() + META_MS;
    const look = () => {
      if (!a.held) return;
      const fits = [...this.calls].filter(([, c]) => c.kind === kind).map(([callId]) => callId);
      const about = aboutAgent(session, id);
      if (about) Object.assign(a, { model: about.model, run: about.run, worktree: about.worktree, returned: a.returned || !!about.run, description: about.job || kind });
      const callId = about?.callId ?? (about?.run ? id : fits.length === 1 ? fits[0] : undefined);
      if (!callId && Date.now() < until) return this.soon(look);
      this.known(id, a, callId ?? fits[0] ?? id);
      if (!about) this.placed(id, a, session);
    };
    look();
  }

  // Looks for the file of one that is known already until it is there, and with each step and the end of the agent.
  private placed(id: string, a: Agent, session: string): void {
    const until = Date.now() + META_MS;
    a.look = () => {
      const about = a.working && aboutAgent(session, id); // nothing comes after its end
      if (!about) return;
      a.look = undefined;
      const { worktree, model } = Object.assign(a, { worktree: about.worktree, model: about.model });
      if (worktree || model) this.item({ type: 'subagent', callId: a.callId, status: 'progress', description: '', agentId: id, ...(model ? { model } : {}), ...(worktree ? { worktree } : {}) });
    };
    const again = () => {
      a.look?.();
      if (a.look && a.working && Date.now() < until) this.soon(again);
    };
    again();
  }

  private soon(does: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      does();
    }, 50);
    this.timers.add(timer);
  }

  stopped(body: Json): void {
    const id = String(body.agent_id);
    const a = this.agents.get(id);
    if (!a) return; // the CLI also runs some of its own, e.g. to suggest what to write next
    a.look?.();
    a.working = false;
    const text = String(body.last_assistant_message ?? '');
    this.report(id, (callId) => ({ type: 'subagent', callId, status: 'done', description: '', ...(text ? { text } : {}) }));
  }

  // An error ended its turn. Is it one of the chat's agents?
  broke(id: string, why: string): boolean {
    const a = this.agents.get(id);
    if (!a?.working) return !!a;
    a.look?.();
    a.working = false;
    this.report(id, (callId) => ({ type: 'subagent', callId, status: 'failed', description: '', ...(why ? { text: why } : {}) }));
    return true;
  }

  // An item of an agent, under the call that started it.
  report(id: string, item: (callId: string) => TranscriptItem): void {
    const a = this.agents.get(id);
    if (a?.held) return void a.held.push(item);
    a?.look?.();
    const it = item(a?.callId ?? id);
    this.item(it);
    if (!a || it.type !== 'tool_call') return;
    // It works, whatever was said of it before: a hook of the user's can send back one that has stopped.
    if (Date.now() - a.cut > LATE_MS) a.working = true;
    else this.item(failed(a));
  }

  // The chat's prompt is over: what it waited for is too. `running`: the agents that go on, when the CLI tells. byUser: Esc.
  promptEnded(running: string[] | null, byUser = false): void {
    this.running = running ?? [];
    const over = [...this.agents].filter(([id, a]) => a.working && !this.goesOn(id, running));
    for (const [, a] of over) {
      a.cut = Date.now();
      a.byUser = byUser;
      if (a.held) continue; // not known yet who waits for it: see known()
      a.look?.();
      a.working = false;
      this.item(failed(a));
    }
    if ([...this.agents.values()].some((a) => a.held)) return; // one of these calls is its
    for (const [callId, c] of this.calls) if (c.by === null) this.calls.delete(callId);
  }

  // Whether the mode that a hook of an agent names is the chat's. Its own file can name one, which Claude Code takes only while the
  // chat is in 'default' or 'dontAsk'. So one that was in 'default' has no other of its own, and only what it changes to is news.
  tellsMode(id: string, mode: unknown): boolean {
    if (typeof mode !== 'string' || !this.sharesMode(id)) return false;
    const was = this.modes.get(id);
    const asks = mode === 'default' || !!was?.asks;
    this.modes.set(id, { mode, asks });
    return !!was && was.mode !== mode && asks;
  }

  private sharesMode(id: string): boolean {
    const a = this.agents.get(id);
    return !!a && !a.held && !a.mayDiffer && (a.by === null || this.sharesMode(a.by));
  }

  works(id: string): boolean {
    return this.agents.get(id)?.working ?? this.running.includes(id);
  }

  private goesOn(id: string, running: string[] | null): boolean {
    const a = this.agents.get(id);
    if (!a?.working) return false;
    if (running?.includes(id)) return true;
    if (a.held || (a.run && running)) return !!running?.length; // a workflow is one task, whatever it runs
    return a.returned ? !running : a.by !== null && this.goesOn(a.by, running);
  }

  close(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  private known(id: string, a: Agent, callId: string): void {
    const call = this.calls.get(callId);
    this.calls.delete(callId);
    const held = a.held ?? [];
    a.held = null;
    a.callId = callId;
    a.by = call?.by ?? null;
    a.mayDiffer = !call || call.named;
    a.description = call?.description || a.description;
    this.item(startedItem(id, a, callId));
    for (const item of held) this.item(item(callId));
    if (!a.cut || this.goesOn(id, null)) return;
    a.working = false;
    this.item(failed(a));
  }
}

const failed = ({ callId, byUser }: Agent): TranscriptItem => ({ type: 'subagent', callId, status: 'failed', description: '', ...(byUser ? { stopped: true } : {}) });
const sessionOf = (body: Json): string => String(body.transcript_path ?? '').replace(/\.jsonl$/, '');
const startedItem = (agentId: string, { kind, description, model, run, worktree }: Agent, callId: string): TranscriptItem => ({ type: 'subagent', callId, status: 'started', description, agentId, kind, ...(model ? { model } : {}), ...(run ? { run } : {}), ...(worktree ? { worktree } : {}) });

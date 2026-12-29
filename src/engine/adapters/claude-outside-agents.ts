// The agents of a Claude chat that runs outside the app, at any depth, from what its CLI keeps in <session>/subagents:
// - agent-<id>.meta.json: which call started it, which agent made that call, and `finished` once it has ended (2.1.303 on).
//   It is replaced as a whole, so the time of the folder says when to look at these files again.
// - agent-<id>.jsonl: its own transcript.
// - workflows/<run>/: the same for the agents of a workflow; the run's journal says which have ended, and the file of the
//   run beside this folder, <session>/workflows/<run>.json, comes when all of it is over.
// The chat's own file gets a line at the same moment, with how an agent ended and what it brought back.
// An agent is at work until one of these says that it ended, however long it writes nothing. Only one that last wrote before
// the process began that has the session open now has ended without a word: with an earlier process.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AgentRun, AgentWorktree, TranscriptItem } from '../../shared/protocol.js';
import { AgentTree, KEPT } from '../agents.js';
import { cutByUser, INTERRUPTED_THERE } from '../../shared/cuts.js';
import { agentsAtWork } from '../../shared/describe.js';
import { isAnswer } from '../../shared/result.js';
import { modelOf, runOf, worktreeOf } from './claude-agent-files.js';
import { BLANK, claudeSinceOrder, isOrder, parseClaudeLines, TRANSCRIPT_MAX_BYTES, type ClaudeParseState } from './claude-history.js';
import { endLine, notified } from './claude-past.js';
import { capText } from './common.js';
import type { ImportedTranscriptEntry } from './types.js';
import type { UnreadableLine } from './unreadable.js';

type Json = Record<string, any>;
type Entry = Pick<ImportedTranscriptEntry, 'at' | 'item' | 'ran'>;

const AGREE_MS = 1_000; // the files say within this that an agent ended
const FIRST_STEPS = 100; // so many of an agent that ran before the app found the chat
const TAIL_BYTES = 256 * 1024; // what an agent did last is in here, also behind a copy of its requests
const HEAD_BYTES = 64 * 1024; // the job of an agent stands in its first lines
const TEXT_MAX = 16_000;
const WAITS = 'Waiting for its own command';
const STARTS = ['Agent', 'Task'];
const HANDS_OVER = 'SubagentHandback';
const NAMES_IT = `"name":"${HANDS_OVER}"`; // in the list of an agent's tools, or in a call. In a text that it read the quotes are escaped
const ONE_CUT_MS = 10_000; // Esc: the agent and the call that waited for it both say so within this

export interface End {
  at: number;
  status: 'done' | 'failed' | 'stopped';
  text: string;
  final?: true; // of a workflow: `at` is the latest it can be, it ended when it last wrote, and does not go on
}

interface Agent {
  id: string;
  name: string; // of its transcript, below the folder: its offset is kept under this
  callId: string;
  parent: string | null;
  kind: string;
  job: string;
  model?: string;
  run?: AgentRun;
  worktree?: AgentWorktree;
  depth: number;
  finished: boolean;
  metaMs: number;
  startMs: number;
  wroteMs: number;
  size: number;
  parse: ClaudeParseState;
  last: number; // the time of the last line that was read; 0: none was
  words: string; // the last it said
  report: string; // what it handed over
  hands: boolean; // it has the tool with which it hands over its report
  behind: Set<string>; // its own commands in the background, since it last handed one over
  over: Set<string>; // those of them that ended
  shown: boolean; // in the tree
  works: boolean;
  endedAt: number;
}

// What the chat's transcript has already: calls that start agents, and what it says last of the agent of each.
export interface ToldAgents {
  calls: Set<string>;
  agents: Map<string, string>;
  runs?: Map<string, string>; // of workflows -> the last call that started each
  ends: Map<string, End>; // how those ended that it knows the end of
}

export interface AgentNews {
  entries: Entry[];
  unreadable: UnreadableLine[];
  offsets: Record<string, number>;
  changed: boolean; // the tree
}

export class ClaudeOutsideAgents {
  readonly tree = new AgentTree(() => iso(this.at));
  wroteMs = 0; // when one of them last wrote anything, by the time of its file
  private readonly dir: string;
  private readonly agents = new Map<string, Agent>();
  private readonly folders = new Map<string, { ms: number; journal: number; over: number }>();
  private readonly ends = new Map<string, End>(); // by the agent's id, or the call that started it
  private readonly calls = new Set<string>(); // that started agents
  private readonly nested = new Set<string>(); // those of them that the tree has seen an agent make
  private told: ToldAgents = { calls: new Set(), agents: new Map(), ends: new Map() };
  private order = 0; // when the chat got its last one
  private leave = false; // it is new: what ended before it leaves
  private takenUp = false;
  private hasRuns = false; // of workflows
  private at = 0;
  private news: AgentNews = { entries: [], unreadable: [], offsets: {}, changed: false };

  constructor(
    readonly file: string, // of the chat
    private readonly inTranscript: () => ToldAgents,
  ) {
    this.dir = path.join(file.replace(/\.jsonl$/, ''), 'subagents');
  }

  get lastOrder(): string | undefined {
    return this.order ? iso(this.order) : undefined;
  }

  // New lines of the chat's file, which its transcript has now.
  heard(lines: readonly string[], entries: readonly ImportedTranscriptEntry[]): void {
    for (const line of lines) if (line.includes('<task-notification>') && line.includes('"type":"queue-operation"')) this.notified(line);
    this.results(entries);
    for (const { item } of entries) {
      if (item.type === 'tool_call' && STARTS.includes(item.name)) this.told.calls.add(item.callId);
      if (item.type !== 'subagent' || !item.agentId) continue; // a workflow, which stands there already
      this.told.agents.set(item.callId, item.status);
      (this.told.runs ??= new Map()).set(item.agentId, item.callId);
    }
    const order = Date.parse(entries.findLast(isOrder)?.at ?? '');
    if (!(order > this.order)) return;
    this.order = order;
    this.leave = true;
  }

  // since: when the process began that has the session open. offsets: up to where the transcript has each agent's file.
  // Missing: the chat is new here. What stands in those files up to `floor` the app wrote itself, and the agents that ended
  // before the last order are history.
  async look(since: number, offsets: Record<string, number> | undefined, floor: string | null): Promise<AgentNews> {
    this.news = { entries: [], unreadable: [], offsets: { ...offsets }, changed: false };
    const changed = await this.scan();
    const over = this.takenUp ? await this.goOn(changed, since) : await this.takeUp(since, offsets, floor);
    this.takenUp = true;
    for (const [a, end] of over.sort(([, x], [, y]) => x.at - y.at)) {
      if (end.at > this.order) this.nextMessage();
      this.ended(a, end);
    }
    // A workflow itself is no agent on the card: only the transcript says that it is over.
    for (const callId of this.told.runs?.values() ?? []) {
      const end = this.told.agents.get(callId) === 'started' && this.ends.get(callId);
      if (end) this.tell(end.at, endLine(callId, end));
    }
    this.nextMessage();
    this.waits();
    return this.news;
  }

  // What those wait for whose turn is over.
  private waits(): void {
    const under = new Map<string | null, number>();
    for (const a of this.agents.values()) if (a.works) under.set(a.parent, (under.get(a.parent) ?? 0) + 1);
    for (const a of this.agents.values()) {
      if (!a.works) continue;
      const kids = under.get(a.id);
      if (this.tree.waits(a.id, a.parse.inTurn ? null : waitsForOwn(a) ? WAITS : kids ? agentsAtWork(kids) : null)) this.news.changed = true;
    }
  }

  private async goOn(changed: ReadonlySet<Agent>, since: number): Promise<[Agent, End][]> {
    const over: [Agent, End][] = [];
    // Without `finished`, an end can have come too early.
    const list = [...this.agents.values()].filter((a) => a.works || (a.shown && !a.finished) || changed.has(a));
    for (const a of list.sort(byDepth)) {
      await this.stat(a);
      const steps = await this.read(a, this.news.offsets[a.name] ?? 0);
      const end = this.endOf(a, since);
      if (!a.works && !(a.finished && a.endedAt && a.wroteMs <= a.endedAt + AGREE_MS) && (!end || end === 'soon' || end.at > a.endedAt + AGREE_MS)) await this.begins(a);
      this.did(a, steps, steps);
      if (a.works && this.tree.sign(a.id, a.wroteMs)) this.news.changed = true;
      if (a.works && end && end !== 'soon') over.push([a, end]);
    }
    return over;
  }

  private async takeUp(since: number, offsets: Record<string, number> | undefined, floor: string | null): Promise<[Agent, End][]> {
    this.told = this.inTranscript();
    if (!this.agents.size) return [];
    const { runs, agents } = this.told;
    const lines = await claudeSinceOrder(this.file, [...(runs?.values() ?? [])].filter((callId) => agents.get(callId) === 'started'));
    this.heard(lines, parseClaudeLines(lines, BLANK, 'replace').entries);
    this.leave = false;
    this.told = this.inTranscript();
    const before = new Map<Agent, Entry[]>(); // what they did up to where the transcript is
    const over = new Map<Agent, End>();
    const shown = new Set<Agent>();
    const show = (a: Agent) => {
      for (let at: Agent | undefined = a; at && !shown.has(at); at = this.agents.get(at.parent ?? '')) shown.add(at);
    };
    const upTo = (a: Agent) => (offsets ? (offsets[a.name] ?? 0) : a.size);
    for (const a of this.agents.values()) {
      await this.stat(a);
      const knew = this.told.ends.get(a.callId);
      if (knew && knew.at >= a.wroteMs - AGREE_MS && !((this.ends.get(a.callId)?.at ?? 0) >= knew.at)) this.ends.set(a.callId, knew);
      if (a.wroteMs >= since && !(a.finished && (await this.handedOver(a)))) before.set(a, await this.read(a, 0, upTo(a)));
      const end = this.endOf(a, since);
      if (end && end !== 'soon') over.set(a, end);
      if (end && end !== 'soon' && end.at <= this.order) a.endedAt = end.at;
      else show(a);
    }
    // While one works, those that ended since it began are part of the same work. Of the others the app knows those of the day.
    const began = Math.floor(Math.min(...[...this.agents.values()].filter((a) => !over.has(a)).map((a) => a.startMs))); // the times of files have parts of a millisecond
    const past = new Set([...over].filter(([a, end]) => !shown.has(a) && end.at >= began).sort(([, x], [, y]) => y.at - x.at).slice(0, KEPT).map(([a]) => a));
    past.forEach(show);
    for (const a of [...this.agents.values()].sort(byDepth)) {
      const from = past.has(a) ? Math.max(0, upTo(a) - TAIL_BYTES) : 0;
      const old = !shown.has(a) ? [] : (before.get(a) ?? (await this.read(a, from, upTo(a), from > 0)));
      const fresh = await this.read(a, upTo(a));
      if (shown.has(a)) await this.begins(a, over.has(a));
      this.did(a, [...old, ...fresh], offsets ? fresh : old.filter((e) => !floor || e.at > floor).slice(-FIRST_STEPS));
    }
    return [...over].flatMap(([a]) => {
      const end = this.endOf(a, since);
      return shown.has(a) && end && end !== 'soon' ? [[a, end]] : [];
    });
  }

  /* ---------- the files ---------- */

  // Those whose file about them is new or was replaced.
  private async scan(): Promise<Set<Agent>> {
    const changed = new Set<Agent>();
    await this.folder('', changed);
    if (this.hasRuns)
      for (const run of await fs.readdir(path.join(this.dir, 'workflows')).catch(() => [])) {
        await this.folder(path.join('workflows', run), changed);
        await this.journal(path.join('workflows', run));
        await this.runOver(run);
      }
    return changed;
  }

  // One look at the time of a folder while nothing starts or ends in it.
  private async folder(sub: string, changed: Set<Agent>): Promise<void> {
    const dir = path.join(this.dir, sub);
    const known = this.folders.get(sub);
    const st = await fs.stat(dir).catch(() => null);
    if (!st || st.mtimeMs === known?.ms) return;
    const names: string[] = await fs.readdir(dir).catch(() => []);
    let ms = st.mtimeMs;
    for (const name of names) {
      const id = /^agent-(.+)\.meta\.json$/.exec(name)?.[1];
      if (!id) continue;
      const file = path.join(dir, name);
      const at = await fs.stat(file).catch(() => null);
      const a = this.agents.get(id);
      if (!at || at.mtimeMs === a?.metaMs) continue;
      const about = await fs.readFile(file, 'utf8').then((t) => JSON.parse(t) as Json).catch(() => null);
      if (about) changed.add(this.about(a, id, path.join(sub, `agent-${id}.jsonl`), about, at.mtimeMs));
      else ms = 0; // again at the next look
    }
    this.folders.set(sub, { ms, journal: known?.journal ?? 0, over: known?.over ?? 0 });
    this.hasRuns ||= names.includes('workflows');
  }

  private about(known: Agent | undefined, id: string, name: string, about: Json, metaMs: number): Agent {
    const word = (x: unknown) => (typeof x === 'string' ? x : '');
    const run = /^workflows\/([^/]+)\//.exec(name)?.[1];
    const finished = about.finished === true;
    if (known) {
      if (known.finished && !finished) for (const key of [id, known.callId]) this.ends.delete(key); // it was woken
      return Object.assign(known, { finished, metaMs });
    }
    const a: Agent = {
      id,
      name,
      callId: word(about.toolUseId) || id,
      parent: word(about.parentAgentId) || null,
      kind: word(about.agentType),
      job: word(about.description),
      ...modelOf(about),
      ...worktreeOf(about),
      ...(run ? { run: runOf(path.dirname(this.dir), run, about) } : {}),
      depth: Number(about.spawnDepth) || 1,
      finished,
      metaMs,
      startMs: metaMs,
      wroteMs: metaMs,
      size: 0,
      parse: BLANK,
      last: 0,
      words: '',
      report: '',
      hands: false,
      behind: new Set(),
      over: new Set(),
      shown: false,
      works: false,
      endedAt: 0,
    };
    this.agents.set(id, a);
    this.calls.add(a.callId);
    return a;
  }

  private async stat(a: Agent): Promise<void> {
    const st = await fs.stat(path.join(this.dir, a.name)).catch(() => null);
    if (!st) return;
    this.wroteMs = Math.max(this.wroteMs, st.mtimeMs);
    Object.assign(a, { wroteMs: Math.max(st.mtimeMs, a.finished ? 0 : a.metaMs), size: st.size, startMs: Math.min(a.startMs, st.birthtimeMs || st.mtimeMs) });
  }

  // It gave its report, and started nothing in the background after that: `finished` is true then.
  private async handedOver(a: Agent): Promise<boolean> {
    const { lines } = await linesIn(path.join(this.dir, a.name), Math.max(0, a.size - TAIL_BYTES), a.size);
    const at = lines.findLastIndex((l) => l.includes(NAMES_IT) && l.includes('"type":"assistant"'));
    return at >= 0 && !lines.slice(at).some((l) => /\bbackground\b.{0,10}\bID: /.test(l)); // else it was woken since
  }

  // The steps in a part of an agent's own transcript. cut: it begins within a line.
  private async read(a: Agent, from: number, to = a.size, cut = false): Promise<Entry[]> {
    if (to <= from) {
      this.news.offsets[a.name] ??= from;
      return [];
    }
    const start = Math.max(from, to - TRANSCRIPT_MAX_BYTES);
    const { lines, end } = await linesIn(path.join(this.dir, a.name), start, to, cut || start > from);
    this.news.offsets[a.name] = end;
    const { entries, unreadable, state } = parseClaudeLines(lines, a.parse, 'append', a.callId);
    a.parse = state;
    a.last = Math.max(a.last, Date.parse(state.lastAt));
    this.news.unreadable.push(...unreadable.map((u) => u.line));
    this.results(entries);
    for (const line of lines) {
      a.hands ||= line.includes(NAMES_IT);
      if (line.includes('<task-notification>') && line.includes('<status>')) for (const [, id] of line.matchAll(/<task-id>([\w-]+)</g)) a.over.add(id!);
    }
    const steps: Entry[] = [];
    for (const { at, item, ran } of entries) {
      if (item.type === 'assistant_text') a.words = item.text;
      else if (item.type === 'note' && item.text === INTERRUPTED_THERE) this.ends.set(a.id, { at: Date.parse(at), status: 'stopped', text: '' });
      else if (item.type === 'tool_call' || item.type === 'tool_result') steps.push({ at, item, ...(ran ? { ran } : {}) });
      if (item.type === 'tool_result') {
        const [, id] = /^Command .{0,80}?\bID: ([\w-]+)/.exec(item.text) ?? [];
        if (id) a.behind.add(id);
        const [, stopped] = /Successfully stopped task: ([\w-]+)/.exec(item.text) ?? [];
        if (stopped) a.over.add(stopped);
      }
      if (item.type === 'tool_call' && item.name === HANDS_OVER) {
        a.words = a.report = String((item.input as Json | null)?.message ?? a.words);
        a.behind.clear();
      }
    }
    return steps;
  }

  private async journal(sub: string): Promise<void> {
    const file = path.join(this.dir, sub, 'journal.jsonl');
    const folder = this.folders.get(sub);
    const st = await fs.stat(file).catch(() => null);
    if (!st || !folder || st.size <= folder.journal) return;
    const { lines, end } = await linesIn(file, folder.journal, st.size);
    folder.journal = end;
    for (const line of lines) {
      const l = json(line);
      if (l?.type !== 'result') continue;
      this.ends.set(String(l.agentId), { at: st.mtimeMs, final: true, status: 'done', text: capText(typeof l.result === 'string' ? l.result : JSON.stringify(l.result ?? ''), TEXT_MAX) });
    }
  }

  // A run that is over leaves none of its agents at work, also when somebody stopped it.
  private async runOver(run: string): Promise<void> {
    const folder = this.folders.get(path.join('workflows', run));
    const file = path.join(path.dirname(this.dir), 'workflows', `${run}.json`);
    const st = await fs.stat(file).catch(() => null);
    if (!st || !folder || st.mtimeMs === folder.over) return;
    const about = await fs.readFile(file, 'utf8').then(json).catch(() => null);
    if (!about) return; // half written: at the next look
    folder.over = st.mtimeMs;
    const status = /^(killed|stopped)$/.test(String(about.status)) ? 'stopped' : 'failed';
    for (const a of this.agents.values()) if (a.run?.id === run && !this.ends.get(a.id)?.final && (this.ends.get(a.id)?.at ?? -Infinity) < a.last - AGREE_MS) this.ends.set(a.id, { at: st.mtimeMs, status, text: '' });
  }

  // The job it was given, for a chat whose transcript does not go back to the call.
  private async jobOf(a: Agent): Promise<string> {
    const { lines } = await linesIn(path.join(this.dir, a.name), 0, HEAD_BYTES);
    const first = lines.map(json).find((l) => l?.type === 'user' && typeof l.message?.content === 'string');
    return capText(first?.message.content ?? '', TEXT_MAX);
  }

  /* ---------- what they say ---------- */

  private notified(line: string): void {
    const l = json(line);
    const end = l?.operation === 'enqueue' ? notified(l.content) : null;
    if (!end) return;
    const { id, callId, status, text } = end;
    for (const key of [id, callId]) if (key) this.ends.set(key, { at: Date.parse(l!.timestamp) || Date.now(), status, text });
  }

  // A call that waits for its agent has its result when that has ended.
  private results(entries: readonly Entry[]): void {
    for (const { at, item } of entries) {
      if (item.type === 'tool_call' && STARTS.includes(item.name)) this.calls.add(item.callId);
      if (item.type !== 'tool_result' || !this.calls.has(item.callId) || item.text.startsWith('Async agent launched')) continue;
      const cut = !item.ok && cutByUser(item.text);
      this.ends.set(item.callId, { at: Date.parse(at), status: item.ok ? 'done' : cut ? 'stopped' : 'failed', text: cut ? '' : item.text });
    }
  }

  // Null: it works. Soon: it has ended, and how will be known in a moment.
  private endOf(a: Agent, since: number): End | 'soon' | null {
    const end = this.saidOf(a);
    if (a.wroteMs < since) return end ?? { at: a.wroteMs, status: 'failed', text: '' };
    // The CLI says done whenever a turn of it ends, also when it only waits for a command and goes on after that.
    return end && end !== 'soon' && end.status === 'done' && !end.final && waitsForOwn(a) ? null : end;
  }

  private saidOf(a: Agent): End | 'soon' | null {
    const [x, y] = [this.ends.get(a.id), this.ends.get(a.callId)];
    if (x?.final) return Object.assign(x, { at: Math.min(x.at, a.last || a.wroteMs) });
    const [old, late] = x && y && x.at > y.at ? [y, x] : [x, y];
    // The call fails because somebody stopped the agent: that is what happened.
    const said = old?.status === 'stopped' && late && late.status !== 'done' && late.at - old.at < ONE_CUT_MS ? old : (late ?? old);
    if (a.finished) {
      if (said && said.at >= a.last - AGREE_MS) return said;
      if (a.metaMs > this.order && Date.now() - a.metaMs < AGREE_MS) return 'soon';
      return { at: Math.min(a.metaMs, a.wroteMs), status: 'done', text: a.words };
    }
    // Written to again, it goes on. The file about it says nothing here: the CLI can replace it seconds after the end.
    return said && said.at >= a.last ? said : null;
  }

  /* ---------- the tree and the transcript ---------- */

  // The call that started the workflow whose agent this is: its folder has the name of the run.
  private runOf(a: Agent): string | null {
    const [folder, run] = a.name.split(path.sep);
    return (folder === 'workflows' && this.told.runs?.get(run!)) || null;
  }

  // It works, for the first time or again. over: it has ended since, before the app looked.
  private async begins(a: Agent, over = false): Promise<void> {
    const at = this.takenUp && a.endedAt ? Date.now() : a.startMs;
    const by = this.agents.get(a.parent ?? '');
    const call = (subagentOf: string | null, prompt?: string): TranscriptItem => ({ type: 'tool_call', callId: a.callId, name: 'Agent', input: { description: a.job, subagent_type: a.kind, ...(prompt ? { prompt } : {}) }, subagentOf });
    this.at = at;
    if (!a.shown && !this.nested.has(a.callId)) {
      this.tree.follow(call(by?.works ? by.callId : null));
      this.tree.follow({ type: 'tool_result', callId: a.callId, ok: true, text: '' }); // whoever made the call goes on
    }
    const started: TranscriptItem = { type: 'subagent', callId: a.callId, status: 'started', description: a.job, agentId: a.id, kind: a.kind, ...(a.model ? { model: a.model } : {}), ...(a.run ? { run: a.run } : {}), ...(a.worktree ? { worktree: a.worktree } : {}) };
    this.tree.follow(started);
    a.shown = a.works = this.news.changed = true;
    if (!this.told.calls.has(a.callId)) this.tell(at, call(by?.callId ?? this.runOf(a), await this.jobOf(a)));
    const told = this.told.agents.get(a.callId);
    if (told !== 'started' && !(over && told)) this.tell(at, started);
  }

  // all: what it did as far as this app has not seen it. fresh: what the transcript does not have.
  private did(a: Agent, all: readonly Entry[], fresh: readonly Entry[]): void {
    for (const { at, item, ran } of fresh) this.tell(Date.parse(at), item, ran);
    if (!a.works) return;
    for (const { at, item } of all) {
      this.at = Date.parse(at);
      if (item.type === 'tool_call' && STARTS.includes(item.name)) this.nested.add(item.callId);
      if (this.tree.follow(item)) this.news.changed = true;
    }
  }

  private ended(a: Agent, end: End): void {
    this.at = a.endedAt = end.at;
    a.works = false;
    a.parse = BLANK;
    a.behind.clear();
    if (!isAnswer(end.text)) end.text = a.report;
    const item = endLine(a.callId, end);
    this.tree.follow(item);
    this.news.changed = true;
    if (this.told.agents.get(a.callId) === 'started') this.tell(end.at, item);
    end.text = '';
  }

  private nextMessage(): void {
    if (!this.leave) return;
    this.leave = false;
    if (!this.tree.shown) return;
    const stay = this.tree.nextMessage(iso(this.order));
    this.news.changed = true;
    for (const a of this.agents.values()) {
      if (!a.shown || stay.has(a.id)) continue;
      a.shown = false;
      this.nested.delete(a.callId);
    }
  }

  private tell(at: number, item: TranscriptItem, ran?: Entry['ran']): void {
    if (item.type === 'tool_call' && STARTS.includes(item.name)) this.told.calls.add(item.callId);
    if (item.type === 'subagent') this.told.agents.set(item.callId, item.status);
    this.news.entries.push({ at: iso(at), item, ...(ran ? { ran } : {}) });
  }
}

// Its turn can be over, but it has not handed over its report: it goes on when its command ends.
const waitsForOwn = (a: Agent): boolean => a.hands && [...a.behind].some((id) => !a.over.has(id));
const iso = (ms: number): string => new Date(ms).toISOString();
const byDepth = (a: Agent, b: Agent): number => a.depth - b.depth || a.startMs - b.startMs;

function json(line: string): Json | null {
  try {
    return JSON.parse(line) as Json;
  } catch {
    return null;
  }
}

// The whole lines in a part of a file, and where the last one ends. cut: the part begins within one.
async function linesIn(file: string, from: number, to: number, cut = false): Promise<{ lines: string[]; end: number }> {
  const handle = await fs.open(file, 'r').catch(() => null);
  if (!handle) return { lines: [], end: from };
  try {
    const buf = Buffer.alloc(to - from);
    const { bytesRead } = await handle.read(buf, 0, buf.length, from);
    const end = buf.subarray(0, bytesRead).lastIndexOf(0x0a) + 1;
    const lines = buf.subarray(0, end).toString('utf8').split('\n').slice(0, -1);
    return { lines: cut ? lines.slice(1) : lines, end: from + end };
  } finally {
    await handle.close();
  }
}

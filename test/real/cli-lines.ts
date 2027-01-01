// The session files of the chats on this Mac as npm run cli-check sees them: which kinds of line there are, which fields
// they have and of what type, and how many. Read only. What stands in a line is counted and forgotten: no value, text, path
// or name of a chat is kept, and a name that the CLI's own program does not have is not shown either.
import fs from 'node:fs';
import path from 'node:path';
import { BLANK, parseClaudeLines } from '../../src/engine/adapters/claude-history.js';
import { parseGeminiLines, type GeminiParseState } from '../../src/engine/adapters/gemini-log.js';
import type { ImportedTranscriptEntry } from '../../src/engine/adapters/types.js';
import type { UnreadableLine } from '../../src/engine/adapters/unreadable.js';
import type { Known } from './cli-shapes.js';

type Json = Record<string, any>;
type Group = 'chat' | 'agent';
// How many files of each group have it.
class Files {
  readonly n = { chat: 0, agent: 0 };
  private last = '';
  add(group: Group, file: string): void {
    if (file !== this.last) this.n[group]++;
    this.last = file;
  }
}
interface Field extends Files {
  types: Map<string, number>; // -> how many
}
interface Kind extends Files {
  lines: number;
  fields: Map<string, Field>;
  odd: Map<string, number>; // a field with a value that the app does not know -> how many
  ended: Map<string, Files>; // a tool -> the files with a result of it that came to its end
}
export interface Counts extends Files {
  lines: number;
  kinds: Map<string, Kind>;
}
export interface Look {
  files: number; // looked at
  now: Counts; // lines of the installed version
  before: Counts; // of the versions that the app was tested with
  unreadable: Map<string, number>; // by the app's own readers, of the installed version
  got: { prompts: number; replies: number; calls: number; results: number }; // what they took from it
}

const newLook = (files: number): Look => {
  const none = (): Counts => Object.assign(new Files(), { lines: 0, kinds: new Map() });
  return { files, now: none(), before: none(), unreadable: new Map(), got: { prompts: 0, replies: 0, calls: 0, results: 0 } };
};
const add = (to: Map<string, number>, key: string, n = 1) => to.set(key, (to.get(key) ?? 0) + n);
const isJson = (x: unknown): x is Json => !!x && typeof x === 'object' && !Array.isArray(x);
const typeOf = (x: unknown): string => (Array.isArray(x) ? 'array' : typeof x);

interface From {
  group: Group;
  file: string;
}
function count(to: Counts, known: Known, from: From, kind: string, body: unknown, ended?: string): void {
  const k: Kind = to.kinds.get(kind) ?? Object.assign(new Files(), { lines: 0, fields: new Map(), odd: new Map(), ended: new Map() });
  to.kinds.set(kind, k);
  to.add(from.group, from.file);
  k.add(from.group, from.file);
  k.lines++;
  if (ended) {
    const files = k.ended.get(ended) ?? new Files();
    k.ended.set(ended, files);
    files.add(from.group, from.file);
  }
  const shape = known.shapes.get(kind);
  if (!shape || !isJson(body)) return;
  for (const [name, value] of Object.entries(body)) {
    if (value === null) continue; // the same as none, for a reader
    const field = shape.reads.get(name);
    if (!field && !shape.ignores) continue;
    const f: Field = k.fields.get(name) ?? Object.assign(new Files(), { types: new Map() });
    k.fields.set(name, f);
    f.add(from.group, from.file);
    add(f.types, typeOf(value));
    if (field?.values && typeof value === 'string' && !field.values.includes(value)) add(k.odd, name);
  }
}

/* ---------- the files ---------- */

interface Found {
  file: string;
  ms: number;
}
const list = (dir: string): string[] => {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
};
const found = (file: string): Found[] => {
  const st = fs.statSync(file, { throwIfNoEntry: false });
  return st?.isFile() ? [{ file, ms: st.mtimeMs }] : [];
};
// Of each account in turn: a busy one must not hide the others, as each can run another version.
function newest(accounts: Found[][], most: number): string[] {
  const ranked = accounts.flatMap((files) => files.sort((a, b) => b.ms - a.ms).map((f, rank) => ({ ...f, rank })));
  return ranked.sort((a, b) => a.rank - b.rank || b.ms - a.ms).slice(0, most).map((f) => f.file);
}
// Accounts may share a folder.
const folders = (dirs: string[]): string[] => [...new Set(dirs.filter((d) => fs.existsSync(d)).map((d) => fs.realpathSync(d)))];

// The whole lines, a chunk at a time: a session file can have hundreds of MB. One that the CLI still writes has no end yet.
async function* linesOf(file: string): AsyncGenerator<string> {
  let rest: Buffer[] = [];
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1024 * 1024 }) as AsyncIterable<Buffer>) {
    let from = 0;
    for (let end = chunk.indexOf(0x0a); end >= 0; end = chunk.indexOf(0x0a, from)) {
      rest.push(chunk.subarray(from, end));
      yield Buffer.concat(rest).toString('utf8');
      rest = [];
      from = end + 1;
    }
    if (from < chunk.length) rest.push(chunk.subarray(from));
  }
}

function json(text: string): Json | null {
  try {
    const value: unknown = JSON.parse(text);
    return isJson(value) ? value : null;
  } catch {
    return null;
  }
}
const readJson = (file: string): Json | null => {
  try {
    return json(fs.readFileSync(file, 'utf8'));
  } catch {
    return null; // gone since
  }
};

/* ---------- claude ---------- */

// Tools whose input or result the adapters read. No other is named: it can be of an MCP server of the user's.
const TOOLS = ['Agent', 'Bash', 'Edit', 'Write', 'SendMessage', 'SubagentHandback'];
const RESULTS = ['Edit', 'Write', 'SendMessage'];
const BATCH = 500;

// calls: the calls of these tools in this file that have no result yet.
function countClaude(to: Counts, known: Known, from: From, m: Json, calls: Map<string, string>): void {
  const c = (kind: string, body: unknown) => count(to, known, from, kind, body);
  to.lines++;
  c(m.type === 'system' ? `system/${m.subtype}` : m.type === 'attachment' ? `attachment/${m.attachment?.type}` : String(m.type), m);
  if (isJson(m.origin)) c(`origin/${m.origin.kind}`, m.origin);
  if (m.compactMetadata) c('compact metadata', m.compactMetadata);
  if (m.type === 'attachment' && m.attachment?.type === 'queued_command') {
    c('queued command', m.attachment);
    if (isJson(m.attachment.origin)) c(`origin/${m.attachment.origin.kind}`, m.attachment.origin);
  }
  if ((m.type !== 'user' && m.type !== 'assistant') || !isJson(m.message)) return;
  if (m.message.model === '<synthetic>') return; // the CLI's own words, with a shape of their own
  c(`${m.type} message`, m.message);
  if (isJson(m.message.usage)) c('assistant usage', m.message.usage);
  const blocks: unknown[] = Array.isArray(m.message.content) ? m.message.content : [];
  for (const b of blocks) {
    if (!isJson(b)) continue;
    c(`${m.type} block ${b.type}`, b);
    if (b.type === 'tool_use' && TOOLS.includes(b.name)) {
      c(`input of ${b.name}`, b.input);
      if (RESULTS.includes(b.name)) calls.set(b.id, b.name);
    }
    const tool = b.type === 'tool_result' && calls.get(b.tool_use_id);
    if (tool && blocks.length === 1 && !b.is_error && isJson(m.toolUseResult)) c(`result of ${tool}`, m.toolUseResult);
  }
}

function took(look: Look, { entries, unreadable }: { entries: ImportedTranscriptEntry[]; unreadable: { line: UnreadableLine }[] }): void {
  for (const { line } of unreadable) add(look.unreadable, `${line.type}\n${line.why}`);
  for (const { item } of entries) {
    if (item.type === 'user_text') look.got.prompts++;
    else if (item.type === 'assistant_text') look.got.replies++;
    else if (item.type === 'tool_call') look.got.calls++;
    else if (item.type === 'tool_result') look.got.results++;
  }
}

// At most 200 files: chats, their subagents, and what the CLI keeps beside them.
export async function lookAtClaude(roots: string[], version: string, tested: readonly string[], known: Known): Promise<Look> {
  const all = folders(roots.map((r) => path.join(r, 'projects'))).map((projects) => {
    const chats: Found[] = [];
    const agents: Found[] = [];
    const journals: Found[] = [];
    for (const folder of list(projects))
      for (const name of list(path.join(projects, folder))) {
        const at = path.join(projects, folder, name);
        if (name.endsWith('.jsonl')) {
          if (!name.startsWith('agent-')) chats.push(...found(at));
          continue;
        }
        const dir = path.join(at, 'subagents');
        for (const d of [dir, ...list(path.join(dir, 'workflows')).map((run) => path.join(dir, 'workflows', run))])
          for (const f of list(d)) {
            if (/^agent-.+\.jsonl$/.test(f)) agents.push(...found(path.join(d, f)));
            else if (f === 'journal.jsonl') journals.push(...found(path.join(d, f)));
          }
      }
    return { chats, agents, journals };
  });
  const records = folders(roots.map((r) => path.join(r, 'sessions'))).map((dir) => list(dir).filter((n) => n.endsWith('.json')).flatMap((n) => found(path.join(dir, n))));
  const of200 = (what: 'chats' | 'agents' | 'journals', most: number) => newest(all.map((a) => a[what]), most);
  const picked = { chats: of200('chats', 100), agents: of200('agents', 40), journals: of200('journals', 10), records: newest(records, 10) };
  const abouts = picked.agents.map((f) => f.replace(/\.jsonl$/, '.meta.json')).filter((f) => fs.existsSync(f));
  const look = newLook(picked.chats.length + picked.agents.length + abouts.length + picked.journals.length + picked.records.length);
  const of = (v: unknown): Counts | null => (v === version ? look.now : typeof v === 'string' && tested.includes(v) ? look.before : null);

  const versionIn = new Map<string, string>(); // folder of agents -> the last version that wrote there
  for (const file of [...picked.chats, ...picked.agents]) {
    const calls = new Map<string, string>();
    const agent = picked.agents.includes(file) ? 'agent' : null;
    const from: From = { group: agent ?? 'chat', file };
    let own: string[] = []; // lines of the installed version, for the app's reader
    let state = BLANK;
    let last: string | null = null;
    let waiting: { m: Json | null; line: string }[] = []; // a line without a version is of the version that the next one names
    const read = () => {
      const r = parseClaudeLines(own, state, 'append', agent);
      took(look, r);
      state = r.state;
      own = [];
    };
    const flush = () => {
      const to = of(last);
      for (const { m, line } of waiting) {
        if (to && m) countClaude(to, known, from, m, calls);
        if (to === look.now) own.push(line);
      }
      waiting = [];
      if (own.length >= BATCH) read();
    };
    for await (const line of linesOf(file)) {
      if (!line.trim()) continue;
      const m = json(line);
      waiting.push({ m, line });
      if (typeof m?.version !== 'string') continue;
      last = m.version;
      flush();
    }
    flush();
    if (own.length) read();
    if (!agent || !last) continue;
    versionIn.set(path.dirname(file), last);
    const about = readJson(file.replace(/\.jsonl$/, '.meta.json'));
    const to = of(last);
    if (about && to) count(to, known, from, 'agent file', about);
  }
  for (const file of picked.journals) {
    const to = of(versionIn.get(path.dirname(file)));
    if (to) for await (const line of linesOf(file)) count(to, known, { group: 'agent', file }, `journal/${json(line)?.type}`, json(line));
  }
  for (const file of picked.records) {
    const r = readJson(file);
    const to = of(r?.version);
    if (to) count(to, known, { group: 'chat', file }, 'session record', r);
  }
  return look;
}

/* ---------- agy ---------- */

// agy names no version in its log: a line counts for the installed one when its step began after that was installed.
export async function lookAtAgy(brains: string[], installedMs: number, known: Known): Promise<Look> {
  const all = folders(brains).map((brain) => {
    const logs: Found[] = [];
    const abouts: Found[] = [];
    for (const session of list(brain)) {
      const dir = path.join(brain, session, '.system_generated');
      logs.push(...found(path.join(dir, 'logs/transcript_full.jsonl')));
      for (const f of list(path.join(dir, 'subagents'))) if (f.endsWith('.json')) abouts.push(...found(path.join(dir, 'subagents', f)));
    }
    return { logs, abouts };
  });
  const picked = { logs: newest(all.map((a) => a.logs), 160), abouts: newest(all.map((a) => a.abouts), 40) };
  const look = newLook(picked.logs.length + picked.abouts.length);
  for (const file of picked.logs) {
    const own: string[] = [];
    const from: From = { group: 'chat', file };
    let to = look.before;
    let calls: string[] = []; // the tools that have no result yet: results come in the order of the calls
    for await (const line of linesOf(file)) {
      if (!line.trim()) continue;
      const l = json(line);
      const at = Date.parse(l?.created_at);
      if (at) to = at >= installedMs ? look.now : look.before;
      if (to === look.now) own.push(line);
      if (!l) continue;
      to.lines++;
      if (l.type === 'USER_INPUT') calls = [];
      const tool = l.type === 'GENERIC' ? calls.shift() : undefined;
      count(to, known, from, String(l.type), l, l.status === 'DONE' ? tool : undefined);
      for (const call of Array.isArray(l.tool_calls) ? l.tool_calls : []) {
        count(to, known, from, 'call', call);
        calls.push(String(call?.name));
      }
    }
    const blank: GeminiParseState = { lastAt: new Date(0).toISOString(), inTurn: false, step: null, calls: [], tasks: [], seenKeys: [] };
    if (own.length) took(look, parseGeminiLines(own, 'session', blank, 'append'));
  }
  for (const file of picked.abouts) {
    const about = readJson(file);
    const to = fs.statSync(file).mtimeMs >= installedMs ? look.now : look.before;
    if (!about) continue;
    const from: From = { group: 'agent', file };
    count(to, known, from, 'subagent file', about);
    count(to, known, from, 'subagent descriptor', about.subagentDescriptor);
  }
  return look;
}

/* ---------- what is different ---------- */

export interface Findings {
  broken: string[];
  added: string[]; // what the app passes over
  gone: string[]; // names that no part of the app reads
  unseen: string[]; // what the app reads and none of these lines had: not checked
  needs: { field: string; tool: string }[]; // of those, the ones that only a result of this tool can show
}

const MISSING = 0.05; // a field that each line should have: more of them without it is no accident
const CHANCE = 0.01; // that none of these files has it, by how many files of the versions before did: below this it is gone

// inProgram: is this name in the CLI's own program? Another one is the user's, or nobody knows whose, and is not shown.
export function compare({ now, before, unreadable }: Look, known: Known, inProgram: (name: string) => boolean): Findings {
  const out: Findings = { broken: [], added: [], gone: [], unseen: [], needs: [] };
  const safe = (name: string): string => (/^[\w.-]{1,40}$/.test(name) && inProgram(name) ? name : '(a name that is not shown)');
  // The first part of a kind is ours: "attachment/", "user block ".
  const shown = (kind: string): string => kind.replace(/[^/ ]*$/, safe);
  const newKinds = new Map<string, number>();
  for (const [kind, k] of now.kinds) if (!known.kinds.has(kind)) add(newKinds, shown(kind), k.lines);
  for (const [kind, n] of newKinds) out.added.push(`${kind}: a new kind, ${n}`);

  for (const [kind, shape] of known.shapes) {
    const k = now.kinds.get(kind);
    const old = before.kinds.get(kind);
    const reads = `${shape.by} reads it`;
    if (!k) {
      const gone = goneFrom(old, before, now);
      if (gone) out.broken.push(`${kind}: ${gone} (${reads})`);
      else out.unseen.push(kind);
      continue;
    }
    for (const name of [...shape.reads.keys(), ...(shape.ignores ?? [])]) {
      const field = shape.reads.get(name);
      const f = k.fields.get(name);
      const without = k.lines - total(f);
      const tool = shape.onlyOf.get(name);
      const gone = !f && (tool ? goneOf(tool, k.ended.get(tool)) : goneFrom(old?.fields.get(name), old, k));
      if (field?.must && without > k.lines * MISSING) out.broken.push(`${kind}.${name}: missing in ${without} of ${k.lines} (${reads})`);
      else if (gone) (field ? out.broken : out.gone).push(`${kind}.${name}: ${gone}${field ? ` (${reads})` : ''}`);
      if (!field) continue;
      if (tool && !f && !gone) {
        out.unseen.push(`${kind}.${name}`);
        out.needs.push({ field: `${kind}.${name}`, tool });
      }
      for (const [type, n] of f?.types ?? []) if (!field.types.includes(type)) out.broken.push(`${kind}.${name}: ${type} instead of ${field.types.join(' or ')}, ${n} of ${k.lines} (${reads})`);
      const odd = k.odd.get(name);
      if (odd) out.added.push(`${kind}.${name}: a value that the app does not know, ${odd} of ${k.lines} (${reads})`);
    }
    const fresh = new Map<string, number>();
    for (const [name, f] of k.fields) {
      if (shape.reads.has(name) || shape.ignores?.has(name)) continue;
      const as = `${kind}.${safe(name)} (${[...f.types.keys()].join(' or ')})`;
      fresh.set(as, Math.max(fresh.get(as) ?? 0, total(f))); // several names can be one that is not shown
    }
    for (const [name, n] of fresh) out.added.push(`${name}: a new field, ${n} of ${k.lines}`);
  }
  for (const [line, n] of unreadable) {
    const [type, why] = line.split('\n') as [string, string];
    out.broken.push(`the app could not read ${n} of type ${known.kinds.has(type) || type === 'none' ? type : safe(type)}: ${why}`);
  }
  return out;
}

const total = (f: Field | undefined): number => [...(f?.types.values() ?? [])].reduce((a, b) => a + b, 0);

// It is in none of the lines, and only the results of this tool have it. Null: no such result came to its end, so nobody knows.
const goneOf = (tool: string, ended: Files | undefined): string | null =>
  ended ? `gone, ${ended.n.chat + ended.n.agent} of the files have a ${tool} that came to its end, and none has it` : null;

// It is in none of the files of the installed version (`now`). Could that be chance? Null: yes.
function goneFrom(it: Files | undefined, before: Files | undefined, now: Files): string | null {
  if (!it || !before) return null;
  const chance = (['chat', 'agent'] as const).reduce((p, g) => p * (before.n[g] ? (1 - it.n[g] / before.n[g]) ** now.n[g] : 1), 1);
  const files = (f: Files) => f.n.chat + f.n.agent;
  return chance < CHANCE ? `gone, it was in ${files(it)} of ${files(before)} files of the versions before and is in none of ${files(now)}` : null;
}

// What the CLIs themselves wrote down about the chats of this run. Read only, and only the files of chats that worked in the
// run's own folders or that these chats started. It shares no code with the app: what the app gets wrong must not be wrong
// here in the same way.
import fs from 'node:fs';
import path from 'node:path';

type Json = Record<string, any>;

export interface Tokens {
  fresh: number; // read by the model for the first time
  cached: number; // read again
  out: number;
}
export interface Said {
  text: string;
  at: string;
  order: string | null; // the order it belongs to
}
export interface Call extends Said {
  id: string | null; // agy gives none
  name: string;
  input: Json;
  result: string | null; // null: it never came
  failed: boolean;
}
export interface FileAgent {
  id: string;
  parentId: string | null; // the agent that started it; null: the chat
  name: string;
  end: 'answer' | 'stopped' | 'cut'; // stopped: the user, or a master, interrupted it. cut: its file just ends.
  at: string;
  order: string | null;
}
export interface FileSession {
  provider: 'claude' | 'gemini';
  root: string; // the folder of its account
  file: string;
  sessionId: string;
  prompts: Said[];
  wakes: Said[]; // turns that nobody's words began: a subagent in the background reported
  calls: Call[]; // of the chat itself, not of its agents
  words: Said[]; // what it said
  agents: FileAgent[];
  end: 'answer' | 'limit' | 'cut' | null; // how its last turn ended; null: it had none
  spent: { order: string | null; agent: boolean; model: string; tokens: Tokens }[]; // one per reply of the model
}

// An order begins a line. In the middle of one, a note of the app's or another order quotes it.
export const orderIn = (text: string): string | null => /^Order ([A-Z]\d+)\./m.exec(text)?.[1] ?? null;
const lines = (file: string): Json[] =>
  (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '').split('\n').flatMap((l) => {
    try {
      return l ? [JSON.parse(l) as Json] : [];
    } catch {
      return []; // half written
    }
  });
const textOf = (content: unknown): string => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((b: Json) => b.text ?? '').join('\n') : '');
const list = (dir: string): string[] => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);

/* ---------- Claude ---------- */

export const claudeRoot = (configDir: string | null, home: string): string => configDir ?? path.join(home, '.claude');
const claudeFolder = (cwd: string): string => fs.realpathSync(cwd).replace(/[^a-zA-Z0-9]/g, '-');
// Lines that the CLI writes as the user's, and no one gave it.
// What a subagent in the background brings, as a line of the user's: its report begins a turn (in one that runs, it is an
// attachment). Behind that comes a notice, which the CLI answers by itself. Before 2.1.354 there was only the notice.
const REPORT = /<agent-message from="([^"]+)"/;
const NOTICE = /^\s*<task-notification>[^]*?<task-id>([^<]+)</;
const NO_PROMPT = /^\s*(<task-notification>|<agent-message|<command-|<local-command|<system-reminder>|\[Request interrupted)/;

// Every session of an account in one of these folders. roots: the folders of all accounts, as a chat can come from another.
export function claudeSessions(root: string, folders: string[], roots: string[]): FileSession[] {
  return folders.flatMap((cwd) => {
    const dir = path.join(root, 'projects', claudeFolder(cwd));
    return list(dir).flatMap((f) => (f.endsWith('.jsonl') ? [claudeSession(root, path.join(dir, f), roots)] : []));
  });
}

function claudeSession(root: string, file: string, roots: string[]): FileSession {
  const s: FileSession = { provider: 'claude', root, file, sessionId: path.basename(file, '.jsonl'), prompts: [], wakes: [], calls: [], words: [], agents: [], end: null, spent: [] };
  const all = lines(file);
  const old = takenAlong(file, all, roots);
  let order: string | null = null;
  const reported = new Set<string>(); // agents whose notice is still to come
  let woken = false; // no word of the model since the report
  const wakes = (text: string, at: string) => {
    if (!woken) s.wakes.push({ text, at, order });
    woken = true;
    s.end = 'cut';
  };
  const heard = (text: string, at: string) => {
    order = orderIn(text) ?? order;
    s.prompts.push({ text, at, order });
    s.end = 'cut';
    woken = false;
  };
  for (const l of all) {
    const copied = old.has(l.uuid);
    const at = String(l.timestamp ?? '');
    if (l.isSidechain) continue;
    if (l.type === 'user' && l.origin?.handback && !copied) {
      const text = textOf(l.message?.content);
      reported.add(REPORT.exec(text)?.[1] ?? '');
      wakes(text, at);
    }
    if (l.isMeta) continue;
    if (l.type === 'user') {
      const content = l.message?.content;
      for (const b of Array.isArray(content) ? content : []) {
        const call = b.type === 'tool_result' && s.calls.find((c) => c.id === b.tool_use_id);
        if (call) Object.assign(call, { result: textOf(b.content), failed: b.is_error === true });
      }
      const text = textOf(Array.isArray(content) ? content.filter((b: Json) => b.type === 'text') : content);
      const about = NOTICE.exec(text)?.[1];
      if (about && !copied && !reported.delete(about)) wakes(text, at);
      if (!text.trim() || NO_PROMPT.test(text)) continue;
      if (copied) order = orderIn(text) ?? order;
      else heard(text, at);
    } else if (l.type === 'attachment' && l.attachment?.type === 'queued_command' && l.attachment.commandMode !== 'task-notification') {
      const text = textOf(l.attachment.prompt);
      const from = REPORT.exec(text)?.[1];
      if (from) reported.add(from);
      if (!copied && text.trim() && !NO_PROMPT.test(text)) heard(text, at);
    } else if (l.type === 'assistant' && !copied) {
      woken = false;
      if (l.error === 'rate_limit' || l.apiErrorStatus === 429) s.end = 'limit';
      if (l.message?.model === '<synthetic>') continue;
      for (const b of l.message?.content ?? []) {
        if (b.type === 'text') s.words.push({ text: b.text, at, order });
        if (b.type === 'tool_use') s.calls.push({ id: b.id, name: b.name, input: b.input ?? {}, text: JSON.stringify(b.input ?? {}), at, order, result: null, failed: false });
      }
      s.end = l.message?.stop_reason === 'end_turn' ? 'answer' : 'cut';
    }
  }
  s.spent.push(...claudeSpent(all.filter((l) => !old.has(l.uuid)), false));
  const dir = path.join(file.replace(/\.jsonl$/, ''), 'subagents');
  const orders = new Map(s.calls.map((c) => [c.id, c.order]));
  const metas = list(dir).flatMap((f) => (f.endsWith('.meta.json') ? lines(path.join(dir, f)).map((m) => ({ id: f.slice(6, -10), ...m }) as Json) : []));
  const byId = new Map(metas.map((m) => [m.id, m]));
  const orderOf = (m: Json | undefined): string | null => (m ? (orders.get(m.toolUseId) ?? orderOf(byId.get(m.parentAgentId))) : null);
  for (const m of metas) {
    if (!m.toolUseId) continue; // the CLI's own, which nobody asked for
    const own = lines(path.join(dir, `agent-${m.id}.jsonl`));
    const last = own.findLast((l) => l.type === 'assistant');
    const stopped = textOf(own.findLast((l) => l.type === 'user')?.message?.content).startsWith('[Request interrupted');
    s.agents.push({ id: m.id, parentId: m.parentAgentId ?? null, name: String(m.description ?? ''), end: m.finished === true || last?.message?.stop_reason === 'end_turn' ? 'answer' : stopped ? 'stopped' : 'cut', at: String(own[0]?.timestamp ?? ''), order: orderOf(m) });
    s.spent.push(...claudeSpent(own, true).map((x) => ({ ...x, order: orderOf(m) })));
  }
  return s;
}

// A moved chat takes its old lines along: they count where they were written. Their ids stay the same, so these are the
// lines of the older files that begin like this one. 2.1.353 also named the session it came from; 2.1.357 does not.
function takenAlong(file: string, all: Json[], roots: string[]): Set<unknown> {
  const first = all.find((l) => l.uuid)?.uuid as string | undefined;
  const born = (f: string) => fs.statSync(f).birthtimeMs;
  const dirs = [...new Set(roots.map((r) => path.join(r, 'projects', path.basename(path.dirname(file)))))];
  const others = dirs.flatMap((dir) => list(dir).flatMap((f) => (f.endsWith('.jsonl') && f !== path.basename(file) ? [path.join(dir, f)] : [])));
  return new Set(first ? others.filter((f) => born(f) < born(file) && fs.readFileSync(f, 'utf8').includes(first)).flatMap((f) => lines(f).flatMap((l) => l.uuid ?? [])) : []);
}

// The usage stands in every line of a reply: it counts once.
function claudeSpent(all: Json[], agent: boolean): FileSession['spent'] {
  let order: string | null = null;
  const replies = new Map<string, FileSession['spent'][number]>();
  for (const l of all) {
    if (l.type === 'user' && !agent) order = orderIn(textOf(l.message?.content)) ?? order;
    const u = l.type === 'assistant' && l.message?.model !== '<synthetic>' && l.message?.usage;
    if (u) replies.set(l.message.id, { order, agent, model: String(l.message.model ?? ''), tokens: { fresh: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), cached: u.cache_read_input_tokens ?? 0, out: u.output_tokens ?? 0 } });
  }
  return [...replies.values()];
}

/* ---------- agy ---------- */

export const geminiRoot = (configDir: string | null, home: string): string => path.join(configDir ?? home, '.gemini/antigravity-cli');
const logOf = (root: string, id: string): string => path.join(root, 'brain', id, '.system_generated/logs/transcript_full.jsonl');

// The sessions with these ids. Their folder does not say where a chat worked, so nobody looks through the others.
export function geminiSessions(root: string, ids: string[]): FileSession[] {
  return [...new Set(ids)].flatMap((id) => (fs.existsSync(logOf(root, id)) ? [geminiSession(root, id)] : []));
}

function geminiSession(root: string, sessionId: string): FileSession {
  const s: FileSession = { provider: 'gemini', root, file: logOf(root, sessionId), sessionId, prompts: [], wakes: [], calls: [], words: [], agents: [], end: null, spent: [] };
  const { order, orders } = geminiLines(s, lines(s.file));
  const under = (parent: string, by: string | null, of: string | null) => {
    const dir = path.join(root, 'brain', parent, '.system_generated/subagents');
    for (const f of list(dir).filter((x) => x.endsWith('.json'))) {
      const [d = {}] = lines(path.join(dir, f));
      const id = String(d.conversationId ?? f.slice(0, -5));
      const all = lines(logOf(root, id));
      const own = by ? of : (orders.get(id) ?? order);
      const last = all.findLast((l) => l.type === 'PLANNER_RESPONSE');
      s.agents.push({ id, parentId: by, name: String(d.subagentDescriptor?.role ?? ''), end: last && !last.tool_calls?.length && last.status !== 'ERROR' ? 'answer' : 'cut', at: String(all[0]?.created_at ?? ''), order: own });
      s.spent.push(...all.flatMap((l) => geminiSpent(l, own, true)));
      under(id, id, own);
    }
  };
  under(sessionId, null, null);
  return s;
}

function geminiLines(s: FileSession, all: Json[]): { order: string | null; orders: Map<string, string | null> } {
  let order: string | null = null;
  const orders = new Map<string, string | null>(); // of each subagent
  const open: Call[] = []; // the results come in the order of the calls
  for (const l of all) {
    const at = String(l.created_at ?? '');
    if (l.type === 'USER_INPUT') {
      const text = /<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(String(l.content))?.[1] ?? String(l.content ?? '');
      order = orderIn(text) ?? order;
      s.prompts.push({ text, at, order });
      s.end = 'cut';
    } else if (l.type === 'PLANNER_RESPONSE') {
      if (l.status === 'ERROR') {
        if (/RESOURCE_EXHAUSTED|quota/i.test(String(l.error))) s.end = 'limit';
        continue;
      }
      if (l.content) s.words.push({ text: String(l.content), at, order });
      for (const c of l.tool_calls ?? []) {
        const call: Call = { id: null, name: c.name, input: c.args ?? {}, text: JSON.stringify(c.args ?? {}), at, order, result: null, failed: false };
        s.calls.push(call);
        open.push(call);
      }
      if (s.end === 'answer') s.wakes.push({ text: String(l.content ?? ''), at, order }); // it goes on by itself
      s.end = l.tool_calls?.length ? 'cut' : 'answer';
      s.spent.push(...geminiSpent(l, order, false));
    } else if (l.type === 'GENERIC') {
      const call = open.shift();
      if (call) Object.assign(call, { result: String(l.content ?? l.error ?? ''), failed: l.status === 'ERROR' });
      for (const [, id] of String(l.content ?? '').matchAll(/"conversationId"\s*:\s*"([\w-]+)"/g)) orders.set(id!, order);
    }
  }
  return { order, orders };
}

const geminiSpent = (l: Json, order: string | null, agent: boolean): FileSession['spent'] =>
  l.type === 'PLANNER_RESPONSE' && l.input_tokens ? [{ order, agent, model: String(l.model ?? ''), tokens: { fresh: l.input_tokens, cached: l.cache_read_tokens ?? 0, out: l.output_tokens ?? 0 } }] : [];

/* ---------- both ---------- */

// The app's tool that a call used, whatever the CLI calls it.
export function appTool(call: Pick<Call, 'name' | 'input'>): { tool: string; input: Json } | null {
  if (call.name === 'call_mcp_tool') return String(call.input.ServerName).includes('orchestrator') ? { tool: String(call.input.ToolName), input: call.input.Arguments ?? {} } : null;
  const tool = /^mcp_.*orchestrator_+(\w+)$/.exec(call.name)?.[1];
  return tool ? { tool, input: call.input } : null;
}

// The chat that a call of the app's tool opened: its id.
export const openedBy = (call: Call): string | null => (appTool(call)?.tool === 'open_chat' ? (/Opened "[^]*?" \(id ([\w-]+)\)/.exec(call.result ?? '')?.[1] ?? null) : null);

// How many subagents chats started themselves for these orders, without those that a subagent started.
export const agentsFor = (sessions: FileSession[], orders: { id: string }[]): number => sessions.flatMap((s) => s.agents).filter((a) => !a.parentId && orders.some((o) => o.id === a.order)).length;

// The ids of agy chats that a command of one of these chats started: agy prints them.
export const startedIds = (sessions: FileSession[]): string[] => sessions.flatMap((s) => s.calls.flatMap((c) => [...(c.result ?? '').matchAll(/"conversation_id"\s*:\s*"([\w-]+)"/g)].map((m) => m[1]!)));

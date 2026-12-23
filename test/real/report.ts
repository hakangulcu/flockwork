// What came of each case, as a table, and what the run leaves on this Mac.
import path from 'node:path';
import type { Fault, Truth } from './check.js';
import { agentsFor, appTool, openedBy, type FileSession, type Tokens } from './files.js';
import { CASES, CHATS, LEAST_AGENTS, type AgentJob, type CaseId, type Order } from './plan.js';

// What the CLIs' files do not show, though the case needs it: the model did something else, or it never came to it.
export function notDone(id: CaseId, orders: Order[], { sessions, accounts }: Truth): string[] {
  const own = orders.filter((o) => o.case === id);
  const againOf = (o: Order) => orders.find((x) => x.again === o.id);
  const has = (o: Order) => sessions.some((s) => s.prompts.some((p) => p.order === o.id) || s.calls.some((c) => appTool(c) && c.result?.includes(`Order ${o.id}.`))); // a question can come as the result of a tool of the app's
  const out = own.filter((o) => !o.again && !has(o)).map((o) => `order ${o.id} reached no chat`);
  const agents = sessions.flatMap((s) => s.agents.map((a) => ({ ...a, depth: depthIn(s, a.id) }))).filter((a) => own.some((o) => o.id === a.order));
  // What its order did not bring, the stricter one may have.
  const counts = own.filter((o) => !o.again).map((o) => {
    const wanted = o.does.reduce((m, step) => m + ('agents' in step ? count(step.agents) : 0), 0);
    return { wanted, got: Math.min(wanted, sessions.flatMap((s) => s.agents).filter((a) => a.order === o.id || (a.order && a.order === againOf(o)?.id)).length) };
  });
  const [wanted, got] = [counts.reduce((n, c) => n + c.wanted, 0), counts.reduce((n, c) => n + c.got, 0)];
  if (got < wanted) out.push(`${got} of ${wanted} subagents were started`);
  const of = (order: string) => sessions.filter((s) => s.prompts.some((p) => p.order === order));
  if (id === 'agents') {
    for (const c of CHATS) {
      const order = orders.find((o) => o.to === c.name && !o.again && o.does.some((step) => 'agents' in step))!;
      const n = agentsFor(sessions, [order, againOf(order)!]);
      if (n < LEAST_AGENTS) out.push(`"${c.name}" started ${n || 'none'}`);
    }
  }
  if (id === 'opens') {
    const mine = new Set(own.map((o) => o.id));
    const calls = sessions.flatMap((s) => s.calls).flatMap((c) => (c.order && mine.has(c.order) && openedBy(c) ? [appTool(c)!.input] : []));
    for (const { open, by } of own.filter((o) => !o.again).flatMap((o) => o.does.flatMap((step) => ('open' in step ? [{ open: step.open, by: o.to }] : [])))) {
      const call = calls.find((x) => x.name === open.name);
      const other = call && (['account', 'model', 'effort'] as const).filter((k) => String(call[k] ?? '').toLowerCase() !== (open[k] ?? '').toLowerCase());
      if (!call) out.push(`"${by}" did not open "${open.name}"`);
      else if (other?.length) out.push(`"${by}" opened "${open.name}" with ${other.map((k) => `the ${k} ${call[k] ?? 'left out'}`).join(' and ')}`);
    }
  }
  if (id === 'levels' && Math.max(0, ...agents.map((a) => a.depth)) < 3) out.push('no subagent stood three levels deep');
  if (id === 'behind' && !sessions.some((s) => s.wakes.some((w) => own.some((o) => o.id === w.order)))) out.push('no report of a subagent woke its chat');
  if (id === 'many' && !sessions.some((s) => s.calls.some((c) => appTool(c)?.tool === 'ask_many' && c.order === 'M1'))) out.push('ask_many was not used');
  if (id === 'circle') out.push(...['C1', 'C2', 'C3'].filter((o) => !sessions.some((s) => s.calls.some((c) => appTool(c)?.tool === 'ask' && !c.failed && c.order === o))).map((o) => `the chat with order ${o} asked nobody`));
  if (id === 'limit' && !of('L1').some((s) => s.end === 'limit')) out.push('no chat came to the limit');
  if (id === 'limit' && !sessions.some((s) => s.words.some((w) => w.order === 'L1'))) out.push('it was not finished on another account');
  if (id === 'accounts' && of('P1')[0] && accounts.get(of('P1')[0]!.root) === accounts.get(of('P2')[0]?.root ?? '')) out.push('both chats were on one account');
  if (id === 'stopped' && !sessions.some((s) => s.calls.some((c) => appTool(c)?.tool === 'interrupt' && !c.failed && c.order === 'X3'))) out.push('the master did not use interrupt');
  if (id === 'here' && !of('H1').some((s) => of('O1').includes(s))) out.push('it did not go on in the same session');
  return out;
}

const count = (jobs: AgentJob[]): number => jobs.reduce((n, j) => n + 1 + count(j.agents ?? []), 0);
function depthIn(s: FileSession, id: string | null): number {
  return id ? 1 + depthIn(s, s.agents.find((a) => a.id === id)?.parentId ?? null) : 0;
}

export interface CaseResult {
  id: CaseId;
  passed: 'yes' | 'NO' | 'not done';
  why: string[];
  turns: number;
  woken: number; // of these, by a report of a subagent
  tokens: Tokens;
  seconds: number;
}

export function results(orders: Order[], truth: Truth, faults: Fault[], failed: ReadonlyMap<CaseId, string>, times: ReadonlyMap<CaseId, { from: number; to: number }>): CaseResult[] {
  return (Object.keys(CASES) as CaseId[]).map((id) => {
    const own = new Set(orders.filter((o) => o.case === id).map((o) => o.id));
    const mine = faults.filter((f) => f.order && own.has(f.order)).length;
    const why = [...(failed.has(id) ? [failed.get(id)!] : []), ...notDone(id, orders, truth)];
    const time = times.get(id);
    const of = (said: { order: string | null }[]) => said.filter((p) => p.order && own.has(p.order)).length;
    const woken = of(truth.sessions.flatMap((s) => s.wakes));
    return {
      id,
      passed: mine ? 'NO' : why.length ? 'not done' : 'yes',
      why: [...(mine ? [`${mine} fault${mine > 1 ? 's' : ''}`] : []), ...why],
      turns: of(truth.sessions.flatMap((s) => s.prompts)) + woken,
      woken,
      tokens: total(truth.sessions.flatMap((s) => s.spent.filter((x) => x.order && own.has(x.order)).map((x) => x.tokens))),
      seconds: time ? Math.round((time.to - time.from) / 1000) : 0,
    };
  });
}

export const total = (all: Tokens[]): Tokens => all.reduce((a, b) => ({ fresh: a.fresh + b.fresh, cached: a.cached + b.cached, out: a.out + b.out }), { fresh: 0, cached: 0, out: 0 });

export function table(rows: string[][]): string {
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
  return rows.map((r) => r.map((cell, i) => (/^[\d,]+$/.test(cell) ? cell.padStart(widths[i]!) : cell.padEnd(widths[i]!))).join('  ').trimEnd()).join('\n');
}
export const number = (n: number): string => n.toLocaleString('en-US');

// What the chats of each account took, by the CLIs' files.
export const accountTable = (all: { name: string; sessions: FileSession[]; limits: string }[]): string =>
  table([
    ['Account', 'Chats', 'Turns', 'Subagents', 'Tokens read', 'Read again', 'Written', 'Limits used'],
    ...all.map(({ name, sessions, limits }) => {
      const t = total(sessions.flatMap((s) => s.spent.map((x) => x.tokens)));
      return [name, ...[sessions.filter((s) => s.prompts.length).length, sessions.flatMap((s) => [...s.prompts, ...s.wakes]).length, sessions.reduce((n, s) => n + s.agents.length, 0), t.fresh, t.cached, t.out].map(number), limits];
    }),
  ]);

export function caseTable(all: CaseResult[]): string {
  return table([
    ['Case', 'Passed', 'Turns', 'Woken', 'Tokens read', 'Read again', 'Written', 'Seconds', ''],
    ...all.map((r) => [CASES[r.id], r.passed, number(r.turns), number(r.woken), number(r.tokens.fresh), number(r.tokens.cached), number(r.tokens.out), number(r.seconds), r.why.join('; ')]),
  ]);
}

// Which model answered in each chat, as the CLIs wrote it down. An alias such as "haiku" is planned for each model of that name.
export interface ChatModels {
  chat: string;
  planned: string;
  chats: string[];
  agents: string[];
  other: boolean; // one of them is not the planned one
}
export function modelsOf(s: FileSession, chat: string, planned: string): ChatModels {
  const of = (agent: boolean) => [...new Set(s.spent.filter((x) => x.agent === agent).map((x) => x.model || 'not named'))];
  const fits = (model: string) => model === planned || model.startsWith(`${planned}-`) || (!planned.includes('-') && model.includes(planned));
  return { chat, planned, chats: of(false), agents: of(true), other: [...of(false), ...of(true)].some((m) => !fits(m)) };
}
export const modelTable = (all: ChatModels[]): string =>
  table([['Chat', 'Planned model', 'Answered', 'Its subagents', ''], ...all.map((m) => [m.chat, m.planned, m.chats.join(', ') || '-', m.agents.join(', ') || '-', m.other ? 'NOT THE PLANNED MODEL' : ''])]);

export const localTime = (at: string): string => new Date(at).toLocaleString('sv');
export const faultLine = (f: Fault): string => `${f.kind.toUpperCase()}: ${f.what}, chat "${f.chat}", ${localTime(f.at)}${f.order ? `, order ${f.order}` : ''}\n    ${f.proof}`;

// The files that the CLIs keep of this run's chats. Nothing here removes them.
export function leftOnDisk({ sessions }: Pick<Truth, 'sessions'>): string[] {
  return sessions.flatMap((s) => {
    if (s.provider === 'claude') return [s.file, ...(s.agents.length ? [s.file.replace(/\.jsonl$/, '')] : [])];
    return [s.sessionId, ...s.agents.map((a) => a.id)].flatMap((id) => [path.join(s.root, 'brain', id), path.join(s.root, 'conversations', `${id}.db`), path.join(s.root, 'presence', `${id}.lock`)]);
  });
}

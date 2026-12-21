// What came of each case, as a table, and what the run leaves on this Mac.
import path from 'node:path';
import type { Fault, Truth } from './check.js';
import { appTool, type FileSession, type Tokens } from './files.js';
import { CASES, CHATS, type AgentJob, type CaseId, type Order } from './plan.js';

// What the CLIs' files do not show, though the case needs it: the model did something else, or it never came to it.
export function notDone(id: CaseId, orders: Order[], { sessions, accounts }: Truth): string[] {
  const own = orders.filter((o) => o.case === id);
  const has = (o: Order) => sessions.some((s) => s.prompts.some((p) => p.order === o.id) || s.calls.some((c) => c.result?.includes(`Order ${o.id}.`)));
  const out = own.filter((o) => !has(o)).map((o) => `order ${o.id} reached no chat`);
  const agents = sessions.flatMap((s) => s.agents.map((a) => ({ ...a, depth: depthIn(s, a.id) }))).filter((a) => own.some((o) => o.id === a.order));
  const wanted = own.reduce((n, o) => n + o.does.reduce((m, step) => m + ('agents' in step ? count(step.agents) : 0), 0), 0);
  if (agents.length < wanted) out.push(`${agents.length} of ${wanted} subagents were started`);
  const of = (order: string) => sessions.filter((s) => s.prompts.some((p) => p.order === order));
  if (id === 'start' && new Set(sessions.filter((s) => s.prompts.length).map((s) => s.sessionId)).size < CHATS.length) out.push('not all ten chats worked');
  if (id === 'levels' && Math.max(0, ...agents.map((a) => a.depth)) < 3) out.push('no subagent stood three levels deep');
  if (id === 'many' && !sessions.some((s) => s.calls.some((c) => appTool(c)?.tool === 'ask_many' && c.order === 'M1'))) out.push('ask_many was not used');
  if (id === 'limit' && !of('L1').some((s) => s.end === 'limit')) out.push('no chat came to the limit');
  if (id === 'limit' && !sessions.some((s) => s.words.some((w) => w.order === 'L1'))) out.push('it was not finished on another account');
  if (id === 'accounts' && of('P1')[0] && accounts.get(of('P1')[0]!.root) === accounts.get(of('P2')[0]?.root ?? '')) out.push('both chats were on one account');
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
  tokens: Tokens;
  seconds: number;
}

export function results(orders: Order[], truth: Truth, faults: Fault[], failed: ReadonlyMap<CaseId, string>, times: ReadonlyMap<CaseId, { from: number; to: number }>): CaseResult[] {
  return (Object.keys(CASES) as CaseId[]).map((id) => {
    const own = new Set(orders.filter((o) => o.case === id).map((o) => o.id));
    const mine = faults.filter((f) => f.order && own.has(f.order)).length;
    const why = [...(failed.has(id) ? [failed.get(id)!] : []), ...notDone(id, orders, truth)];
    const time = times.get(id);
    return {
      id,
      passed: mine ? 'NO' : why.length ? 'not done' : 'yes',
      why: [...(mine ? [`${mine} fault${mine > 1 ? 's' : ''}`] : []), ...why],
      turns: truth.sessions.flatMap((s) => s.prompts).filter((p) => p.order && own.has(p.order)).length,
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

export function caseTable(all: CaseResult[]): string {
  return table([
    ['Case', 'Passed', 'Turns', 'Tokens read', 'Read again', 'Written', 'Seconds', ''],
    ...all.map((r) => [CASES[r.id], r.passed, number(r.turns), number(r.tokens.fresh), number(r.tokens.cached), number(r.tokens.out), number(r.seconds), r.why.join('; ')]),
  ]);
}

export const localTime = (at: string): string => new Date(at).toLocaleString('sv');
export const faultLine = (f: Fault): string => `${f.kind.toUpperCase()}: ${f.what}, chat "${f.chat}", ${localTime(f.at)}${f.order ? `, order ${f.order}` : ''}\n    ${f.proof}`;

// The files that the CLIs keep of this run's chats. Nothing here removes them.
export function leftOnDisk({ sessions }: Truth): string[] {
  return sessions.flatMap((s) => {
    if (s.provider === 'claude') return [s.file, ...(s.agents.length ? [s.file.replace(/\.jsonl$/, '')] : [])];
    return [s.sessionId, ...s.agents.map((a) => a.id)].flatMap((id) => [path.join(s.root, 'brain', id), path.join(s.root, 'conversations', `${id}.db`), path.join(s.root, 'presence', `${id}.lock`)]);
  });
}

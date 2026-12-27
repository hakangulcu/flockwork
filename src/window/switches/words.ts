// What the page of Switches says, in every state of the engine's MixState. Pure. It claims only what the app knows: git found no
// conflict, so it "fits"; whether it works is for him to see.
import { CANCELLED } from '../../shared/mix-words';
import type { Id, MixRun, MixSince, MixState, MixTask, MixUnfit } from '../../shared/protocol';
import { literal } from '../literal';
import { clock } from '../model';

export type Part = string | { b: string; bad?: true } | { code: string } | { to: Id; name: string } | { open: Id; name: string; keeps?: true }; // to: the way to its switch; open: to the task itself, keeps: where he keeps one of two
export interface Facts {
  mix: MixState;
  product: string; // the name of the project
  name(id: Id): string;
  asked(id: Id): string; // what he wanted with it, else what it was made for
  pair(id: Id): string; // one of two that build two answers to one question: the answer that it builds. '': it is not
  asks(id: Id): string; // who of it asks him now
  failed(id: Id): string; // "npm test failed"
  comments(id: Id): number; // his, that are not sent
  unheard(id: Id): number; // what an agent of it warned of and he may not have heard: the words stand in the task
  tests(id: Id): 'reading' | 'read' | 'unknown'; // whether `failed` is known
  compared(id: Id): string; // that its reports were not compared with what he was told, in the words of the end of the task. '': they were
}

// One of two is never ready, whatever git says of it: he keeps one first.
export const isReady = (t: MixTask, { pair }: Pick<Facts, 'pair'>): boolean => t.is !== 'not_ready' && !pair(t.taskId);

export const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
export const listed = (words: readonly string[], and = 'and'): string => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} ${and} ${words.at(-1)}`);
export const count = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : word.endsWith('ch') ? 'es' : 's'}`;
const large = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
export const inFiles = (files: readonly string[]): string => literal(files.length > 1 ? `${files[0]!.split('/').at(-1)} and ${files.length - 1} more` : files.map((f) => f.split('/').slice(-2).join('/')).join(''));
// The engine's reason why a task waits, as a sentence of the page: "Reviewer is still at it".
export const said = (why: string): string => literal(large(why.replace(/"([^"]+)"/g, '$1').replace(/\.$/, '')));
export const problemOf = (text: string): Part[] => text.split('`').flatMap((x, i): Part[] => (x ? [i % 2 ? { code: literal(x) } : literal(x)] : []));

export function asOf(iso: string, now: number): string {
  const before = new Date(now);
  before.setDate(before.getDate() - 1);
  const at = new Date(iso);
  return at.toDateString() === before.toDateString() ? `yesterday, ${clock(iso, at.getTime())}` : clock(iso, now);
}

/* ---------- the head ---------- */

export function headOf({ mix }: Facts, now: number, trusted: boolean): { title: string; line: Part[]; update: boolean } {
  const on = mix.tasks.filter((t) => t.on);
  const title = on.length ? `${count(on.length, 'task')} ${on.length === 1 ? 'is' : 'are'} on` : mix.folder ? 'Nothing is on' : 'Nothing is on yet';
  if (!trusted) return { title: 'Nothing is on yet', line: [], update: false };
  if (mix.doing === 'update') return { title, line: ['Taking in what is new…'], update: false };
  if (!mix.folder || !mix.baseAt) return { title, line: mix.tasks.length ? [`Switch on what you want to see together with ${mix.base}`] : [], update: false };
  const went = on.filter((t) => t.newer === 'commits').length;
  const newer = [mix.baseNewer && mix.base, went > 0 && count(went, 'task')].filter((x): x is string => !!x);
  const gone = mix.gone.map((g) => cut(literal(g.name), 24));
  const at = asOf(mix.baseAt, now);
  return {
    title,
    line: [
      on.length || gone.length ? `With ${mix.base} as of ${at}` : `This is ${mix.base} alone, as of ${at}`,
      ...(newer.length ? ['. Newer: ', { b: listed(newer) }] : []),
      ...(gone.length ? ['. Closed: ', { b: listed(gone) }] : []),
    ],
    update: newer.length + gone.length > 0,
  };
}

/* ---------- the second line of a row ---------- */

export type Is = 'asked' | 'says' | 'quiet' | 'asks' | 'over';
export interface Line {
  is: Is;
  lead?: string;
  bad?: true;
  text: string;
  title?: string;
}

// What it does not fit with: " while Dark mode is on". '' when no task is in the way.
function besides(u: MixUnfit, name: Facts['name']): string {
  const names = u.others.map((o) => cut(name(o.taskId), u.others.length > 1 ? 20 : 30));
  if (!names.length) return '';
  if (u.with === 'together') return ` while ${listed(names)} are ${names.length === 2 ? 'both' : 'all'} on`;
  return ` while ${listed(names, 'or')} is on`;
}

// Of one that is on: what it keeps out, and what he switches off to see that. First those that this one alone keeps out.
function keepsOut(t: MixTask, { mix, name }: Facts): string {
  const out = mix.tasks
    .filter((x) => !x.on && x.unfit?.others.some((o) => o.taskId === t.taskId))
    .map((x) => ({ id: x.taskId, any: x.unfit!.with === 'together', rest: x.unfit!.others.filter((o) => o.taskId !== t.taskId).map((o) => cut(name(o.taskId), 20)) }));
  const alone = out.filter((x) => !x.rest.length);
  const those = (ids: readonly Id[]) => listed(ids.map((id) => cut(name(id), 30)), 'or');
  if (alone.length) return `To see ${those(alone.slice(0, 2).map((x) => x.id))}, switch this off`;
  const [first] = out;
  if (!first) return '';
  return `To see ${those([first.id])}, switch ${first.any ? `this or ${listed(first.rest, 'or')}` : `this and ${listed(first.rest)}`} off`;
}

export function lineOf(t: MixTask, f: Facts, going: 'in' | 'out' | null = null): Line {
  const { mix, product, name } = f;
  if (going) return { is: 'quiet', text: going === 'in' ? 'Goes in…' : 'Goes out…' };
  const asks = f.asks(t.taskId);
  if (asks) return { is: 'asks', text: `${asks} asks you` };
  const u = t.unfit;
  if (u) {
    const title = u.files.map(literal).join('\n') || undefined;
    const files = inFiles(u.files);
    const over = `it would write over ${files}, changed where ${product} runs`;
    const says = (lead: string, text: string): Line => ({ is: 'says', lead, text, title });
    if (t.on && u.by === 'off') return says('Stays on', u.others.length ? `: without it ${cut(name(u.others[0]!.taskId), 30)} does not fit any more` : `: without it, ${over.replace(/^it/, 'the app')}`);
    if (t.on) return says('Not updated', u.with === 'files' ? `: ${over}` : `: does not fit any more${besides(u, name) || ` with ${mix.base}`}: ${files}`);
    if (u.with === 'files') return says('Not put in', `: ${over}`);
    return says('Does not fit', `${besides(u, name) || ` with ${mix.base}`}: ${u.with === 'together' ? '' : 'both changed '}${files}`);
  }
  const keeps = t.on ? keepsOut(t, f) : '';
  if (keeps) return { is: 'says', lead: 'Stays on.', text: ` ${keeps}` };
  if (t.newer === 'commits') return { is: 'says', text: 'Has newer commits than you see here' };
  const pair = f.pair(t.taskId);
  if (t.waits && !(pair && t.on)) return { is: t.on ? 'says' : 'quiet', text: `${said(t.waits)}${t.files.length ? `: ${inFiles(t.files)}` : ''}`, title: t.files.map(literal).join('\n') || undefined };
  const asked = pair ? `One of two: “${cut(pair, 40)}”. Keep one before you ${mix.way}.` : f.asked(t.taskId);
  const failed = f.failed(t.taskId);
  if (failed) return { is: 'asked', lead: `${failed}.`, bad: true, text: ` ${asked}` };
  if (t.is === 'pushed') return { is: 'asked', lead: 'Pushed.', text: ` ${asked}` };
  return { is: pair ? 'says' : 'asked', text: asked };
}
export const wordsOf = (l: Line): string => `${l.lead ?? ''}${l.text}`.trim();

/* ---------- the product ---------- */

// How the files under it differ from those of its start. That it shows them or not is more than the app knows.
export function sinceOf(run: Pick<MixRun, 'since' | 'behind'>, mix: Pick<MixState, 'base'>, name: Facts['name']): string {
  if (!run.since) return run.behind ? 'Started with another command.' : '';
  return `Started ${startedWith(run.since, mix.base, name) || 'with other files'}.`;
}
function startedWith(s: MixSince, base: string, name: Facts['name']): string {
  const names = (ids: readonly Id[]) => {
    const all = ids.map((x) => cut(name(x), 28));
    return all.length > 3 ? `${all.slice(0, 2).join(', ')} and ${all.length - 2} more` : listed(all);
  };
  const parts = [
    s.in.length > 0 && `without ${names(s.in)}`,
    s.out.length > 0 && `with ${names(s.out)}, which ${s.out.length === 1 ? 'is' : 'are'} off now`,
    s.newer.length > 0 && `with older commits of ${names(s.newer)}`,
    s.base && `with an older ${base}`,
  ].filter((x): x is string => !!x);
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}`;
}

/* ---------- the foot ---------- */

export interface Foot {
  title: string;
  lines: Part[][];
  quiet: string;
  also: Part[][]; // quiet too: what the app does not know yet
  act: { does: 'away' | 'cancel' | 'merge'; label: string; now?: Id; quiet?: true } | null; // quiet: outlined, not the first thing to do
}

const MOST = 4; // lines above the quiet one
// "Dark mode, Small cart and 2 more", each name a way.
function names(all: readonly Part[], most = Infinity): Part[] {
  const shown = all.length > most ? all.slice(0, most - 1) : all;
  const words: Part[] = shown.length < all.length ? [...shown, `${all.length - shown.length} more`] : [...shown];
  return words.flatMap((x, i): Part[] => (!i ? [x] : [i === words.length - 1 ? ' and ' : ', ', x]));
}
const things = (n: number) => `${n === 1 ? '1 thing' : `${n} things`} that you may not have heard`;

// stopping: he pressed Cancel, and the engine has not ended it yet.
export function footOf(f: Facts, now: number, stopping = false): Foot {
  const { mix, product } = f;
  const push = mix.way === 'push';
  const [verb, did] = push ? ['push', 'pushed'] : ['merge', 'merged'];
  const to = (id: Id): Part => ({ to: id, name: cut(f.name(id), 40) });
  const foot = (title: string, more: Partial<Foot> = {}): Foot => ({ title, lines: [], quiet: '', also: [], act: null, ...more });
  const m = mix.merged;
  const done = new Set(m?.done);
  const on = mix.tasks.filter((t) => t.on);
  const go = on.filter((t) => t.is !== 'pushed' && !(done.has(t.taskId) && mix.doing === 'merge'));

  if (mix.problem) return foot('No switch moves now', { lines: [problemOf(mix.problem)], act: { does: 'away', label: 'Take the folder away…' } });
  if (mix.doing === 'merge') {
    const next = go[0]?.taskId;
    const line = `${done.size} of ${done.size + go.length} ${done.size === 1 ? 'is' : 'are'} in.`;
    if (stopping) return foot('Stopping…', { lines: [[push ? line.replace(/ in\.$/, ' there.') : line]], quiet: `The one that goes now may still get ${push ? 'there' : 'in'}, and no other one does.` });
    return foot(push ? 'Pushing…' : `Merging into ${mix.base}…`, { lines: [[next ? `${push ? line.replace(/ in\.$/, ' there.') : line} Now: ${cut(f.name(next), 40)}` : line]], act: next ? { does: 'cancel', label: 'Cancel', now: next } : null });
  }

  const newer = go.filter((t) => t.newer === 'commits');
  const behind = newer.length > 0 || (!push && (mix.baseNewer || mix.gone.length > 0));
  const rest = (n: number) => (n === 1 ? 'the other one' : `the other ${n}`);
  const free = go.filter((t) => isReady(t, f) && !t.newer);
  // What he can do about those that hold the rest back.
  const instead = (held: number) => {
    const [it, are] = held === 1 ? ['it', 'it is'] : ['them', 'they are'];
    if (go.length === held) return `The button comes when ${are} ready.`;
    return free.length === go.length - held && !behind ? `Switch ${it} off to ${verb} ${rest(free.length)} now, or wait for ${it}.` : `Switch ${it} off, or wait for ${it}.`;
  };
  const why = (id: Id, text: string): Part[] => [to(id), `: ${said(text)}.`];

  const cancelled = m?.stopped?.why === CANCELLED;
  const stop = cancelled ? null : (m?.stopped ?? null);
  const stuck = stop && go.find((t) => t.taskId === stop.taskId);
  if (stop && stuck && (stuck.is === 'not_ready' || stuck.newer === 'commits'))
    return foot(m!.done.length ? `${large(did!)} ${m!.done.length} of ${m!.done.length + go.length}, then it stopped` : `Nothing was ${did}`, {
      lines: [why(stop.taskId, stop.why)],
      quiet: stuck.is === 'not_ready' ? instead(1) : `Press Update, and look again: only what you saw here gets ${did}.`,
    });
  const twos = (go.length ? go : on).filter((t) => f.pair(t.taskId)); // one that is pushed already holds no other one back
  if (twos.length) {
    const [it, single] = [twos.length === 1 ? 'it' : 'them', go.filter((t) => !twos.includes(t))];
    return foot(`Keep one before you ${verb}`, {
      lines: twos.slice(0, MOST).map((t) => [{ open: t.taskId, name: cut(f.name(t.taskId), 40), keeps: true }, ` builds “${cut(f.pair(t.taskId), 40)}”, one of two.`]),
      quiet: !single.length ? '' : free.length === single.length && !behind ? `Or switch ${it} off to ${verb} ${rest(single.length)} now.` : `Or switch ${it} off.`,
    });
  }
  if (!go.length) {
    if (m && !stop && m.done.length) return foot(`${count(m.done.length, push ? 'branch' : 'task')} ${did} at ${asOf(m.at, now)}`, { quiet: push ? 'Open their pull requests in each task.' : 'They stay open until you finish them.' });
    if (on.length) return foot('All that is on is pushed', { quiet: 'Open their pull requests in each task.' });
    return foot(`Only what is on gets ${did}`);
  }
  const held = go.filter((t) => t.is === 'not_ready');
  if (held.length)
    return foot(held.length === 1 ? 'One task holds it back' : `${held.length} tasks hold it back`, { lines: held.slice(0, 2).map((t) => why(t.taskId, t.waits ?? 'It is not ready')), quiet: instead(held.length) });
  const refused = go.filter((t) => t.unfit?.by === 'update');
  if (refused.length) return foot('Update did not go', { lines: refused.slice(0, 2).map((t) => [to(t.taskId), ' does not fit any more.']), quiet: `Nothing changed. Switch ${refused.length === 1 ? 'it' : 'them'} off and press Update again, or send ${refused.length === 1 ? 'it' : 'them'} back.` });
  if (behind) return foot('Update first, and look again', { quiet: `Only what you saw here gets ${did}, and there is something newer.` });

  const n = go.length;
  const bad = go.filter((t) => f.failed(t.taskId));
  let failed = bad.map((t): Part[] => [to(t.taskId), `: ${f.failed(t.taskId)}.`]);
  const wrote = go.filter((t) => f.comments(t.taskId));
  let unsent = wrote.map((t): Part[] => [to(t.taskId), `: your ${f.comments(t.taskId) === 1 ? 'comment is' : `${f.comments(t.taskId)} comments are`} not sent.`]);
  const warned = go.filter((t) => f.unheard(t.taskId));
  const its = (t: MixTask): Part => ({ open: t.taskId, name: cut(f.name(t.taskId), 40) });
  let unheard = warned.map((t): Part[] => [its(t), `: ${things(f.unheard(t.taskId))}.`]);
  const top = stop && stuck ? [why(stop.taskId, stop.why)] : cancelled ? [[`Not ${did}: `, ...names(go.map((t) => to(t.taskId)), 3), '.']] : [];
  // Too many: each kind folds by itself, and what an agent warned of last, with a way to each of the tasks.
  const many = () => top.length + failed.length + unheard.length + unsent.length > MOST;
  const ways = (of: readonly MixTask[]) => names(of.map((t) => to(t.taskId)), 3);
  if (many() && failed.length > 1) failed = [[`${new Set(bad.map((t) => f.failed(t.taskId))).size === 1 ? f.failed(bad[0]!.taskId) : 'Checks failed'} in ${bad.length} tasks: `, ...ways(bad), '.']];
  if (many() && unsent.length > 1) unsent = [[`Your comments in ${wrote.length} tasks are not sent: `, ...ways(wrote), '.']];
  if (many() && unheard.length > 1) unheard = [[`${things(warned.reduce((c, t) => c + f.unheard(t.taskId), 0))}, in ${warned.length} tasks: `, ...names(warned.map(its)), '.']];

  // What the app does not know yet says so: an empty place would read as "all is well".
  const reading = go.some((t) => f.tests(t.taskId) === 'reading');
  const words = [...new Set(go.map((t) => f.compared(t.taskId)).filter(Boolean))];
  const also: Part[][] = [
    ...(reading ? [['Still reading how the tests went…']] : []),
    ...go.filter((t) => f.tests(t.taskId) === 'unknown').map((t): Part[] => [to(t.taskId), ': the app could not read how its tests went.']),
    ...words.map((w): Part[] => [...names(go.filter((t) => f.compared(t.taskId) === w).map(its), 3), `: ${w}`]),
  ];
  const goes = 'Each branch goes to the remote';
  const these = n === 1 ? 'it' : `these ${n}`;
  // A merge brings the other script into the base, and he may have looked only at the switches.
  const other = mix.run?.confirm?.was ? `${literal(mix.run.command ?? '')} runs something else with ${these}.` : '';
  const never = other || `The app has not seen ${product} run with ${these}${n === 1 ? '' : ' together'}.`;
  const fits = n === 1 ? `${cut(f.name(go[0]!.taskId), 40)} fits with ${mix.base}` : `These ${n} fit together with ${mix.base}`;
  return foot(!cancelled ? fits : m!.done.length ? `${large(did!)} ${m!.done.length} of ${m!.done.length + n}, then you cancelled` : `You cancelled, so nothing was ${did}`, {
    lines: [...top, ...failed, ...unheard, ...unsent],
    also,
    quiet: push ? (mix.ran && !other ? `Git found no conflict. ${goes}, and nothing is merged.` : `${goes}. ${never}`) : `Git found no conflict. ${mix.ran && !other ? 'Whether it works is for you to see.' : never}`,
    act: {
      does: 'merge',
      label: push ? (n === 1 ? 'Push its branch' : `Push ${n} branches`) : n === 1 ? `Merge into ${mix.base}` : `Merge ${n} into ${mix.base}`,
      ...(failed.length || unheard.length || unsent.length ? { quiet: true as const } : {}),
    },
  });
}

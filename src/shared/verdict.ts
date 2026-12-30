// How a task stands, in one line: what Home, the page of the task, All projects, the list and the map say of it. The engine keeps how its
// checks stand (checksNow), the window knows the rest (window/verdict.ts), and only this file weighs them: so no two pages say two
// different things. "Ready" alone, with the tick, stands only where nothing is open. Pure.
import type { CheckKind, IsoTime, MergeState, PullNews, Task, TaskCheck, TaskChecks, TrailSummary } from './protocol.js';
import { literal } from './literal.js';

/* ---------- how its checks stand ---------- */

type Run = TrailSummary['checks'][number];
const KINDS: CheckKind[] = ['test', 'types', 'lint', 'build'];

// Those that failed, and that no later run settled. One that only a later script may have run again is not among them.
export const failedOf = (checks: readonly Run[]): Run[] => checks.filter((c) => c.end === 'failed' && !c.covered && !c.notAgain);

// It failed, and since then nobody can say whether it still does: that takes the tick away, whatever kind of check it is.
export const isUnsettled = (c: Run): boolean => !c.covered && (!!c.notAgain || (!!c.failedBefore && c.end === 'unknown'));

// The run that speaks for a kind of check. One folder says nothing of another: the one that proves the least counts.
export function speaksFor(checks: readonly Run[], kind: CheckKind): { run: Run; is: TaskCheck['is'] } | null {
  const runs = checks.filter((c) => c.kind === kind && !c.covered && !c.notAgain);
  const of = (is: TaskCheck['is'], run: Run | undefined) => run && { run, is };
  const whole = runs.filter((c) => !c.name);
  const passed = whole.filter((c) => c.end === 'passed').sort((a, b) => b.after.files - a.after.files || b.after.commands - a.after.commands || Number(!!b.after.more) - Number(!!a.after.more));
  const alone = runs.find((c) => c.name && !(whole.length && (c.folder === null || whole.some((w) => w.folder === c.folder))));
  return (
    of('failed', failedOf(runs)[0]) ??
    of('running', runs.find((c) => c.end === 'running')) ??
    of('unknown', whole.find((c) => c.end === 'unknown')) ??
    of('some', alone) ??
    of('passed', passed[0]) ??
    null
  );
}

export function checksNow({ checks, partial }: Pick<TrailSummary, 'checks' | 'partial'>): TaskChecks {
  const noResult = checks.filter((c) => !c.notAgain && isUnsettled(c)).length;
  const notAgain = checks.filter((c) => c.notAgain).length;
  return {
    failed: failedOf(checks).length,
    ...(notAgain ? { notAgain } : {}),
    ...(noResult ? { noResult } : {}),
    kinds: KINDS.flatMap((kind): TaskCheck[] => {
      const speaks = speaksFor(checks, kind);
      if (!speaks) return [];
      const { at, after } = speaks.run;
      return [{ kind, is: speaks.is, at, files: after.files, ...(after.commands || after.more ? { mayChange: true as const } : {}) }];
    }),
    ...(partial ? { partial } : {}),
  };
}

/* ---------- the verdict ---------- */

export type VerdictKind =
  | 'finished' | 'merged' | 'asks' | 'failed' | 'cut' | 'untrusted' | 'runs' | 'works' | 'limit' | 'silent' // before anybody asks git
  | 'conflict' | 'blocked' | 'checks' | 'hubFailed' | 'hubChanges' | 'hubWaits' | 'hubReview' | 'hubUnknown' // not ready
  | 'hubReady' | 'pushed' | 'ready' | 'empty' | 'unknown' | 'reading';

export interface Verdict {
  kind: VerdictKind;
  words: string;
  sign: 'tick' | 'cross' | 'triangle' | 'ring' | 'dot' | null;
  colour: 'waits' | 'failed' | 'ink'; // of the sign and the words
  button: VerdictButton | null; // the one next step
  adds: string[]; // all that he may want to look at before he merges, the heaviest first; the words end with the first one
}
// Its words name the agents that failed: the row that shows them does not say it again. In `adds` alone nobody reads it there.
export const namesAgents = (v: Pick<Verdict, 'words' | 'adds'> | null): boolean => !!v && /^\d+ agents? failed$/.test(v.adds[0] ?? '') && v.words.endsWith(v.adds[0]!);
export interface VerdictButton {
  is: 'answer' | 'restart' | 'open' | 'finish' | 'finish again' | 'cancel' | 'move' | 'resolve' | 'commit' | 'pull' | 'check' | 'send back' | 'give' | 'github' | 'open pull' | 'merge' | 'push';
  label: string;
  filled: boolean; // it is the first thing to do
}

export interface Facts {
  task: Pick<Task, 'status' | 'branch' | 'baseBranch' | 'worktreePath' | 'merged' | 'pull' | 'pullNews' | 'checks' | 'log'>;
  coder: string | null; // the name of who writes the code
  asks: { names: readonly string[]; since: number | null }; // who waits for his answer, and since when the first one does
  failed: { name: string; at: IsoTime | null; outside: boolean } | null; // a chat of it ended with an error, and he has not seen it
  cut: { name: string; at: IsoTime | null } | null; // by the quit of the app
  untrusted: string | null; // the project that he does not trust yet
  works: boolean; // a chat is at its work, or looks at it
  held: { is: 'limit' | 'silent'; says: string; move: string | null } | null; // nobody is at work, and one it needs cannot go on, or gives no sign
  agentsFailed: number; // since his last order to a chat of it
  unread?: boolean; // the first look at the open chats goes on: which of their agents failed is not known yet
  stopped: { name: string; at: IsoTime | null } | null; // who writes the code was stopped
  unheard: number; // what he may not have heard
  unchecked: string | null; // whether the app looked for that
  restedAt: IsoTime | null; // when its last turn ended
  // What git said; null: it has not answered yet. 'error': it could not say.
  merge: (Pick<MergeState, 'step' | 'way'> & Partial<Pick<MergeState, 'blocker' | 'conflicts' | 'running' | 'base' | 'link' | 'at'>>) | 'error' | null;
  clock(at: IsoTime): string; // "11:41 AM", "yesterday"
  span(ms: number): string; // "4 min"
  now: number;
}

const many = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;
const LONG = 24;

// The pull request that is open for its code. It can have gone on after an earlier one was merged.
const pullOf = ({ task: { pull }, merge }: Facts) => (pull && (!pull.merged || (merge !== 'error' && pull.merged === merge?.at?.head)) ? pull : null);
const openPull = (f: Facts): boolean => f.merge !== 'error' && f.merge?.step === 'pushed' && !!pullOf(f);
// Every check of the last commit passed on GitHub, and nothing here is newer.
const passedThere = (f: Facts): boolean => openPull(f) && allPassed(f.task.pullNews);
export const allPassed = (news: PullNews | undefined): boolean => !!news?.now && !news.failed && news.checks.passed > 0 && !news.checks.running && !news.checks.asks && !news.checks.unclear && !news.checks.unread;

// What stands behind "Ready", the heaviest first. Empty: nothing is open.
function addsOf(f: Facts): string[] {
  const { checks, pullNews: hub } = f.task;
  const there = hub?.comments ? `${hub.moreComments ? 'at least ' : ''}${many(hub.comments, 'open comment')} on GitHub` : hub?.moreComments ? 'not all comments on GitHub were read' : null;
  const tests = checks?.kinds.find((c) => c.kind === 'test');
  const how = { running: 'tests still run', unknown: 'the result of the tests is not known', some: 'only some tests ran', passed: tests?.files ? `${many(tests.files, 'file')} changed after the tests` : tests?.mayChange ? 'files may have changed after the tests' : null, failed: null, none: 'no test run was seen' }[tests?.is ?? 'none'];
  const open = [
    checks?.notAgain ? many(checks.notAgain, 'failed check was not run again by itself', 'failed checks were not run again by themselves') : null,
    checks?.noResult ? `${many(checks.noResult, 'check has', 'checks have')} no result` : null,
  ];
  // What GitHub checked at this very commit needs no proof of this Mac. But what failed here counts.
  const proof = !checks
    ? ['its checks are not read yet']
    : passedThere(f)
      ? [checks.failed ? `${many(checks.failed, 'check')} failed on this Mac` : null, ...open]
      : [...open, checks.noResult && tests?.is === 'unknown' ? null : how, checks.partial ? 'not all of the work was read' : null];
  return [
    checks?.failed && passedThere(f) ? `${many(checks.failed, 'check')} failed on this Mac` : null,
    f.agentsFailed ? `${many(f.agentsFailed, 'agent')} failed` : null,
    f.stopped && `${f.stopped.name} was stopped`,
    f.unheard ? `${many(f.unheard, 'thing')} you may not have heard` : null,
    f.unread ? 'its agents are not read yet' : null,
    ...proof,
    f.unchecked,
    openPull(f) ? there : null,
  ].filter((x) => x !== null);
}

// The first that is true counts.
export function verdictOf(f: Facts): Verdict {
  const { task: t, merge, coder } = f;
  const adds = addsOf(f);
  const says = (kind: VerdictKind, words: string, sign: Verdict['sign'], button: Verdict['button'] = null, colour: Verdict['colour'] = 'ink'): Verdict => ({ kind, words, sign, colour, button, adds: ['finished', 'merged', 'empty'].includes(kind) ? [] : adds });
  const press = (is: VerdictButton['is'], label: string, filled = false): VerdictButton => ({ is, label, filled });
  const at = (word: string, iso: IsoTime | null | undefined) => (iso ? `${word} ${f.clock(iso)}` : word);
  const to = coder && (coder.length > LONG ? 'its chat' : coder);
  const lets = (is: 'resolve' | 'commit' | 'pull', what: string) => (to ? press(is, `Let ${to} ${what}`, true) : press('check', 'Check again'));

  if (t.status === 'done') return t.worktreePath ? says('finished', 'Finished, its worktree is still there', 'ring', press('finish again', 'Finish again')) : says('finished', at('Finished', t.log.at(-1)?.at), 'tick');
  const git = merge === 'error' ? null : merge;
  const pull = pullOf(f);
  const { names, since } = f.asks;
  if (names.length) return says('asks', `${names.length > 1 ? `${names.length} chats ask` : `${names[0]} asks`} you${since === null ? '' : `, ${f.span(f.now - since)}`}`, 'triangle', press('answer', 'Answer it', true), 'waits');
  if (f.failed) return says('failed', at(`${f.failed.name} failed`, f.failed.at), 'cross', f.failed.outside ? press('open', 'Open the chat', true) : press('restart', 'Restart', true), 'failed');
  if (f.cut) return says('cut', at(`${f.cut.name} was cut off`, f.cut.at), 'triangle', press('open', 'Open the chat', true), 'waits');
  if (f.untrusted !== null) return says('untrusted', `Not ready: you do not trust ${f.untrusted} yet`, 'ring');
  if (git?.running) return says('runs', git.running === 'merge' ? `Merging into ${t.baseBranch}…` : 'Pushing…', 'dot', press('cancel', 'Cancel'));
  if (f.works || git?.step === 'waits' || (git?.step === 'blocked' && git.blocker?.is === 'busy' && !f.held)) return says('works', 'At work', 'dot');
  if (t.merged || git?.step === 'landed' || pull?.merged) return says('merged', at('Merged', t.merged?.at), 'tick', press('finish', 'Finish branch', true));
  if (f.held) return says(f.held.is, f.held.says, 'ring', f.held.is === 'silent' ? press('open', 'Open the chat') : f.held.move ? press('move', `Move to ${f.held.move}`) : null);

  const { way = 'merge', step } = git ?? {};
  const failed = t.checks?.failed ?? 0;
  const broken = `Not ready: ${many(failed, 'check')} failed`;
  const back = to ? press('send back', 'Send back…', true) : null;
  if (step === 'conflict' || (way === 'push' && git?.conflicts?.length)) return says('conflict', `Not ready: conflicts with ${t.baseBranch}`, 'cross', lets('resolve', 'resolve it'), 'failed');
  if (git?.step === 'blocked') {
    const b = git.blocker;
    // A failed check stands first, and is the first thing to do.
    const blocked = (why: string, button = press('check', 'Check again')) => (failed ? says('blocked', `${broken}, ${why}`, 'cross', back ?? button, 'failed') : says('blocked', `Not ready: ${why}`, 'ring', button));
    if (b?.is === 'uncommitted') return blocked(`${many(b.files ?? b.items.length, 'file is', 'files are')} not committed`, lets('commit', 'commit'));
    if (b?.is === 'in the way') return blocked(`files in your copy of ${t.baseBranch} are in the way`);
    if (b?.ask === 'commit') return blocked('its code is on another branch', lets('commit', 'commit'));
    if (b?.ask === 'pull') return blocked(`${git.link || !git.base ? 'GitHub' : git.base.slice(0, -t.baseBranch.length - 1)} has commits that are not here`, lets('pull', 'merge them'));
    if (b?.ask === 'merge') return blocked(`git could not merge it with ${t.baseBranch}`, lets('resolve', 'resolve it'));
    return blocked(b?.text ?? 'git does not say why');
  }
  if (merge === 'error') return says('unknown', 'The app cannot say where its branch stands', 'ring', press('check', 'Check again'));
  if (!t.branch || step === 'empty') return f.stopped ? says('empty', at('Stopped', f.stopped.at), null) : says('empty', `Nothing to ${way} yet`, null);
  if (!step) return says('reading', f.restedAt ? at('Finished', f.restedAt) : 'Reading its branch…', 'ring'); // git has not answered: nobody knows more
  if (failed && !passedThere(f)) return says('checks', broken, 'cross', back, 'failed');

  const add = adds.length ? `, ${adds[0]}` : '';
  const open = !!add;
  if (step === 'ready') return says('ready', `Ready to ${way}${add}`, open ? 'ring' : 'tick', way === 'push' ? press('push', 'Push branch', !open) : press('merge', `Merge into ${t.baseBranch}`, !open));
  if (!pull) return says('pushed', `Pushed, no pull request yet${add}`, 'ring', press('open pull', 'Open pull request…', !open));
  return onGitHub();

  function onGitHub(): Verdict {
    const { number } = pull!;
    const news = t.pullNews;
    const look = press('github', 'Open on GitHub');
    const give = to ? press('give', `Give to ${to}…`, true) : look;
    const unknown = (why: string) => says('hubUnknown', `Pull request ${number} open, ${why}`, 'ring', look);
    if (!news) return unknown('GitHub has not answered');
    if (!news.now) return says('hubUnknown', 'Waits for GitHub: no answer yet for the last push', 'ring', look);
    const { count, running, asks, passed, unclear, unread } = news.checks;
    if (news.failed) return says('hubFailed', `Not ready: ${many(news.failed.count, 'check')} failed on GitHub`, 'cross', give, 'failed');
    if (news.asks) return says('hubChanges', `Not ready: ${news.asks.by.length > 1 ? `${news.asks.by.length} people` : literal(news.asks.by[0] ?? 'somebody')} asked for changes`, 'ring', news.comments ? give : look); // without a comment there is nothing to give
    if (running) return says('hubWaits', `Waits for GitHub: ${count - running - asks} of ${count} checks are done`, 'ring', look);
    if (asks) return says('hubWaits', `Waits for GitHub: ${many(asks, 'check needs', 'checks need')} somebody there`, 'ring', look);
    if (news.needsReview) return says('hubReview', 'Waits for a review on GitHub', 'ring', look);
    if (unread) return unknown('GitHub did not show all of it');
    if (unclear) return unknown(`${many(unclear, 'check has', 'checks have')} no result`);
    if (count && !passed) return unknown('no check ran on GitHub');
    if (news.draft) return says('hubUnknown', `Pull request ${number} is a draft`, 'ring', look);
    return says('hubReady', `Ready to merge on GitHub${add}`, open ? 'ring' : 'tick', { ...look, filled: !open });
  }
}

// Two answers to one question, both built: which question offers it and in which words, how each of the two stands, and what
// stands before the press on Keep. The app says what it knows of each and never which one is better. Pure.
import { answerName } from '../../shared/both';
import type { Chat, ChatBoth, DoneFinding, FinishBlocker, FinishResult, Id, IsoTime, Task, TaskPair, TrailSummary, UnheardFinding, UserQuestion } from '../../shared/protocol';
import { sentencesIn } from '../../shared/sentence';
import { atWork, asksHim } from '../../shared/map-data';
import { literal } from '../literal';
import { tok, type Model } from '../model';
import type { Thing } from '../side/thing';
import { took } from '../trail';

/* ---------- names ---------- */

const LONG = 28;
const inLine = (text: string): string => literal(text.replace(/\s+/g, ' ').trim());
export const called = (label: string): string => inLine(answerName(label));
const cut = (name: string): string => (name.length > LONG ? `${name.slice(0, LONG).trimEnd()}…` : name);
export const orOther = (name: string): string => (name.length > LONG ? 'the other one' : name);
const upper = (s: string): string => s.replace(/^./u, (x) => x.toLocaleUpperCase('en'));

export const buildsOf = (pair: TaskPair): string => `Builds “${called(pair.here)}”`;
// The words of the question that stand at its end: they say what the two are about.
export const lastOf = (question: string): string => inLine(sentencesIn(question).at(-1) ?? question);

/* ---------- the row at the question ---------- */

// Both halves of the cost: what the copy reads at once, with its size when the app knows it, and that two are at work from then on.
const will = (tokens: number | null): string => `A copy of this chat reads ${tokens && tokens >= 1000 ? `about ${tok(tokens)} tokens` : 'the whole talk'} again, then two chats use your limits.`;
const LATER = 'and you choose when you have seen them.';
const ENDS = 'An answer above ends this.';
export const MAKING = 'Making the second task…';

// Of a question of one part with one answer to choose: what else is said of it, `both` only when it is about this question.
export interface Asked {
  both: ChatBoth | null;
  writes: boolean; // a chat of Claude that writes the code of a task that is not one of two: the engine will say more
  setup: string; // the command that prepares a folder; ''
  tokens: number | null; // what the chat holds, which its copy reads again
}
export function askedOf(model: Pick<Model, 'project' | 'task' | 'account' | 'offline'>, c: Chat, requestId: string): Asked {
  const t = model.task(c.taskId);
  return {
    both: c.both?.requestId === requestId ? c.both : null,
    writes: !model.offline && c.isCoder && t?.status === 'open' && !t.pair && model.account(c.accountId).provider === 'claude',
    setup: model.project(c.projectId)?.setupCommand?.trim() ?? '',
    tokens: c.contextTokens,
  };
}

export interface RowSays {
  is: 'soon' | 'off' | 'ask' | 'failed' | 'picks' | 'making';
  title: string;
  whole?: string; // of a title with names that were cut
  bad?: string; // in red before the line
  line: string;
  cost?: string; // below a line that says something else: it stands before every press that builds. Or why there is no press now
  press: 'go' | 'choose' | null;
  two: readonly [here: string, there: string] | null; // the labels that a press takes, in the order of the question
  shut?: true; // the answers and Skip take no press any more
}
// Those that pass by themselves say why. The others would stand at most questions of a day: there the row is not there at all.
const PASSES: readonly ChatBoth['why'][] = ['busy', 'agents', 'account'];

// picks: the labels that he ticked, null: he does not choose. pressed: he pressed, and the engine has not said anything yet.
export function rowOf(questions: readonly UserQuestion[], { both, writes, setup, tokens }: Asked, picks: readonly string[] | null, pressed = false): RowSays | null {
  const [q, ...more] = questions;
  if (!q || more.length || q.multiSelect || q.options.length < 2) return null;
  const many = q.options.length > 2;
  const all = q.options.map((o) => o.label);
  if (new Set(all).size < all.length) return null; // nobody could say which one
  const [here, there] = many ? all.filter((l) => picks?.includes(l)) : all;
  const two = here !== undefined && there !== undefined ? ([here, there] as const) : null;
  const title = many ? 'Build two of them, then choose' : 'Build both, then choose';
  if (!both) return writes ? { is: 'soon', title, line: '', press: null, two: null } : null;
  if (both.making || pressed) {
    const step = both.making?.step ?? 'task';
    const does = {
      task: setup ? `${inLine(setup)} runs in its folder.` : 'It gets its own folder.',
      files: 'It takes along what is not committed.',
      chat: 'This chat is copied, with all that it knows.',
      answer: 'Both get their answer now.',
    }[step];
    return { is: 'making', title: MAKING, line: step === 'answer' ? does : `${does} ${ENDS}`, press: null, two: null, ...(step === 'answer' ? { shut: true } : {}) };
  }
  const notYet = !both.can && PASSES.includes(both.why) ? `Not yet: ${inLine(both.says ?? '')}` : undefined;
  // Why none was made stands there until he answers, also when it cannot be done any more.
  const failed = both.failed && { is: 'failed' as const, title, bad: 'Not made, and nothing was answered:', line: inLine(both.failed.says) };
  if (!both.can) return failed ? { ...failed, cost: notYet, press: null, two: null } : notYet ? { is: 'off', title, line: notYet, press: null, two: null } : null;
  if (picks && many) {
    const names = two?.map(called) ?? (here !== undefined ? [called(here)] : []);
    const says = (of: (name: string) => string) => (names.length > 1 ? `Build “${of(names[0]!)}” and “${of(names[1]!)}”` : names.length ? `“${of(names[0]!)}” and one more` : 'Choose two answers');
    return { is: 'picks', title: says(cut), whole: says((x) => x), line: two ? will(tokens) : `Both get built, ${LATER}`, press: two && 'go', two };
  }
  const press = many ? 'choose' : 'go';
  if (failed) return { ...failed, ...(many ? {} : { cost: will(tokens) }), press, two };
  return { is: 'ask', title, line: many ? `You say which two. Both get built, ${LATER}` : will(tokens), press, two };
}
// What a press on the row is about: one that was meant for another state, or for other answers, never counts.
export const keyOf = (row: RowSays): string => JSON.stringify([row.is, row.press, row.two, row.bad, row.line]);
// Two ticks at most, and a second press takes one off.
export const turned = (picks: readonly string[], label: string): readonly string[] => (picks.includes(label) ? picks.filter((l) => l !== label) : picks.length < 2 ? [...picks, label] : picks);

export const secondsOf = (since: IsoTime, now: number): string => took(Math.max(1000, now - Date.parse(since)));

/* ---------- the two ---------- */

// The one that was there first, then the one that was made.
export function pairOf(model: Pick<Model, 'task'>, t: Task | undefined): [Task & { pair: TaskPair }, Task & { pair: TaskPair }] | null {
  const other = t?.pair && model.task(t.pair.other);
  if (!t?.pair || !other?.pair || other.pair.other !== t.id) return null;
  return (t.pair.made ? [other, t] : [t, other]) as [Task & { pair: TaskPair }, Task & { pair: TaskPair }];
}
export const pairThing = (t: Task & { pair: TaskPair }): Extract<Thing, { kind: 'pair' }> => (t.pair.made ? { kind: 'pair', id: t.pair.other, other: t.id } : { kind: 'pair', id: t.id, other: t.pair.other });

// The one who writes its code now: another chat may have taken over since. null: nobody does.
export const whoBuilds = (t: Pick<Task, 'coderChatId'>): Id | null => t.coderChatId;
export const pairOfWho = (t: Task | undefined, chatId: Id): TaskPair | null => (t?.pair && whoBuilds(t) === chatId ? t.pair : null);

export type Stands = 'asks' | 'failed' | 'works' | 'limit' | 'stopped' | 'rests';
export function standsOf(c: Chat | undefined): Stands {
  if (!c) return 'stopped';
  if (asksHim(c)) return 'asks';
  if (c.state === 'crashed') return 'failed';
  if (c.state === 'account_limit') return 'limit';
  if (atWork(c) || ['starting', 'working', 'waiting_for_chat'].includes(c.state)) return 'works';
  return c.state === 'stopped' || c.closedAt ? 'stopped' : 'rests';
}

export const LOOK = 'Look at both';
// Beside the question on the map: the first of these that is true.
export function howBoth(two: readonly Stands[]): string {
  const n = (is: Stands) => two.filter((x) => x === is).length;
  for (const [is, says] of [['asks', 'asks you'], ['failed', 'failed'], ['limit', 'at its limit'], ['stopped', 'was stopped']] as const) if (n(is)) return `one ${says}`;
  return n('works') === 2 ? 'both at work' : n('works') ? 'one at work' : LOOK;
}

// ended: with a question that keeps nothing standing still. same: git says that it changed nothing since the question.
export type Half = Stands | 'ended' | 'same';
export function standing({ pair }: { pair: TaskPair }, is: Stands, endedAsking: boolean): Half {
  if (is !== 'rests') return is;
  return endedAsking ? 'ended' : pair.changed && !pair.changed.files.length && !pair.changed.more ? 'same' : 'rests';
}
// The sentence of Home for the two, where not both are at work: "Dialog is finished. Side panel is still at work." The app knows that
// a chat rests, never that its answer is built.
export const BOTH = 'Both are finished';
export function saysBoth(two: readonly { name: string; is: Half }[]): string {
  if (two.every((x) => x.is === 'rests')) return `${BOTH}: ${two.map((x) => x.name).join(' and ')}.`;
  const says: Record<Half, string> = { rests: 'is finished', ended: 'ended with a question', same: 'changed nothing', works: 'is still at work', asks: 'asks you', failed: 'failed', limit: 'is at its limit', stopped: 'was stopped' };
  const first = (is: Half) => ['failed', 'limit', 'stopped', 'rests', 'ended', 'same', 'works', 'asks'].indexOf(is);
  return [...two].sort((a, b) => first(a.is) - first(b.is)).map((x) => `${x.name} ${says[x.is]}.`).join(' ');
}

/* ---------- side by side ---------- */

// A run from before the question says nothing about either answer.
export function sinceThen(s: TrailSummary, since: IsoTime): TrailSummary {
  return { ...s, checks: s.checks.filter((c) => Date.parse(c.at) >= Date.parse(since)) };
}
// Nor do its words from before it.
export const saidSince = (c: Chat, since: IsoTime): string => (c.words?.said && Date.parse(c.words.said.at) >= Date.parse(since) ? literal(c.words.said.text) : '');
export const NO_RUN = 'No test run was seen since the question.';

export interface Other {
  name: string;
  works: boolean; // one of its chats is at work
  chats: number; // that stop with it
}
export const otherOf = (model: Pick<Model, 'chats'>, t: Task & { pair: TaskPair }): Other => {
  const its = model.chats.filter((c) => c.taskId === t.id && !c.closedAt && !c.found && !['stopped', 'crashed'].includes(c.state));
  return { name: called(t.pair.here), works: its.some((c) => standsOf(c) === 'works'), chats: its.length };
};
// What Keep does with the other one. It stands there before the press.
export function closes({ name, works, chats }: Other): string {
  const its = chats === 1 ? 'its chat stops and ' : chats ? `its ${chats} chats stop and ` : '';
  const what = works ? `${upper(orOther(name))} is still at work: ${chats > 1 ? `its ${chats} chats are` : 'it is'} stopped, and its folder goes.` : `Closes ${orOther(name)}: ${its}its folder goes.`;
  return `${what} Its branch stays. Nothing is merged.`;
}

export const closing = (other: string): string => `Closing ${orOther(other)}…`;

// Nothing was closed. A gate that names files or commits is about work that would be lost; the others pass or are mended in git.
export function refusal(kept: { name: string }, other: Other, blockers: readonly FinishBlocker[]): { title: string; anyway: string; deletes: string; says: string } {
  const lost = blockers.some((b) => b.items.length > 0);
  const [mine, its] = [kept.name.length > LONG ? 'this one' : kept.name, orOther(other.name)];
  return {
    title: `Nothing is closed yet: ${its} ${lost ? 'has work that is nowhere else' : 'cannot be closed now'}`,
    anyway: `Keep ${mine} anyway`,
    deletes: `Delete these and keep ${mine}`,
    says: `Keep ${mine} anyway ${other.chats ? `stops the ${other.chats > 1 ? `${other.chats} chats` : 'chat'} of ${its} and closes its task` : `closes the task of ${its}`}. Its folder and its branch stay on this Mac, and you can reopen it.`,
  };
}
// Finish stops the chats and looks again, and that second look can refuse too. The engine says it only in its sentence.
export const stoppedToo = ({ text }: Pick<FinishResult, 'text'>): string => /Its chats were stopped[^.]*\./.exec(text)?.[0] ?? '';
export const refusedWords = (kept: string, other: Other, result: FinishResult): string => [`${refusal({ name: kept }, other, result.blockers).title.replace('is closed yet', 'was closed')}.`, stoppedToo(result)].filter(Boolean).join(' ');
// What an agent warned of in one of the two, above Keep: a report from before the question is about both answers, and stands only on
// the page of the first. Without its words: they stand there.
// What was done there has no agent that wrote it.
export function warned(name: string, findings: readonly (Pick<UnheardFinding, 'by' | 'at'> | Pick<DoneFinding, 'what' | 'at'>)[], since: IsoTime): string {
  const [one, ...more] = findings;
  const reports = findings.every((f) => 'by' in f);
  const before = findings.every((f) => Date.parse(f.at) < Date.parse(since)) ? ', from before the question' : '';
  return `You may not have heard: ${more.length ? `${findings.length} ${reports ? 'warnings' : 'things'} in` : 'by' in one! ? `a warning of ${one.by.agent ? 'an agent' : 'a chat'} of` : 'something that was done in'} ${name}${before}`;
}
export const keptWords = (kept: string, other: string, branch: string | null): string => `Kept ${kept}. ${upper(orOther(other))} is finished${branch ? `, its branch ${inLine(branch)} stays` : ''}.`;
// One of the two went by another way than Keep.
export const onlyOne = (other: string, t: Task | undefined): string => `${upper(orOther(other))} ${!t ? 'is gone' : t.merged ? 'was merged' : 'was finished'}, so there is only one now.`;

// What the folder of the copy lacks: ignored by git, or left out by the app (TaskPair.left does not say which). Of a folder it can be
// a part. '' when it lacks nothing.
export function leftWords({ left = [], leftMore = 0, leftUnknown }: Pick<TaskPair, 'left' | 'leftMore' | 'leftUnknown'>): string {
  const [first, ...more] = left;
  if (!first) return leftUnknown ? 'The app could not see whether files that git ignores are missing in its folder.' : '';
  const n = more.length + leftMore;
  const it = n ? 'them' : 'it';
  return `${inLine(first)}${n ? ` and ${n.toLocaleString('en')} more are` : ' is'} not in its folder${left.some((x) => x.endsWith('/')) || leftMore ? ', or not whole' : ''}: git ignores ${it}, or the app leaves ${it} out.${leftUnknown ? ' There can be others: the app could not look at all.' : ''}`;
}

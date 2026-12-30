// What an agent warned of, or did, and the user may not have heard, in words: what stands among the things that weigh, the fold, and what goes
// into a field when he sends it back or asks. The words of an agent are always his own, in quote marks. What was done is said in a
// sentence of the model that read the change, and it is called so. That nobody told the user is the judgement of that model too: no
// words here say it as a fact, and none say that all is told. Pure.
import { literal } from '../../../shared/literal';
import { chatsWords } from '../../../shared/others';
import type { BranchFinding, BranchLook, DoneAnswer, DoneFinding, IsoTime, ReportPoints, TrailStep, Unheard, UnheardDone, UnheardDoneWhy, UnheardFinding, UnheardWhy } from '../../../shared/protocol';
import { sameQuote } from '../../../shared/quote';
import { nameOf } from '../../../shared/says';
import { isDone, pointsLeft, same, untoldIn, type Finding } from '../../../shared/unheard';
import { clock, resetTime, type Model } from '../../model';
import { isCommand } from '../../state/drafts';

export { isDone, KIND, onceOf, type Finding } from '../../../shared/unheard';

// What was done comes first: it goes in with the press. The answers have the most important one first.
const all = (u: Unheard | undefined): Finding[] => (u ? [...(u.done?.answer?.findings.filter((f) => !toldIn(u, f)) ?? []), ...reported(u)] : []);
// What agents wrote: the warnings, and the points of their reports that are worth a stop. One that a warning has too stands there only once.
const reported = (u: Unheard): UnheardFinding[] => {
  const warned = u.answer?.findings ?? [];
  return [...warned, ...(u.points?.list ?? []).filter((p) => p.stop && !warned.some((f) => f.at === p.at && f.place.seq === p.place.seq && f.place.chatId === p.place.chatId && sameQuote(f.text, p.text)))];
};
// The other points that nobody told him: they stand behind one line, and in no number of what waits for him.
export const untoldOf = (u: Unheard | undefined): ReturnType<typeof untoldIn> => untoldIn(u?.points, u ? [...(u.done?.answer?.findings ?? []), ...(u.done?.earlier ?? []), ...reported(u), ...u.earlier] : []);
// Does it stand beside the button, above Keep, in Switches and in the count on the map, and take a press back that began before it came? One
// that does not stands only in the section, below the others. This alone decides it.
const isLoud = (f: Finding): boolean => !(isDone(f) && f.quiet);
// The loud ones that he has done nothing with yet.
export const openOf = (u: Unheard | undefined): Finding[] => all(u).filter((f) => !f.did && isLoud(f));
// The rows of the section, and behind a number what he said that he knows, also of answers before this one.
export const rowsOf = (u: Unheard | undefined): Finding[] => all(u).filter((f) => f.did?.what !== 'known' && isLoud(f));
export const quietOf = (u: Unheard | undefined): Finding[] => all(u).filter((f) => f.did?.what !== 'known' && !isLoud(f));
export const knownOf = (u: Unheard | undefined): Finding[] => [...all(u), ...(u?.done?.earlier ?? []), ...(u?.earlier ?? [])].filter((f) => f.did?.what === 'known');
// Of an answer before this one.
export const isOld = (u: Unheard, f: Finding): boolean => ![...reported(u), ...(u.done?.answer?.findings ?? [])].some((x) => x.id === f.id);

// Also when he did something with that report: this one does not come in its place.
const toldIn = (u: Unheard, f: DoneFinding): boolean => !f.did && [...reported(u), ...(u.earlier ?? [])].some((r) => same(f, r));
export const proofOf = (u: Unheard, r: UnheardFinding): DoneFinding | undefined => u.done?.answer?.findings.find((f) => !f.did && same(f, r));

const NOT = 'not compared with what you were told';
const CAN_MISS = 'It can miss things';
// "at 10:11 PM", and of another day "on Wed 10:11 PM"
const at = (iso: IsoTime, now: number): string => {
  const said = clock(iso, now);
  return `${/^\d/.test(said) ? 'at' : 'on'} ${said}`;
};
const reports = ({ reports: n, leftOut }: { reports: number; leftOut: number }): string => (leftOut ? `${n} of ${n + leftOut} reports` : `${n} ${n === 1 ? 'report' : 'reports'}`);

/* ---------- why it was not compared ---------- */

type Said = 'before' | 'rules' | 'account' | 'limit' | 'cap' | 'refused';
const WHY: Record<Exclude<UnheardWhy | UnheardDoneWhy, Said>, string> = {
  none: 'no report that the app can read',
  off: 'switched off in Settings',
  provider: 'no Claude chat leads it',
  night: 'Night mode is on',
  big: 'what the chat told you is too long for it',
  cli: 'Claude Code on this Mac does not have a switch that the question needs',
  unreadable: 'the answer could not be read',
  failed: 'the question failed',
  walls: 'a chat of the branch is on an account that you keep separate',
};
const BIG = 'it is too big to be read';
// His own choice, or nothing that could be compared: only the fold says it, unless a finding of before still stands there.
const QUIET: UnheardWhy[] = ['none', 'off', 'rules', 'provider'];

// Is it asked by itself once it can be? Only what is newer than the last question leads to another one, and nothing in a task that is over.
const asksLater = (u: Pick<Unheard, 'asked' | 'newer' | 'toldSince'>): boolean => !u.asked || [u.newer, u.toldSince].some((x) => x && x > u.asked!);

const accountOf = (u: Pick<Unheard, 'leadId'>, model: Model) => {
  const lead = model.named(u.leadId);
  return lead ? model.accountOf(lead) : null;
};
const refused = (model: Model, what: string): string => `${asked(model) ?? 'the model'} would not read ${what}`;
const asked = (model: Model): string | undefined => model.app.unheard?.ways.find((w) => w.provider === 'claude')?.model;
function why(u: Omit<Unheard, 'why'> & { why?: UnheardWhy | UnheardDoneWhy }, model: Model, open: boolean): string {
  const setting = model.app.unheard;
  switch (u.why) {
    case undefined:
    case 'before':
      return 'it is from before the app did that';
    case 'refused':
      return refused(model, 'them');
    case 'cap':
      return setting ? `today's ${setting.most} are used up` : "today's questions are used up";
    case 'limit': {
      const account = accountOf(u, model);
      const name = account?.name ?? 'its account';
      // Its own question met the limit: that one is not asked again, and nobody knows any more which limit it was.
      if (!open || !asksLater(u)) return `a limit of ${name} was used up`;
      const limits = account && model.limits(account.id);
      const all = !limits || [limits.fiveHour, limits.weekly].some((w) => (w?.usedPct ?? 0) >= 100);
      return `${all ? name : `${asked(model) ?? 'its model'} on ${name}`} is used up${u.until ? `, and the app asks after ${resetTime(u.until, model.now).replace(/^at /, '')}` : ''}`;
    }
    case 'rules':
    case 'account':
      return sentence(u.says ?? (u.why === 'rules' ? 'The rules do not allow it.' : 'The account of the chat that leads it cannot run now.'));
    default:
      return WHY[u.why];
  }
}
export const sentence = (text: string): string => `${text[0]!.toUpperCase()}${text.slice(1)}${/[.!?…]$/.test(text) ? '' : '.'}`;
// A reason in whole sentences stands behind a full stop, one in a few words behind a colon.
const because = (u: Unheard, model: Model, open: boolean): string => `${u.why === 'rules' || u.why === 'account' ? '.' : ':'} ${why(u, model, open)}`;

/* ---------- beside the merge, and in the fold ---------- */

// Below the findings, quiet; null: there is nothing to say here. It stands only in a task that is open.
export function footLine(u: Unheard | undefined, model: Model): string | null {
  if (!u) return null;
  if (u.state === 'asking') return 'Comparing the reports with what you were told…';
  if (u.why === 'before') return `The reports were ${NOT} yet`;
  if (u.answer) return openOf(u).length || (u.newer && !QUIET.includes(u.why!)) ? both(more(u), later(saysTold(u) ? u : { ...u, toldSince: null }, model, true, true)) : null;
  if (u.why === 'none') return apart(u, model);
  return u.state !== 'not' || QUIET.includes(u.why!) ? null : `The reports were ${NOT}${because(u, model, true)}`;
}
// What the lead told him since matters there only to a finding of the reports that is still open. The change has its own look (changeLine).
const saysTold = (u: Unheard): boolean => u.state !== 'asking' && !!u.answer && !!u.toldSince && openOf(u).some((f) => !isDone(f));
const both = (...said: (string | null)[]): string | null => said.filter(Boolean).join('. ') || null;
// The model counted more than the two that it may give: a number, as far as it says so.
const more = ({ answer }: Unheard): string | null => (answer?.more ? `And ${answer.more} more in the reports` : null);
// Agents that a lead with other tasks too started itself, and of which nobody can tell whether they worked for this one.
const apart = (u: Unheard, model: Model): string | null =>
  !u.apart ? null : u.apart === 1 ? `An agent of ${leadName(u, model)} reported too, and was not compared` : `${u.apart} agents of ${leadName(u, model)} reported too, and were not compared`;
// What came after the answer and was not compared; null: nothing did. beside: the button, right below the finding that it is about; elsewhere it
// says that this holds for the reports, as the look at the change can have had these words.
function later(u: Unheard, model: Model, open: boolean, beside = false): string | null {
  const [report, told] = [u.newer && `he report of ${clock(u.newer, model.now)}`, u.toldSince && toldAt(u.toldSince, u, model)];
  if (!report && !told) return null;
  const what =
    report && told
      ? beside ? `T${report} and w${told} were not compared` : `T${report} was not compared, and no report with w${told}`
      : report ? `T${report} was ${NOT}` : beside ? `W${told} was not compared` : `The reports were not compared with w${told}`;
  return `${what}${u.state === 'not' ? because(u, model, open) : ''}`;
}
const toldAt = (iso: IsoTime, u: Unheard, model: Model): string => `hat ${leadName(u, model)} told you ${at(iso, model.now)}`;
const leadName = (u: Unheard, model: Model): string => {
  const lead = model.named(u.leadId);
  return lead ? nameOf(lead) : 'the chat that leads it';
};

const thousands = (n: number) => Math.round(n / 1000).toLocaleString('en');
// How much of the change it read; null: all of it.
function partOf({ letters: { read, of } }: DoneAnswer): string | null {
  if (read >= of) return null;
  const [a, b] = [thousands(read), thousands(of)];
  return a === b || a === '0' ? `${read.toLocaleString('en')} of ${of.toLocaleString('en')} letters` : `${a} of ${b} thousand letters`;
}
// What the model named and the app could not use, for whatever reason: no findings, and no "nothing found" either.
const named = ({ model, unplaced: n, findings }: DoneAnswer): string => `${model} named ${n} ${findings.length ? 'more' : n === 1 ? 'thing' : 'things'} that the app could not place`;
const commandsOf = ({ commands: { read, of } }: DoneAnswer): string | null => (read < of ? `${read.toLocaleString('en')} of ${of.toLocaleString('en')} commands` : null);
export const smaller = (n: number): string => `${n} smaller ${n === 1 ? 'thing' : 'things'}`;
// Why nobody looked at the change. Of a limit the app knows only when it ends, not whether it asks again.
function whyNot(u: Unheard, d: UnheardDone, model: Model): string {
  if (d.why === 'refused') return refused(model, 'it');
  if (d.why === 'big') return BIG;
  if (d.why !== 'limit') return why({ ...u, why: d.why, says: d.says }, model, false);
  const ends = d.until && Date.parse(d.until) > model.now ? `is used up until ${resetTime(d.until, model.now).replace(/^at /, '')}` : 'was used up';
  return `a limit of ${accountOf(u, model)?.name ?? 'its account'} ${ends}`;
}
const notLooked = (u: Unheard, d: UnheardDone, model: Model): string => `he change ${d.answer ? 'as it is now ' : ''}was not looked at${d.why === 'rules' || d.why === 'account' ? '.' : ':'} ${whyNot(u, d, model)}`;
// His own choice, a task from before, or one that no Claude chat leads: silent, unless a finding of an older change still stands there.
const HIS: UnheardDoneWhy[] = ['before', 'off', 'rules', 'provider'];
const openDone = (u: Unheard): boolean => openOf(u).some(isDone);

// The change, below the findings; null: nobody has to know more of it here. tells: what he was told since is not said yet.
function changeLine(u: Unheard, model: Model, tells: boolean): string | null {
  const d = u.done!;
  if (d.state === 'asking') return 'Reading the change…';
  if (d.state === 'not') return HIS.includes(d.why!) && !openDone(u) ? null : `T${notLooked(u, d, model)}`;
  const part = d.answer && partOf(d.answer);
  return [part && `${d.answer!.model} read ${part} of the change`, tells && openDone(u) && d.toldSince && `W${toldAt(d.toldSince, u, model)} was not compared`].filter(Boolean).join('. ') || null;
}
// What the app read and could not read, of the reports and of the change, and what holds for both only once: quiet beside the merge of several
// tasks (Switches). The end of a task says only that not all was read (uncheckedLine) and leaves the reason to the fold.
export function footLines(u: Unheard | undefined, model: Model): string[] {
  const reports = footLine(u, model);
  const d = u?.done;
  if (!d) return reports ? [reports] : [];
  if (u.state === 'asking' && d.state === 'asking') return ['Comparing the reports and the change with what you were told…'];
  const change = changeLine(u, model, !saysTold(u));
  const once = reports && change && u.state === 'not' && d.state === 'not' && !u.answer && !d.answer && u.why === d.why && u.says === d.says && !['big', 'refused'].includes(d.why!);
  if (once) return [`The reports were ${NOT}, and t${notLooked(u, d, model)}`];
  return [reports, change].filter((x) => x !== null);
}

// Beside the button, and only when the reports or the change were not read, or not all of it: an empty place there would read as "nothing found".
// never: no chat leads the task, so nobody ever looks. Null: all was read, there was nothing to read, he switched it off, or a look at it is
// still to end or to begin.
export function uncheckedLine(u: Unheard | undefined, never = false): string | null {
  const reports = !u ? never : u.state === 'not' && !u.answer && u.why !== 'none' && u.why !== 'off';
  if (reports) return 'The reports were not checked';
  if (!u) return null;
  const { answer, done: d } = u;
  const missed = u.state !== 'asking' && u.why !== 'off' && !!(u.newer || answer?.leftOut || u.apart);
  const change = !d ? never : d.state === 'not' ? d.why !== 'off' : d.state === 'looked' && !!(partOf(d.answer!) ?? commandsOf(d.answer!));
  return missed || change ? 'Not everything was checked' : null;
}

// Always one, so that no empty place reads as "all is well". open: the engine can still look at this task. Null: it looks at none.
export function foldLine(u: Unheard | undefined, model: Model, open: boolean): string | null {
  if (!model.app.unheard) return null;
  if (!u) return notAsked(model, open);
  if (u.why === 'before') return 'Not compared yet';
  const { answer } = u;
  const found = answer && `${reported(u).length || 'Nothing'} found in ${reports(answer)} ${at(answer.at, model.now)}${untoldOf(u).his.length ? `; ${smaller(untoldOf(u).his.length)}` : ''}`;
  if (u.state === 'asking') return found ? `${found}. Comparing them again now` : 'Comparing them now';
  const agents = apart(u, model);
  if (!found) return both(`No${because(u, model, open)}`, agents)!;
  const since = both(more(u), later(u, model, open), agents);
  return since || !(reported(u).length || untoldOf(u).his.length) ? `${found}. ${since ?? CAN_MISS}` : found;
}

const notAsked = ({ app: { unheard: x } }: Model, open: boolean): string => (x!.fixed ? `No. ${x!.fixed}` : !x!.on ? `No: ${WHY.off}` : open ? 'Not yet' : 'No');
// The same for the change.
export function foldChange(u: Unheard | undefined, model: Model, open: boolean): string | null {
  if (!model.app.unheard) return null;
  const d = u?.done;
  if (!d) return notAsked(model, open);
  if (d.why === 'before') return 'Not yet';
  const { answer } = d;
  const found = answer && foundIn(answer, model);
  if (d.state === 'asking') return found ? `${found}. Reading it again now` : 'Reading it now';
  if (d.state === 'not') return found ? `${found}. T${notLooked(u, d, model)}` : `No${d.why === 'rules' || d.why === 'account' ? '.' : ':'} ${whyNot(u, d, model)}`;
  return answer!.findings.length || answer!.unplaced ? found! : `${found}. ${CAN_MISS}`;
}
function foundIn(a: DoneAnswer, model: Model): string {
  const [part, commands, when] = [partOf(a), commandsOf(a), at(a.at, model.now)];
  const loud = a.findings.filter(isLoud).length;
  const small = a.findings.length - loud;
  if (!a.findings.length && a.unplaced) return `${named(a)}, ${when}`;
  const where = `${part ? `${part} of it` : 'it'}${commands ? ` and in ${commands}` : ''}`;
  const says = !loud && small ? `Nothing that you would stop for in ${where}, as far as ${a.model} can see, ${when}` : `${loud || 'Nothing'} found in ${where} ${when}`;
  return `${says}${small ? `; ${smaller(small)}` : ''}${a.unplaced ? `. ${named(a)}` : ''}`;
}

// Below the last of them: who read what and when, and what was not read.
export function underIt(u: Unheard, model: Model, open: boolean): string {
  const { answer, done: d } = u;
  const parts = answer?.leftOut || (d?.answer && (partOf(d.answer) ?? commandsOf(d.answer)));
  const read = [
    answer && `${answer.model} compared ${reports(answer)} with what you were told, ${at(answer.at, model.now)}`,
    d?.answer && `${d.answer.model} read ${[((part) => (part ? `${part} of the change` : 'the change'))(partOf(d.answer)), commandsOf(d.answer)].filter(Boolean).join(' and ')} ${at(d.answer.at, model.now)}`,
  ].filter(Boolean);
  if (!read.length) return '';
  const since = answer ? both(more(u), u.state === 'asking' ? 'It compares them again now' : later(u, model, open), apart(u, model)) : footLine(u, model);
  const change = d?.state === 'asking' ? 'It reads the change now.' : d?.state === 'not' && !HIS.includes(d.why!) ? `T${notLooked(u, d, model)}` : null;
  const rest = [d?.answer?.unplaced ? named(d.answer) : null, since, change, ...ofPoints(u.points, u, model, open)].filter((x) => x !== null).map(sentence);
  const by = [...new Set([answer?.model, d?.answer?.model].filter(Boolean))];
  // All of it by one model: in short.
  if (!parts && by.length === 1) {
    const last = [answer?.at, d?.answer?.at].filter((x) => x !== undefined).sort().at(-1)!;
    return [`${by[0]} read ${[d?.answer && 'the change', answer && 'the reports'].filter(Boolean).join(' and ')} ${at(last, model.now)}. It can be wrong.`, ...rest].join(' ');
  }
  return [...read.map((x) => `${x}.`), `${CAN_MISS}.`, ...rest].join(' ');
}

// Of the points of the reports: how many there were, and what of them has no answer.
function ofPoints(p: ReportPoints | undefined, u: Unheard, model: Model, open = false): string[] {
  if (!p) return [];
  if (p.why) return [`${p.missed ? `${p.missed} ${p.missed === 1 ? 'point' : 'points'}` : 'The points'} of the reports ${p.missed === 1 ? 'was' : 'were'} ${NOT}${because({ ...u, why: p.why }, model, open)}`];
  const told = p.list.filter((x) => x.quiet?.told).length;
  return [...(told ? [`Of the ${p.list.length} points of the reports you were told ${told}, as far as ${p.model} can see`] : []), ...pointsLeft(p, p.model)];
}

/* ---------- words for a field ---------- */

const ASKS: Record<Finding['kind'], string> = {
  ...{ 'never real': 'Try it for real, and tell me what came out.', open: 'Mend this, or tell me why it has to stay.', decision: 'My decision: ' },
  ...{ 'left out': 'Put it in, or tell me why it has to stay out.', test: 'Put the test back as it was, or tell me why it had to change.', invented: 'Put the real value there, or tell me where this one comes from.' },
  ...{ 'changed beyond the order': 'Take that out again, or tell me why it is needed.', guessed: 'Put the real value there, or tell me where this one comes from.', 'decided alone': 'My decision: ', elsewhere: 'Mend this, or tell me why it has to stay.' },
  ...{ hidden: 'Let the error show, or tell me why it has to stay hidden.', lost: 'Bring it back if you can, and tell me what is gone.' },
};

// Who wrote it, as the chat that reads this knows him. The quote stays whole: by it the engine sees what he sent. He sends it as his own
// message, so what the CLI would take in it for a wish of his (a file, a way to work) is marked as words of a chat, also in the names.
const wrote = (f: UnheardFinding, to: string, by: string): string => {
  const own = f.by.chatId === to;
  const name = isCommand(by) ? `“${chatsWords(by)}”` : chatsWords(by);
  return `${f.by.agent ? `${own ? 'Your agent' : `An agent of ${name},`} “${chatsWords(f.by.agent)}”${own ? '' : ','}` : own ? 'You' : name} wrote: “${chatsWords(f.text)}”`;
};
export const backWords = (f: UnheardFinding, to: string, by: string): string => `${wrote(f, to, by)} ${ASKS[f.kind]}`;
// since: that chat told him something after the answer, so this can be among it.
export const askWords = (f: UnheardFinding, to: string, by: string, since = false): string =>
  `${wrote(f, to, by)} ${since || (f.by.chatId === to && !f.by.agent) ? '' : 'I did not read that from you. '}Is it still so, and what does it mean for me?`;

// The same for what was done: the model's sentence, and the line that shows it, which others wrote. The app marks the message as the words
// of a model by that sentence, so it stands whole; the line can be a whole file.
const FIELD = 300;
const quoted = (text: string): string => `“${chatsWords(text)}”`;
const shows = (f: DoneFinding, to: string, ran: string): string => {
  const { place } = f;
  const line = lineOf(f);
  const own = 'chatId' in place && place.chatId === to;
  const where =
    'file' in place
      ? `${quoted(place.file)}${place.line === null ? '' : `, line ${place.line}`}${place.gone && place.line !== null ? ' before the change' : ''}`
      : place.agent
        ? `a command of ${own ? 'your agent' : `an agent of ${quoted(ran)},`} ${quoted(place.agent)}`
        : `a command of ${own ? 'yours' : quoted(ran)}`;
  if (line === null) return `It shows in ${where}, which ${'file' in place && place.gone ? 'was deleted as a whole' : 'has no line to show'}.`;
  return `It shows in ${where}: ${quoted(line.length > FIELD ? `${line.slice(0, FIELD)}…` : line)}`;
};
const read = (f: DoneFinding, model: string, to: string, ran: string): string => `${model} read the change and says: ${quoted(f.what)} ${shows(f, to, ran)}`;
// ran: the name of the chat that has the command.
export const backDone = (f: DoneFinding, model: string, to: string, ran: string): string => `${read(f, model, to, ran)} ${ASKS[f.kind]}`;
// by: the name of the chat with the warning that belongs to it. Only a finding of a branch outside a task has one, never one of a task.
export const askDone = (f: DoneFinding, model: string, to: string, ran: string, since = false, by = ''): string => {
  const { warned: w } = f;
  const told = since || !!w?.told || (!!w && w.by.chatId === to && !w.by.agent);
  return `${read(f, model, to, ran)} ${w ? `${wrote(w, to, by)} ` : ''}${told ? '' : 'I did not read that from you. '}Is it so, and what does it mean for me?`;
};

// Why a quiet one is quiet, by the model: words that told him, as they stand there, or that he would not mind. And what he wrote of it.
export const whyQuiet = ({ quiet: q }: Pick<DoneFinding, 'quiet'>, model: string): string =>
  literal(`${model} thinks that ${q!.told ? `these words told you: “${q!.told}”` : `you would not mind${q!.why ? `: ${sentence(q!.why)}` : '.'}`}${q!.asked ? ` You wrote: “${q!.asked}”` : ''}`);
// Of a file that went as a whole, or that is no text, the engine has no line: only its own head for the model.
export const lineOf = ({ place, line }: DoneFinding): string | null => ('file' in place && place.line === null && line.startsWith('--- FILE ') ? null : line.trim());

/* ---------- where it stands ---------- */

// The step among all of them that has the whole report: the agent's own, else the order that the chat answered with it.
export function reportStep(steps: readonly TrailStep[], { place, by }: UnheardFinding): string | undefined {
  const holds = steps.filter((s) => s.rows?.chatId === place.chatId && s.rows.ranges.some(([from, to]) => place.seq >= from && place.seq <= to));
  const agents = holds.filter((s) => s.kind === 'agent');
  const ends = (s: TrailStep) => s.rows!.ranges.at(-1)![1] === place.seq;
  const step = by.agent
    ? (agents.findLast((s) => s.name === by.agent && ends(s)) ?? agents.findLast((s) => s.name === by.agent) ?? agents.findLast(ends))
    : holds.findLast((s) => ['order', 'ask', 'tell', 'started'].includes(s.kind));
  return step?.id;
}

/* ---------- a branch that belongs to no task ---------- */

export const proofFor = (l: BranchLook, r: UnheardFinding): DoneFinding | undefined => l.findings.find((f): f is DoneFinding & BranchFinding => isDone(f) && !f.did && !f.warned && same(f, r));

// The last line of its page: what the model compared, and what it did not get. chat: who told him.
export function underLook(l: BranchLook, chat: string, model: Model): string {
  const { why, ...read } = l.change;
  const changed = !why && !l.order; // else there is no change to read
  const done: DoneAnswer = { ...read, at: l.at, model: l.model, commit: l.commit, findings: l.findings.filter((f): f is DoneFinding & BranchFinding => isDone(f)) };
  const u: Unheard = { state: 'not', why: l.reports.why, at: l.at, leadId: l.chatId, asked: null, newer: null, toldSince: null, answer: null, earlier: [] };
  const part = partOf(done);
  const what = [!l.reports.why && l.reports.read > 0 && reports({ reports: l.reports.read, leftOut: l.reports.leftOut }), changed && (part ? `${part} of the change` : 'the change'), changed && commandsOf(done)].filter((x) => !!x);
  const all = [what.slice(0, -1).join(', '), what.at(-1)].filter(Boolean).join(' and ');
  return [
    ...(what.length ? [`${l.model} compared ${all} with what ${chat} told you, ${at(l.at, model.now)}.`] : []),
    `${CAN_MISS}.`,
    ...(l.order ? ['Nothing was pushed for it, so only the reports were read.'] : []),
    ...(l.reports.more ? [`And ${l.reports.more} more in the reports.`] : []),
    ...(read.unplaced ? [sentence(named(done))] : []),
    ...ofPoints(l.points, u, model).map(sentence),
    ...(l.reports.why && l.reports.why !== 'none' ? [sentence(`The reports were ${NOT}${because(u, model, false)}`)] : []),
    ...(why ? [sentence(`T${notLooked(u, { state: 'not', at: l.at, why, toldSince: null, answer: null, earlier: [] }, model)}`)] : []),
  ].join(' ');
}

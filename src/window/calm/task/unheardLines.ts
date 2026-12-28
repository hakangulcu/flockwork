// What an agent warned of and the user may not have heard, in words: the lines beside Merge or Push, the fold, and what goes into a
// field when he sends it back or asks. The words of an agent are always his own, in quote marks. That nobody told the user is the
// judgement of a model: no words here say it as a fact, and none say that all is told. Pure.
import { chatsWords } from '../../../shared/others';
import type { IsoTime, TrailStep, Unheard, UnheardFinding, UnheardWhy } from '../../../shared/protocol';
import { nameOf } from '../../../shared/says';
import { clock, resetTime, type Model } from '../../model';
import { isCommand } from '../../state/drafts';

export const KIND: Record<UnheardFinding['kind'], string> = { 'never real': 'Never tried for real', open: 'Can still go wrong', decision: 'For you to decide' };

// What he has done nothing with yet. While somebody works on the task again the end hides them (End.tsx).
export const openOf = (u: Unheard | undefined): UnheardFinding[] => u?.answer?.findings.filter((f) => !f.did) ?? [];
// The rows of the section, and behind a number what he said that he knows, also of answers before this one.
export const rowsOf = (u: Unheard | undefined): UnheardFinding[] => u?.answer?.findings.filter((f) => f.did?.what !== 'known') ?? [];
export const knownOf = (u: Unheard | undefined): UnheardFinding[] => [...(u?.answer?.findings ?? []), ...(u?.earlier ?? [])].filter((f) => f.did?.what === 'known');

const NOT = 'not compared with what you were told';
const CAN_MISS = 'It can miss things';
// "at 10:11 PM", and of another day "on Wed 10:11 PM"
const at = (iso: IsoTime, now: number): string => {
  const said = clock(iso, now);
  return `${/^\d/.test(said) ? 'at' : 'on'} ${said}`;
};
const reports = ({ reports: n, leftOut }: { reports: number; leftOut: number }): string => (leftOut ? `${n} of ${n + leftOut} reports` : `${n} ${n === 1 ? 'report' : 'reports'}`);

/* ---------- why it was not compared ---------- */

const WHY: Record<Exclude<UnheardWhy, 'before' | 'rules' | 'account' | 'limit' | 'cap'>, string> = {
  none: 'no report that the app can read',
  off: 'switched off in Settings',
  provider: 'no Claude chat leads it',
  night: 'Night mode is on',
  big: 'what the chat told you is too long for it',
  cli: 'Claude Code on this Mac does not have a switch that the question needs',
  refused: 'the model would not read it',
  unreadable: 'the answer could not be read',
  failed: 'the question failed',
};
// His own choice, or nothing that could be compared: only the fold says it, unless a finding of before still stands there.
const QUIET: UnheardWhy[] = ['none', 'off', 'rules', 'provider'];

// Is it asked by itself once it can be? Only what is newer than the last question leads to another one, and nothing in a task that is over.
const asksLater = (u: Unheard): boolean => !u.asked || [u.newer, u.toldSince].some((x) => x && x > u.asked!);

function why(u: Unheard, model: Model, open: boolean): string {
  const setting = model.app.unheard;
  switch (u.why) {
    case undefined:
    case 'before':
      return 'it is from before the app did that';
    case 'cap':
      return setting ? `today's ${setting.most} are used up` : "today's questions are used up";
    case 'limit': {
      const lead = model.named(u.leadId);
      const account = lead ? model.accountOf(lead) : null;
      const name = account?.name ?? 'its account';
      // Its own question met the limit: that one is not asked again, and nobody knows any more which limit it was.
      if (!open || !asksLater(u)) return `a limit of ${name} was used up`;
      const limits = account && model.limits(account.id);
      const all = !limits || [limits.fiveHour, limits.weekly].some((w) => (w?.usedPct ?? 0) >= 100);
      const asked = setting?.ways.find((w) => w.provider === 'claude')?.model ?? 'its model';
      return `${all ? name : `${asked} on ${name}`} is used up${u.until ? `, and the app asks after ${resetTime(u.until, model.now).replace(/^at /, '')}` : ''}`;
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
  if (u.answer) return openOf(u).length || (u.newer && !QUIET.includes(u.why!)) ? both(more(u), later(u, model, true)) : null;
  if (u.why === 'none') return apart(u, model);
  return u.state !== 'not' || QUIET.includes(u.why!) ? null : `The reports were ${NOT}${because(u, model, true)}`;
}
const both = (...said: (string | null)[]): string | null => said.filter(Boolean).join('. ') || null;
// The model counted more than the two that it may give: a number, as far as it says so.
const more = ({ answer }: Unheard): string | null => (answer?.more ? `And ${answer.more} more in the reports` : null);
// Agents that a lead with other tasks too started itself, and of which nobody can tell whether they worked for this one.
const apart = (u: Unheard, model: Model): string | null =>
  !u.apart ? null : u.apart === 1 ? `An agent of ${leadName(u, model)} reported too, and was not compared` : `${u.apart} agents of ${leadName(u, model)} reported too, and were not compared`;
// What came after the answer and was not compared; null: nothing did.
function later(u: Unheard, model: Model, open: boolean): string | null {
  const [report, told] = [u.newer && `he report of ${clock(u.newer, model.now)}`, u.toldSince && `hat ${leadName(u, model)} told you ${at(u.toldSince, model.now)}`];
  if (!report && !told) return null;
  const what = report && told ? `T${report} and w${told} were not compared` : report ? `T${report} was ${NOT}` : `W${told} was not compared`;
  return `${what}${u.state === 'not' ? because(u, model, open) : ''}`;
}
const leadName = (u: Unheard, model: Model): string => {
  const lead = model.named(u.leadId);
  return lead ? nameOf(lead) : 'the chat that leads it';
};

// Always one, so that no empty place reads as "all is well". open: the engine can still look at this task. Null: it looks at none.
export function foldLine(u: Unheard | undefined, model: Model, open: boolean): string | null {
  const setting = model.app.unheard;
  if (!setting) return null;
  if (!u) return setting.fixed ? `No. ${setting.fixed}` : !setting.on ? `No: ${WHY.off}` : open ? 'Not yet' : 'No';
  if (u.why === 'before') return 'Not compared yet';
  const { answer } = u;
  const found = answer && `${answer.findings.length || 'Nothing'} found in ${reports(answer)} ${at(answer.at, model.now)}`;
  if (u.state === 'asking') return found ? `${found}. Comparing them again now` : 'Comparing them now';
  const agents = apart(u, model);
  if (!found) return both(`No${because(u, model, open)}`, agents)!;
  const since = both(more(u), later(u, model, open), agents);
  return since || !answer!.findings.length ? `${found}. ${since ?? CAN_MISS}` : found;
}

// The last line of the section.
export function underIt(u: Unheard, model: Model, open: boolean): string {
  const { answer } = u;
  if (!answer) return '';
  const since = both(more(u), u.state === 'asking' ? 'It compares them again now' : later(u, model, open), apart(u, model));
  return `${answer.model} compared ${reports(answer)} with what you were told, ${at(answer.at, model.now)}. ${CAN_MISS}.${since ? ` ${sentence(since)}` : ''}`;
}

/* ---------- words for a field ---------- */

const ASKS: Record<UnheardFinding['kind'], string> = { 'never real': 'Try it for real, and tell me what came out.', open: 'Mend this, or tell me why it has to stay.', decision: 'My decision: ' };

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

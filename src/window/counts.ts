// How many need him, and how many chats and agents are at work. The one place that counts them: the tabs, the bottom line,
// Home, All projects and the map all say these numbers.
import { asksHim, works } from '../shared/map-data';
import type { Chat, ChatWords, Id, Provider, Task } from '../shared/protocol';
import { TOGETHER, endedAsking, failedSince, presentAgents } from '../shared/says';
import { awaitsAnswer, isQuiet, isWorking, type Model } from './model';
import { NEXT } from './state/pages';

export interface Counts {
  waits: Chat[]; // who stands still for him: who asks, was cut off by a quit, or failed
  asks: Chat[]; // of these, all but who only failed. Only they "wait for you"
  tasks: Task[]; // the suggested ones, the oldest first: each stands still until he presses Start or Dismiss
  ended: Chat[]; // the others that need him: their question at the end of a turn is still open, the newest first. They rest, or work on
  chats: number; // at work, as far as the app knows: not a silent one, nor one that answers a short question. One that waits for him is counted there, not here
  agents: number; // at work, whatever their chat does
  left: readonly Id[]; // in no number: leftOut
  reads: boolean; // the first look at the open chats goes on: what is not found yet does not count as nobody
}

// Its sign in the list of chats is the yellow triangle (listWords.ts).
const asks = (model: Model, c: Chat): boolean => (NEXT ? !model.offline && (asksHim(c) || model.cutOff(c)) : model.waitsForYou(c) || !!c.needs?.length);
// It stands still for him: the yellow triangle, and the red cross until he presses Seen. A white sign (silent, used up) does not: there
// is nothing to answer. The earlier look counts these too. Not for what may type into a terminal: see mayAsk.
export const waitsForHim = (model: Model, c: Chat): boolean => (NEXT ? asks(model, c) || (c.state === 'crashed' && model.needsYou(c)) : model.needsYou(c));
// The question that a turn of it ended with, until he answers it, writes to that chat or presses Seen. Nothing stands still for it: what is
// sent to the chat reaches it, and no key, message or Restart waits for this. The earlier look does not know of it.
export const questionOf = (model: Model, c: Chat): NonNullable<ChatWords['ends']> | null => (NEXT && !model.offline ? endedAsking(c) : null);
// THE rule of who needs him, for every number and sign that he sees, and for these alone: it stands still for him, or its question is open.
export const needsUser = (model: Model, c: Chat): boolean => waitsForHim(model, c) || !!questionOf(model, c);
// Chats that failed, and agents of them, which he has seen since (Model.needsYou, Model.failed), or of a chat that is left out. No number counts these, and while somebody
// else of the piece works they do not say how it stands.
export function seenFailures(model: Model): Set<Id> {
  if (model.offline) return new Set();
  return new Set(model.chats.flatMap((c) => [...(c.state === 'crashed' && !waitsForHim(model, c) ? [c.id] : []), ...presentAgents(c).flatMap((a) => (a.state === 'failed' && (leftOut(model).has(c.id) || !failedSince(c).includes(a)) ? [a.id] : []))]));
}
// So many are counted, and nobody of them asks: the number is white.
export const isCalm = (model: Model, chats: readonly Chat[]): boolean => NEXT && chats.length > 0 && !chats.some((c) => asks(model, c) || questionOf(model, c));

// It has given no sign for long: nobody knows whether it is at work, also once he has looked at it. isWorking still says that it may
// be, for what must not take it for ended. The earlier look counts it as at work.
export const isSilent = (c: Chat): boolean => NEXT && isQuiet(c);

// Its terminal may show a question: it needs him in any way, waits at its start, or nobody knows. No keys go into it by themselves.
export const mayAsk = (model: Model, c: Chat): boolean => model.offline || !!c.asksTrust || !!c.screenWaits || model.needsYou(c);
// Of these, those whose terminal shows a question now, as far as the app knows.
export const asksOnScreen = (c: Chat): boolean => awaitsAnswer(c) || !!c.asksTrust || !!c.screenWaits;

// A command of a chat asked a model one thing (map/next/wings/questions.ts): that is a question, and no chat of his.
export const isShort = (c: Pick<Chat, 'found' | 'parentId'>): boolean => c.found === 'command' && !!c.parentId;

// A command of another chat started it, in a terminal too, and he never wrote to it since: its first order was no word of his.
export const ranForAnother = (c: Chat): boolean => c.found === 'command' || (!!c.found && !!c.parentId && !c.words?.hisAt);

// Those of them that rest and belong to no piece of work, as the one that started them is gone: what a command ran for nobody that the
// app knows is no chat of his, so Home has no row for it, and no sign or number that he sees counts it. One at work or that needs him is
// none of these.
const lefts = new WeakMap<Model, ReadonlySet<Id>>();
export function leftOut(model: Model): ReadonlySet<Id> {
  let left = lefts.get(model);
  if (!left) lefts.set(model, (left = new Set(NEXT && model.chats.some(ranForAnother) ? model.projects.flatMap((p) => restingAlone(model, p.id)) : [])));
  return left;
}
function restingAlone(model: Model, project: Id): Id[] {
  return works(model.app, project).flatMap(({ chats }) => {
    const known = new Set<Id>(); // of this piece of work so far, those that show
    return chats.flatMap(({ id, by }) => {
      const c = model.chat(id);
      if (!c || !model.live(c)) return [];
      const alone = !model.task(c.taskId) && !(by && known.has(by));
      known.add(id);
      return alone && ranForAnother(c) && !isWorking(c) && !needsUser(model, c) ? [id] : [];
    });
  });
}

// project: of that one alone; else of all.
export function countOf(model: Model, project?: Id): Counts {
  if (model.offline) return { waits: [], asks: [], tasks: [], ended: [], chats: 0, agents: 0, left: [], reads: false }; // not known
  const here = (x: { projectId: Id }) => project === undefined || x.projectId === project;
  const live = model.chats.filter((c) => here(c) && model.live(c));
  return {
    waits: live.filter((c) => waitsForHim(model, c)),
    asks: live.filter((c) => waitsForHim(model, c) && asks(model, c)),
    // The earlier Home does not show them, so there they do not count either.
    tasks: NEXT ? model.tasks.filter((t) => here(t) && t.status === 'suggested').sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)) : [],
    ended: live
      .flatMap((c) => [waitsForHim(model, c) ? null : questionOf(model, c)].flatMap((q) => (q ? [{ c, at: q.at }] : [])))
      .sort((a, b) => b.at.localeCompare(a.at) || a.c.id.localeCompare(b.c.id))
      .map((x) => x.c),
    chats: live.filter((c) => !isShort(c) && isWorking(c) && !isSilent(c) && !waitsForHim(model, c)).length,
    agents: live.reduce((n, c) => n + (c.agents ?? []).filter((a) => a.state === 'working').length, 0),
    left: live.filter((c) => leftOut(model).has(c.id)).map((c) => c.id),
    reads: !!model.app.readsOpenChats,
  };
}

// The one number that every page says: all chats that need him, each once, and the suggested tasks.
export const needsHim = ({ waits, ended, tasks }: Pick<Counts, 'waits' | 'ended' | 'tasks'>): number => waits.length + ended.length + tasks.length;
// Nobody of these asks him, they only failed: the number is white.
export const onlyFailed = ({ asks, ended, tasks }: Pick<Counts, 'asks' | 'ended' | 'tasks'>): boolean => !asks.length && !ended.length && !tasks.length;
// Who asks him in any way, without who only failed: for a headline that says that apart. "3 ask you"
export const askHim = ({ asks, ended }: Pick<Counts, 'asks' | 'ended'>): Chat[] => [...asks, ...ended];

export const suggestedWait = (n: number): string => `${n} suggested ${n === 1 ? 'task waits' : 'tasks wait'} for you`;
// Not "nobody waits for you": a chat at its limit does, in a way.
export const NOBODY_WAITS = 'No chat asks you';
export const endedWords = (n: number): string => `${n} ${n === 1 ? 'chat' : 'chats'} ended with a question`;

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
// "8 chats and 23 agents at work"; nothing where nobody is.
export function atWorkWords({ chats, agents }: Pick<Counts, 'chats' | 'agents'>): string {
  const who = [chats && many(chats, 'chat'), agents && many(agents, 'agent')].filter(Boolean).join(' and ');
  return who && `${who} at work`;
}

// Whose colour the lit sign has, null: white, as for a local model.
const colourOf = (model: Model, c: Chat): Provider | null => [model.accountOf(c).provider].find((p) => p && p !== 'local') ?? null; // in the Claude app nobody may know the account
const isLit = (c: Chat): boolean => isWorking(c) && !isSilent(c);
// Of a project, a tab or the bottom line: that of the one model at work there, white where several are.
export function modelAtWork(model: Model, chats: readonly Chat[]): Provider | null {
  const at = chats.filter(isLit);
  const [one, ...more] = new Set((at.length ? at : chats).map((c) => colourOf(model, c)));
  return more.length ? null : (one ?? null);
}
// Of a piece of work: that of its lead, who is the first of these, while he or his agents work; else of who has worked longest. While
// only a job of it goes on, of the lead.
export function pieceAtWork(model: Model, [lead, ...others]: readonly Chat[]): Provider | null {
  if (!lead) return null;
  const since = (c: Chat) => c.words?.orderAt ?? c.lastTurnAt ?? c.createdAt;
  const [longest] = isLit(lead) ? [] : others.filter(isLit).sort((a, b) => since(a).localeCompare(since(b)));
  return colourOf(model, longest ?? lead);
}

const goes = (c: Chat): boolean => !isSilent(c) && (isWorking(c) || (c.state === 'starting' && !c.asksTrust));

// How far a piece of work of several chats is: "2 of 3 chats at work, 1 finished", "Both chats finished". '' for one chat alone, and
// where neither is known.
export function farWords(all: readonly Chat[]): string {
  const chats = all.filter((c) => !isShort(c));
  const n = chats.length;
  if (n < 2) return '';
  const works = chats.filter(goes).length;
  const done = chats.filter((c) => (c.state === 'idle' || c.state === 'finished_unread') && !isWorking(c) && !!c.words?.answeredAt).length;
  const of = (x: number) => (x < n ? `${x} of ${n} chats` : n === 2 ? 'Both chats' : `All ${n} chats`);
  return works ? `${of(works)} at work${done ? `, ${done} finished` : ''}` : done ? `${of(done)} finished` : '';
}

export const MODELS: Record<Provider, string> = { claude: 'Claude', gemini: 'Gemini', local: 'a local model', grok: 'Grok', codex: 'Codex' };
// The short questions of one chat to one model stand together, from two on: "7 questions to Gemini: 3 at work, 4 answered".
export function questionWords(chats: readonly Chat[], providerOf: (c: Chat) => Provider): { of: Chat[]; says: string; failed: string }[] {
  const all = new Map<string, Chat[]>();
  for (const c of chats.filter((c) => isShort(c) && !asksHim(c))) {
    const key = `${c.parentId} ${providerOf(c)}`;
    all.set(key, [...(all.get(key) ?? []), c]);
  }
  return [...all.values()].filter((of) => of.length >= TOGETHER).map((of) => {
    const failed = of.filter((c) => c.state === 'crashed').length;
    const works = of.filter((c) => c.state !== 'crashed' && goes(c)).length;
    const answered = of.filter((c) => c.state !== 'crashed' && !goes(c) && !isSilent(c) && !!c.words?.answeredAt).length;
    const head = `${of.length} questions to ${MODELS[providerOf(of[0]!)]}`;
    const parts = [works && `${works} at work`, answered && `${answered} answered`].filter(Boolean).join(', ');
    return { of, says: answered === of.length ? `${head}, all answered` : parts ? `${head}: ${parts}` : head, failed: failed ? `${failed} failed` : '' };
  });
}

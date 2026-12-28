// What the list of chats says of each: the words, the order and the colours of the map (stateOf in map/next/wings/world.ts).
import { asksHim, startsNow } from '../shared/map-data';
import { staysCutOff } from '../shared/cuts';
import type { Chat, IsoTime } from '../shared/protocol';
import { SILENT, canceledThere, silentFor, usedUp } from '../shared/says';
import { usedUpUntil } from './accountWords';
import { isCalm, isSilent, waitsForHim } from './counts';
import { cap, lasted } from './map/next/wings/world';
import { clock, CUT_OFF, isWorking, SIGNS, type Model, type Shape, type Sign } from './model';
import { chatsText, signTogether } from './taskFold';

export interface ListWords {
  sign: Shape;
  word: string; // beside the sign; '' where that says it alone: at work and finished
  full: string; // for the tooltip and a screen reader
  short: string; // the word also where the list shows none
  still: boolean; // silent or used up: white, as yellow is only for who waits for him and red for what failed
}

const RING: Shape = 'new';
// SIGNS has the words of the earlier look for these two.
const shortOf = (sign: Sign): string => (sign === 'working' ? 'At work' : sign === 'done' ? 'Finished' : SIGNS[sign].word);

// When its last turn ended before its time: he stopped it, here or in its terminal, or the app quit. Null: it did not, or nobody knows.
export const haltedAt = (c: Chat): IsoTime | null => (c.state === 'stopped' ? c.stoppedAt : (canceledThere(c) ?? (staysCutOff(c) ? c.words?.cutAt : null))) ?? null;

export function listWords(model: Model, c: Chat): ListWords {
  const says = (sign: Shape, short: string, full = short, still = false): ListWords => ({ sign, word: short, full, short, still });
  if (!model.offline) {
    if (asksHim(c)) return says('waiting', 'Asks you');
    if (model.cutOff(c)) return says('waiting', 'Cut off', CUT_OFF);
    if (c.state === 'account_limit') {
      const until = c.limitResetsAt && !c.limitGuess && Date.parse(c.limitResetsAt) > model.now ? c.limitResetsAt : null;
      return says(RING, cap(usedUp('')), cap(usedUpUntil(until, model.now)), true);
    }
    if (c.quietSince) return says(RING, SILENT, silentFor(lasted(model.now - Date.parse(c.quietSince))), true);
  }
  const is = model.sign(c);
  const sign = is === 'working' && startsNow(c) ? 'starting' : is;
  const short = shortOf(sign);
  const at = (iso: string | null | undefined, word = short) => (iso ? `${word} ${clock(iso, model.now)}` : word);
  const { dot } = SIGNS[sign];
  switch (sign) {
    case 'working':
      return { ...says(dot, short), word: '' };
    case 'done':
      return { ...says(dot, short, at(c.lastTurnAt)), word: '' };
    case 'unread':
      return says(dot, short, `${at(c.lastTurnAt, shortOf('done'))}, not read yet`);
    case 'crashed':
      return says(dot, short, at(c.words?.failed?.at ?? c.lastTurnAt));
    case 'stopped':
      return says(dot, short, at(haltedAt(c) ?? c.lastTurnAt));
    default:
      return says(dot, short, sign === 'chat' ? model.label(c) : SIGNS[sign].label);
  }
}

// The same of a folded task, or of a project here and in its tab: the sign of the chat that matters most. offers: suggested tasks
// that wait for him there. calm: nobody of those counted asks.
export function taskWords(model: Model, chats: readonly Chat[], offers = 0): Pick<ListWords, 'sign' | 'short' | 'still'> & { needCount: number; calm: boolean; failed: boolean } {
  const all = chats.map((c) => listWords(model, c));
  const failed = all.find((x) => x.sign === 'crashed');
  const rest = signTogether(model, chats);
  const one = chats.find((c) => model.dot(c) === rest);
  const waits = all.filter((x) => x.sign === 'waiting');
  const problem = model.problem(chats.filter((c) => !isWorking(c) && !model.needsYou(c))); // also beside one that is silent
  const says = (sign: Shape, short: string) => ({ sign, short, still: false });
  const { sign, short, still } = model.offline
    ? says('offline', shortOf('offline'))
    : (waits.find((x) => x.full !== CUT_OFF) ??
      waits[0] ??
      (offers ? says('waiting', 'Suggested') : null) ??
      failed ??
      all.find((x) => x.sign === 'working' || x.sign === 'starting') ??
      (problem ? says('problem', `${shortOf('done')}, ${problem}`) : null) ??
      all.find((x) => x.still) ??
      says(rest, shortOf(one ? model.sign(one) : 'new')));
  const counted = chats.filter((c) => waitsForHim(model, c));
  return { sign, short, still, needCount: counted.length, calm: isCalm(model, counted), failed: !!failed };
}

export function chatsAtWork(model: Model, chats: readonly Chat[], where: string): string {
  const n = chats.filter((c) => model.atWork(c) && !isSilent(c)).length;
  return `${chatsText(chats.length)} ${where}${n ? `, ${n} at work` : ''}`;
}

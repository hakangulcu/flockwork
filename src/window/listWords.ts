// What the list of chats says of each: the words, the order and the colours of the map (stateOf in map/next/wings/world.ts).
import { asksHim, startsNow } from '../shared/map-data';
import type { Chat } from '../shared/protocol';
import { SILENT, canceledThere, silentFor, usedUp } from '../shared/says';
import { usedUpUntil } from './accountWords';
import { isSilent } from './counts';
import { cap, lasted } from './map/next/wings/world';
import { clock, CUT_OFF, SIGNS, type Model, type Shape, type Sign } from './model';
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
      return says(dot, short, at(canceledThere(c) ?? c.stoppedAt ?? c.lastTurnAt));
    default:
      return says(dot, short, sign === 'chat' ? model.label(c) : SIGNS[sign].label);
  }
}

// The same of a folded task, or of a project in All projects: the sign of the chat that matters most.
export function taskWords(model: Model, chats: readonly Chat[]): Pick<ListWords, 'sign' | 'short' | 'still'> & { needCount: number; failed: boolean } {
  const all = chats.map((c) => listWords(model, c));
  const failed = all.find((x) => x.sign === 'crashed');
  const rest = signTogether(model, chats);
  const one = chats.find((c) => model.dot(c) === rest);
  const waits = all.filter((x) => x.sign === 'waiting');
  const { sign, short, still } = waits.find((x) => x.full !== CUT_OFF) ?? waits[0] ?? failed ?? all.find((x) => x.still) ?? { sign: rest, short: shortOf(one ? model.sign(one) : 'new'), still: false };
  return { sign, short, still, needCount: chats.filter((c) => model.needsYou(c)).length, failed: !!failed };
}

export function chatsAtWork(model: Model, chats: readonly Chat[], where: string): string {
  const n = chats.filter((c) => model.atWork(c) && !isSilent(c)).length;
  return `${chatsText(chats.length)} ${where}${n ? `, ${n} at work` : ''}`;
}

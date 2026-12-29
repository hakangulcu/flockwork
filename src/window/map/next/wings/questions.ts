// Short questions: what one chat asks one model with commands, each time a new chat that answers once. From two on they are one card,
// "7 questions to Gemini", with how many are answered. A press on it opens the list below it, where each of them can be pressed.
import { atWork, asksHim, type MapChat, type MapState } from '../../../../shared/map-data';
import type { Id, Provider, TranscriptEvent } from '../../../../shared/protocol';
import { isShort } from '../../../counts';
import { FOOT, ROOF, forHim } from './camera';
import type { Chat, Model } from './model';

export interface Question {
  id: Id; // of the chat that answers it
  text: string;
  is: 'works' | 'failed' | 'over';
  at: number; // since when it works, or when it ended
}

// Whom they ask, in the same words in the list and in Messages.
export const NAMES: Record<Provider, string> = { claude: 'Claude', gemini: 'Gemini', local: 'a model on this Mac', codex: 'Codex', grok: 'Grok' };
// Such a sentence says how to answer, and not what is asked.
const HOW = /^(you(?: are|['’]re| may| must| can)\b|act as\b|(?:please )?(?:read only|only read|do not|don['’]t|never|answer|reply|be|keep|use|change nothing)\b|sen bir\b|sadece\b|yalnızca\b|hiçbir)/i;
export function questionIn(text: string): string {
  const all = text.replace(/\s+/g, ' ').trim().split(/(?<=[.!?…:])\s+/);
  return all.find((s) => s && !HOW.test(s)) ?? '';
}

// The state of the project as the map shows it: such chats stand in it as one, and what was written to them went to that one.
// within: in which of these a chat stands. all: their questions, those at work first, then the newest.
export function together(app: MapState, project: Id, transcripts: Readonly<Record<Id, readonly TranscriptEvent[]>>): { app: MapState; within: Map<Id, Id>; all: Map<Id, Question[]> } {
  const vendors = new Map((app.accounts ?? []).map((a) => [a.id, a.provider]));
  const groups = new Map<Id, MapChat[]>();
  for (const c of app.chats) {
    if (c.projectId !== project || !isShort(c) || asksHim(c)) continue;
    const key = `asked:${c.parentId}:${vendors.get(c.accountId) ?? ''}`;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  const [within, all, ones] = [new Map<Id, Id>(), new Map<Id, Question[]>(), new Map<Id, MapChat>()];
  for (const [id, chats] of groups) {
    if (chats.length < 2) continue;
    const list = [...chats].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)).map((c, i): Question => {
      const is = atWork(c) ? 'works' : c.state === 'crashed' ? 'failed' : 'over';
      const first = transcripts[c.id]?.find((e) => e.item.type === 'user_text')?.item;
      const text = [first?.type === 'user_text' ? first.text : '', c.words?.asked?.text ?? '', c.words?.name?.text ?? ''].map(questionIn).find(Boolean) ?? `Question ${i + 1}`;
      return { id: c.id, text, is, at: Date.parse(is === 'works' ? c.createdAt : (c.words?.answeredAt ?? c.lastTurnAt ?? c.createdAt)) };
    });
    all.set(id, list.sort((a, b) => Number(b.is === 'works') - Number(a.is === 'works') || b.at - a.at));
    const newest = chats.reduce((a, b) => (Date.parse(b.lastTurnAt ?? b.createdAt) > Date.parse(a.lastTurnAt ?? a.createdAt) ? b : a));
    const works = chats.find(atWork);
    ones.set(chats[0]!.id, {
      ...(works ?? newest), id, name: `${chats.length} questions to ${NAMES[vendors.get(newest.accountId) ?? 'local']}`, state: works?.state ?? 'idle',
      createdAt: chats.map((c) => c.createdAt).sort()[0]!, lastTurnAt: newest.lastTurnAt, step: null, agents: [], words: undefined, plan: undefined, quietSince: null, closedAt: null, stoppedAt: null, unread: false,
    });
    for (const c of chats) within.set(c.id, id);
  }
  if (!within.size) return { app, within, all };
  const at = (id: string) => within.get(id) ?? id;
  return {
    within, all,
    app: { ...app, chats: app.chats.flatMap((c) => ones.get(c.id) ?? (within.has(c.id) ? [] : [c])), messages: app.messages.map((x) => (within.has(x.from) || within.has(x.to) ? { ...x, from: at(x.from), to: at(x.to) } as typeof x : x)) },
  };
}

const howMany = (c: Chat, is: Question['is']): number => c.asked!.filter((q) => q.is === is).length;
// "3 at work", "1 failed", "4 answered": what is not there is left out.
export const countsOf = (c: Chat): { text: string; is: 'work' | 'failed' | 'over' }[] =>
  ([['works', 'at work', 'work'], ['failed', 'failed', 'failed'], ['over', 'answered', 'over']] as const).flatMap(([of, says, is]) => {
    const n = howMany(c, of);
    return n ? [{ text: n === c.asked!.length && of === 'over' ? 'all answered' : `${n} ${says}`, is }] : [];
  });

/* ---------- the list below the card ---------- */

export const [ROW, MORE] = [46, 27]; // px of the map for one question, and for the line that opens the others
const [TOP, FEW] = [16, 8];
export function shownOf(m: Model, c: Chat): Question[] {
  if (!c.asked || !m.lists.has(c.id)) return [];
  return m.lists.has(`${c.id}:all`) || c.asked.length <= FEW ? c.asked : c.asked.slice(0, FEW);
}
export const listHigh = (m: Model, c: Chat): number => {
  const n = shownOf(m, c).length;
  return n ? (TOP + n * ROW + (n < c.asked!.length ? MORE : 0)) * m.Z : 0;
};
// A press on the card opens the list, and a second one closes it. id: of the card, or of its last line. The map stays as large as it is,
// and moves up only as far as the list needs, never past the card.
export function toggle(m: Model, id: string): void {
  const opens = !m.lists.delete(id);
  if (opens) m.lists.add(id);
  m.recount = true;
  const c = m.byId.get(id.replace(/:all$/, ''));
  if (c?.is !== 'chat') return;
  forHim(m);
  if (!opens) return;
  const [top, end] = [(c.y - c.h! / 2) * m.k + m.ty, (c.y + c.h! / 2 + listHigh(m, c)) * m.k + m.ty];
  const up = Math.min(end - (m.VH - FOOT), top - m.top.bottom - ROOF);
  if (up > 0) m.aim = [m.k, m.tx, m.ty - up];
}

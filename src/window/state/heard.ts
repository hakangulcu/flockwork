// The question "Who heard this?" that stands now, with its answer, what he chose and what he wrote. It asks the engine as soon as a
// question stands, again until all chats are read, and again when a chat of the answer begins or ends its turn: a question costs no
// turn and sends nothing. Only his press sends (tell).
import type { AppState, HeardOf, HeardTold, Id, WhoHeard } from '../../shared/protocol';
import { FIRST, onMapOf, planOf, settled, ticked, tickedAll, woken, type OnMap, type Ticks, type Told } from '../heard';
import { LOST, type Connection } from './client';
import { draftOf, setDraft } from './drafts';

export interface Question {
  of: HeardOf; // without a part
  part: string | null; // what he asks with; null: all of it
  answer: WhoHeard | null; // the last one that came
  answers: string | null; // the part that it answers
  whole: number | null; // chats that have all of the sentence
  is: 'asks' | 'late' | 'there' | 'failed'; // late: no answer after a moment
  why: string; // of 'failed', the engine's sentence; '': none came
  chooses: boolean; // he writes, and says who gets it
  text: string;
  ticks: Ticks;
  sends: boolean;
  unsent: '' | 'not' | 'unknown'; // unknown: the link broke before the answer, so it may have gone out
  told: Told | null; // what came of his last press
}

const LATE = 400; // ms
const AGAIN = 1_000; // between two questions that he did not ask himself
const keyOf = (of: HeardOf) => `${of.chatId} ${of.seq} ${of.text}`;
const fieldOf = (of: HeardOf) => `heard:${keyOf(of)}`; // what he wrote there and did not send is kept as in every other field
export const sameOf = (a: HeardOf, b: HeardOf): boolean => keyOf(a) === keyOf(b);
export const fresh = (of: HeardOf): Question => ({ of, part: null, answer: null, answers: null, whole: null, is: 'asks', why: '', chooses: false, text: '', ticks: FIRST, sends: false, unsent: '', told: null });

// He asks with other words now, and no answer to them came: what the map says of the ones before is not true of these.
const noneYet = (q: Question | null): boolean => !!q && q.answers !== q.part && (q.is === 'late' || q.is === 'failed');

export class HeardNow {
  now: Question | null = null;
  onMap: OnMap | null = null; // the same one until the answer is another, or he told them something
  private readonly listeners = new Set<() => void>();
  private turn = 0; // of the question that counts: an answer to an earlier one is dropped
  private runs = false;
  private again = false; // something changed while it was asked
  private last = 0;
  private app: AppState | null = null;
  private stands = ''; // how the chats of the answer stood when it came
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly conn: Pick<Connection, 'send'>) {}

  subscribe = (f: () => void): (() => void) => (this.listeners.add(f), () => void this.listeners.delete(f));
  get = (): Question | null => this.now;
  getMap = (): OnMap | null => this.onMap;

  private set(next: Partial<Question>): void {
    if (!this.now) return;
    const was = this.now;
    this.now = { ...was, ...next };
    this.draw(was);
  }
  private draw(was: Question | null): void {
    const q = this.now;
    if (q?.answer !== was?.answer || q?.told !== was?.told || noneYet(q) !== noneYet(was)) this.onMap = q?.answer ? onMapOf(q.answer, q.told, q.of) : null;
    if (this.onMap && noneYet(q) && this.onMap.chats.size) this.onMap = { ...this.onMap, chats: new Map(), words: new Map() };
    this.listeners.forEach((f) => f());
  }

  // The question that stands at the side; null: none any more.
  show(of: HeardOf | null): void {
    if (of && this.now && keyOf(of) === keyOf(this.now.of)) return;
    if (!of && !this.now) return;
    const was = this.now;
    this.stop();
    const text = of ? draftOf(fieldOf(of)) : '';
    this.now = of && { ...fresh({ chatId: of.chatId, seq: of.seq, text: of.text }), text, chooses: !!text };
    this.draw(was);
    if (of) void this.ask();
  }

  private stop(): void {
    this.turn++;
    this.runs = this.again = false;
    clearTimeout(this.timer);
  }

  // With one of the parts, or with all of it: who gets the correction is chosen anew, his words stay.
  with(part: string | null): void {
    if (!this.now || (part === this.now.part && this.now.is !== 'failed')) return;
    this.stop();
    this.set({ part, ticks: FIRST, told: null, unsent: '' });
    void this.ask();
  }

  private async ask(): Promise<void> {
    const turn = ++this.turn;
    const { of, part } = this.now!;
    const here = () => turn === this.turn && !!this.now;
    this.runs = true;
    this.again = false;
    this.last = Date.now();
    const same = this.now!.answers === part ? this.now!.answer : null;
    if (!same) this.set({ is: 'asks', why: '' });
    const late = setTimeout(() => here() && this.now!.is === 'asks' && this.set({ is: 'late' }), LATE);
    try {
      for (let whole = false, was: WhoHeard | null = same; ; whole = true) {
        const app = this.app;
        const got = (await this.conn.send({ type: 'who_heard', of: { ...of, ...(part !== null && { part }) }, ...(whole && { whole: true }) })) as WhoHeard;
        if (!here()) return;
        const answer = (was = { ...got, chats: settled(was?.chats ?? [], got.chats) });
        this.set({ answer, answers: part, is: 'there', why: '', ...(part === null && { whole: got.chats.filter((h) => h.heard === 'has' && h.place).length }) });
        this.stands = this.standing(this.app);
        if (app && this.standing(app) !== this.stands) this.again = true;
        if (got.whole) break;
        if (whole) await new Promise((r) => (this.timer = setTimeout(r, AGAIN)));
        if (!here()) return;
      }
    } catch (e) {
      if (!here()) return;
      // What stands there was true a moment ago, and the link comes back.
      if (!same) this.set({ is: 'failed', why: e instanceof Error && !/^(Not connected|The connection)/.test(e.message) ? e.message : '' });
    } finally {
      clearTimeout(late);
      if (here()) {
        this.runs = false;
        if (this.again) this.refresh();
      }
    }
  }

  // The same question again, without a word of it: at most once in a moment.
  refresh(): void {
    if (!this.now) return;
    if (this.runs) return void (this.again = true);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.ask(), Math.max(0, this.last + AGAIN - Date.now()));
  }
  retry(): void {
    if (this.now?.is === 'failed') void this.ask();
  }
  // The engine is there, maybe again.
  connected(): void {
    if (this.now?.is === 'failed' && !this.now.why) this.retry();
    else this.refresh();
  }

  // The app as it is now. Begins or ends a chat of the answer a turn, it is told in another way.
  look(app: AppState): void {
    this.app = app;
    const stands = this.standing(app);
    if (stands === this.stands) return;
    this.stands = stands;
    if (stands) this.refresh();
  }
  private standing(app: AppState | null): string {
    const ids = new Set(this.now?.answer?.chats.map((h) => h.chatId));
    if (!app || !ids.size) return '';
    return app.chats.filter((c) => ids.has(c.id)).map((c) => `${c.id} ${c.state} ${c.openElsewhere} ${c.closedAt ?? ''} ${app.tasks.find((t) => t.id === c.taskId)?.status ?? ''}`).join('\n');
  }

  /* ---------- the field ---------- */

  choose(on: boolean): void {
    if (!this.now || this.now.chooses === on) return;
    this.set({ chooses: on });
    if (on) this.refresh(); // so that the button says what is true now
  }
  write(text: string): void {
    if (this.now) setDraft(fieldOf(this.now.of), text);
    this.set({ text, chooses: true, unsent: '' });
  }
  private tick(next: (t: Ticks) => Ticks): void {
    if (this.now) this.set({ ticks: next(this.now.ticks) });
  }
  one = (id: Id, on: boolean): void => this.each(id, (h) => this.tick((t) => ticked(t, h, on)));
  wake = (id: Id, on: boolean): void => this.each(id, (h) => this.tick((t) => woken(t, h, on)));
  all = (is: 'has' | 'may', on: boolean): void => this.tick((t) => tickedAll(t, this.now!.answer!.chats.filter((h) => h.heard === is), on));
  private each(id: Id, f: (h: WhoHeard['chats'][number]) => void): void {
    const h = this.now?.answer?.chats.find((x) => x.chatId === id);
    if (h) f(h);
  }

  // His press.
  async tell(): Promise<void> {
    const q = this.now;
    if (!q?.answer || q.is !== 'there' || q.sends || !q.text.trim()) return;
    const { to } = planOf(q.ticks, q.answer.chats);
    if (!to.length) return;
    const here = () => this.now && keyOf(this.now.of) === keyOf(q.of);
    this.set({ sends: true, unsent: '' });
    const sent = new Date().toISOString();
    try {
      const { chats } = (await this.conn.send({ type: 'tell_heard', of: q.of, text: q.text, to })) as HeardTold;
      if (draftOf(fieldOf(q.of)) === q.text) setDraft(fieldOf(q.of), null);
      if (here()) this.set({ sends: false, chooses: false, text: '', told: { chats, text: q.text.trim(), sent, at: new Date().toISOString() } });
    } catch (e) {
      if (here()) this.set({ sends: false, unsent: e instanceof Error && e.message === LOST ? 'unknown' : 'not' });
    }
    this.refresh();
  }
  tellAgain(): void {
    this.set({ told: null, chooses: true });
  }
}

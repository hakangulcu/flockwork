// Four promises about work at a limit, for the random runs (limits-world.ts). They are checked over the whole run, from what
// the user and the CLIs see and the messages in the store, without another engine to compare with:
// 1. What was stopped or interrupted starts no turn by itself.
// 2. A chat of which the user reads that it goes on by itself has its turn then, or they read why not.
// 3. Work that still waits at the end was named: to the user, or to who asked for it.
// 4. A tell that was taken by a chat at its limit goes in or waits; is it dropped, its sender reads so.
import type { Chat, ChatNews, EngineEvent, Id, Message } from '../../src/shared/protocol.js';

const SOON = 15_000; // a CLI takes a while to start, and to end before a move
export const GO_ON = /and finish your reply\.$/; // the app's prompt for a turn that was cut ends so
const TAKE_UP = /go on with your last message\.$/; // and for one that was refused, of which there is no message
// A note rides along with the next turn, or is news on what the chat asked ("[Your ask, …]"): that may start a turn too.
const isWork = (m: Message | undefined): boolean => !!m && m.kind !== 'note';
const starts = (m: Message | undefined): boolean => isWork(m) || !!m?.text.startsWith('[');
// Its card says why it does not start: a local model has one place, or the user has its session open in a terminal.
const cardSays = (chat: ChatNews | undefined): boolean => !!chat && (chat.openElsewhere || !!chat.step?.text.startsWith('Waiting for '));
const WAITS = /(\w+) \((?:cut off in its turn|\d+ messages?)\)/g;

interface Seen {
  ended: Set<Id>; // messages that were stopped or interrupted, and in no turn since
  endedCut: boolean; // a cut turn, or the one that went on with it, was; and the chat has done no work since
  cut: boolean; // a turn that a limit cut may go on
  refused: boolean; // the last turn did no work before its limit
  cutTold: boolean; // the user read that the cut turn waits
  turn: { given: Id[]; goesOn: boolean; cut: boolean } | null; // the last one: its messages, was it for a cut one, and did one wait besides
  started: number;
  goesOn: { at: number; said: string } | null; // what the user read, until its turn begins
  state: string;
  owed: Set<Id | 'cut'>; // what waited in it at a limit, and has not gone on
  limit: boolean; // the user knows that it stands at a limit: until a turn of it ends well, the tries that hit it again are no news
  named: boolean; // it is off its limit, and the user read since that its work waits
}

export interface Look {
  chat(name: string): Chat | undefined;
  message(id: Id): Message | undefined;
  inApp(chatId: Id): boolean;
  queued(chatId: Id): Message[];
  given(chatId: Id): Id[]; // the messages of its turn
  heard(id: Id): boolean; // did who sent this message hear that it waits?
  looks(chatId: Id): boolean; // does the app look for an account for it?
  holdsCut(chatId: Id): boolean; // for a cut turn of it, or has it still to go on with one?
}

export class Promises {
  readonly broken: string[] = [];
  private readonly began = Date.now();
  private readonly all = new Map<string, Seen>();
  private readonly tells = new Set<Id>(); // that wait, or did, in a chat at its limit

  constructor(private readonly look: () => Look) {}

  private of(name: string): Seen {
    let s = this.all.get(name);
    if (!s) this.all.set(name, (s = { ended: new Set(), endedCut: false, cut: false, refused: false, cutTold: false, turn: null, started: 0, goesOn: null, state: 'idle', owed: new Set(), limit: false, named: false }));
    return s;
  }

  private breaks(what: string): void {
    this.broken.push(`${((Date.now() - this.began) / 1000).toFixed(3)} ${what}`);
  }

  // A turn begins, with a prompt of the engine, or (null) by what the user typed or the CLI did.
  turn(name: string, text: string | null): void {
    const s = this.of(name);
    const chat = this.look().chat(name);
    const given = chat ? this.look().given(chat.id) : [];
    const goesOn = !!text && GO_ON.test(text);
    const work = given.filter((id) => starts(this.look().message(id)));
    if ((goesOn && !s.cut) || (!!text && TAKE_UP.test(text) && !s.refused)) this.breaks(`1: ${name} goes on with a turn that was ended on purpose`);
    const other = chat ? this.look().queued(chat.id).some((m) => starts(m) && !s.ended.has(m.id)) : false; // what came before a /command goes in before it
    if (text && !goesOn && work.length && !other && work.every((id) => s.ended.has(id))) this.breaks(`1: ${name} gets only what was ended on purpose: ${text.slice(-200)}`);
    if (goesOn || !chat || !this.look().holdsCut(chat.id)) s.cut = false; // a word to the chat lets a cut turn go, but not while the app is at it
    s.refused = false;
    for (const id of given) s.ended.delete(id);
    s.turn = { given, goesOn, cut: s.cut };
    s.owed.clear(); // it takes all that waits, and a word to it lets a cut turn go
    s.started = Date.now();
    s.goesOn = null;
  }

  // begun: its model did some work in this turn.
  limit(name: string, begun: boolean): void {
    const s = this.of(name);
    if (!s.turn) return;
    if (begun || s.turn.goesOn) Object.assign(s, { cut: true, cutTold: false });
    else s.refused = true;
  }

  // A tell to this chat was taken, and waits there.
  waits(name: string, id: Id): void {
    this.tells.add(id);
    if (this.look().message(id)?.status === 'queued') this.of(name).owed.add(id);
  }

  // Its turn ended without one.
  worked(name: string): void {
    Object.assign(this.of(name), { limit: false, endedCut: false });
  }

  // Something that was stopped or interrupted is still in this chat.
  holdsEnded(name: string): boolean {
    const s = this.of(name);
    return s.endedCut || [...s.ended].some((id) => this.look().message(id)?.status === 'queued');
  }

  // The app ends: a chat in a turn, or that looks for an account for one, has a note about that, and an unread mark.
  quits(): void {
    for (const s of this.all.values()) {
      if (s.state !== 'account_limit') Object.assign(s, { cut: false, owed: new Set() });
      Object.assign(s, { refused: false, named: false, started: -Infinity, turn: null, goesOn: null });
    }
  }

  starts(): void {
    for (const [name, s] of this.all) s.state = this.look().chat(name)?.state ?? 'gone';
  }

  // The user moved it by hand, gave it another model, or wrote into its turn: what waited starts nothing, and they know.
  taken(name: string): void {
    this.of(name).owed.clear();
  }

  // The user started it again on purpose: what other chats sent it is its first turn.
  startedAgain(name: string): void {
    const s = this.of(name);
    const chat = this.look().chat(name);
    if (chat && this.look().queued(chat.id).some((m) => starts(m) && m.from !== 'user')) s.ended.clear();
  }

  interrupted(name: string): void {
    const s = this.of(name);
    if (!s.turn) return;
    for (const id of s.turn.given) {
      s.ended.add(id);
      s.owed.delete(id);
    }
    if (s.turn.goesOn) s.endedCut = true;
    s.cut = s.turn.cut;
    s.refused = false;
    s.turn = null; // a limit that it still hits is no news
  }

  event(e: EngineEvent): void {
    if (e.type === 'chat' && e.chat.state === 'stopped') {
      const s = this.of(e.chat.name);
      for (const m of this.look().queued(e.chat.id)) s.ended.add(m.id);
      if (s.cut || s.turn?.goesOn) s.endedCut = true;
      s.cut = s.refused = false;
      s.turn = s.goesOn = null;
      s.owed.clear();
    } else if (e.type === 'chat') {
      const s = this.of(e.chat.name);
      if (e.chat.state === 'account_limit') {
        for (const m of this.look().queued(e.chat.id)) if (isWork(m) && !s.ended.has(m.id)) s.owed.add(m.id);
        if (s.cut && !s.cutTold) s.owed.add('cut');
      } else if (s.state === 'account_limit') s.named = false;
      s.state = e.chat.state;
      if (cardSays(e.chat)) s.goesOn = null;
    }
    if (e.type === 'notify') {
      const not = /^(\w+) (could not start|hit the .*limit)$/.exec(e.title); // the user reads why it does not after all
      if (not) Object.assign(this.of(not[1]!), { goesOn: null, named: true, limit: true });
      const moved = this.all.get(/^(\w+) moved to /.exec(e.title)?.[1] ?? '')?.goesOn;
      if (moved) moved.at = Date.now(); // that account was full too by then
      if (/^(\w+) crashed$/.test(e.title)) this.of(e.title.split(' ')[0]!).named = true;
      for (const [, name] of (/(Work waits in|Not done yet:)[^]*/.exec(e.body)?.[0] ?? '').matchAll(WAITS)) {
        const s = this.of(name!);
        Object.assign(s, { named: true, cutTold: true });
        s.owed.delete('cut');
      }
      const [on] = e.body.split('Work waits in');
      if (/ by (itself|themselves) on /.test(on!)) for (const [, name] of on!.matchAll(WAITS)) {
        const s = this.of(name!);
        if (Date.now() - s.started > SOON) s.goesOn = { at: Date.now(), said: `${e.title} | ${e.body}` };
      }
    }
    this.late();
  }

  end(): void {
    for (const m of [...this.tells].map((id) => this.look().message(id)!)) {
      if (m.status === 'failed' && this.look().inApp(m.from) && !this.look().heard(m.id)) this.breaks(`4: nobody told the sender that this was dropped: ${m.text} (${m.statusReason})`);
    }
    for (const [name, s] of this.all) {
      const chat = this.look().chat(name);
      if (!chat || !['idle', 'finished_unread', 'account_limit'].includes(chat.state) || cardSays(chat) || this.look().looks(chat.id)) continue;
      if (chat.state === 'account_limit' || chat.limitResetsAt ? s.limit : s.named) continue; // also there while its CLI was started again
      const left = [...s.owed].filter((id) => (id === 'cut' ? s.cut : this.look().message(id)?.status === 'queued' && !this.look().heard(id)));
      if (left.length) this.breaks(`3: nobody heard of what waits in ${name} (${chat.state}): ${left.map((id) => (id === 'cut' ? id : this.look().message(id)!.text.slice(0, 60))).join(', ')}`);
    }
  }

  private late(): void {
    for (const [name, s] of this.all) {
      if (!s.goesOn || Date.now() - s.goesOn.at < SOON) continue;
      const chat = this.look().chat(name);
      if (chat && this.look().looks(chat.id)) continue;
      if (!cardSays(chat)) this.breaks(`2: ${name} did not start since ${((s.goesOn.at - this.began) / 1000).toFixed(3)}: ${s.goesOn.said}`);
      s.goesOn = null;
    }
  }
}

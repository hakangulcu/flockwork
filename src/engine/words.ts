// Keeps the few words of each chat that a page shows without its transcript (Chat.words): the last sentence it wrote that
// tells something, what it asks, what the user asked it for; and how far its own plan is (Chat.plan). Worked out once per line,
// as the line comes, whoever wrote it: the app's own chats, and those that are found in terminals and in the Claude app. What the
// rules are stands in shared/says.ts, and for the plan in plan.ts.
import { appError } from '../shared/clean.js';
import type { Chat, ChatPlan, ChatWords, Id, IsoTime, Message, TranscriptEvent } from '../shared/protocol.js';
import { hasTags, ownWords } from '../shared/own-words.js';
import { cutByQuit } from '../shared/cuts.js';
import { heard, rested, skipped, withoutGone } from '../shared/says.js';
import { orderOf } from '../shared/sentence.js';
import type { Work } from './given.js';
import { onlyBegins, plainName, wordsOf } from './letters.js';
import { PLAN_TOOLS, planAfter } from './plan.js';
import type { Store } from './store.js';

const AT_ONCE = 50; // lines of a chat in one go; of more, as when a long session comes in, only the end is read
const LOOKED = 'lookedFrom';
const ENDS = 'endsKept'; // since when the question at the end of a message is kept
const STAYS = 'endsStay'; // since when that question stays until he answers it: before, it went after some days (withoutGone)
const CUTS = 'cutsKept'; // since when the words say that the quit of the app cut the last turn
const TAGS = 'tagsRead'; // since when no kept words have the tags of the CLI, only words that name one
const PLAN_LINES = 100; // that are read for a plan before it looks how long that took
const SLICE_MS = 12; // of this work before the engine may do something else
const PLANS = 'plansKept'; // since when the plan of a chat is kept

export interface WordsDeps {
  store: Store;
  getChat(id: Id): Chat | undefined;
  forUser(chat: Chat): boolean | undefined; // whether what it says now is for the user; undefined: it is in no turn that the app runs
  given(chat: Chat, by: IsoTime): Work[]; // when the chats worked to which it had given work by then
  save(chat: Chat): void; // and tells the window
  iso(): string;
  closing(): boolean;
  log(line: string): void;
}

const runsOutside = (c: Chat): boolean => !!c.found || c.openElsewhere;
// Of this line or the one before it: an order in the app can follow a turn whose end nobody saw.
const ranOutside = (c: Chat, seq: number): boolean => runsOutside(c) || !!c.outside?.some(([from, to]) => seq >= from && seq - 1 <= (to ?? Infinity));

export class Words {
  private readonly behind = new Set<Id>(); // their lines are read from the store at the next chance
  private readonly older = new Set<Id>(); // whose last message was read by a version that did not keep the question at its end
  private readonly tagged = new Map<Id, ChatWords | null>(); // whose words were kept with the tags of the CLI, and these words; null: by a version that kept no question
  private readonly unplanned = new Set<Id>(); // whose lines were read by a version that kept no plan
  private readonly plans = new Map<Id, { seq: number; plan: ChatPlan | undefined }>(); // of those behind: up to which line it is read
  private readonly changed = new Set<Id>();
  private readonly came = new Map<Id, number>(); // lines since the last flush
  private line: IsoTime = ''; // the setting STAYS
  private timer: NodeJS.Immediate | null = null;

  constructor(private readonly deps: WordsDeps) {}

  // After a start: what was written since the words were last kept, and the chats of a version that kept none. Nothing that
  // was said before the first start with this is new for the user: else the first day would be a wall of news.
  start(chats: readonly Chat[]): void {
    const { store } = this.deps;
    let from = store.setting(LOOKED);
    if (!from) store.putSetting(LOOKED, (from = this.deps.iso()));
    const older = !store.setting(ENDS);
    if (older) store.putSetting(ENDS, this.deps.iso());
    const stays = store.setting(STAYS);
    this.line = stays || this.deps.iso();
    if (!stays) store.putSetting(STAYS, this.line);
    const cuts = !store.setting(CUTS);
    if (cuts) store.putSetting(CUTS, this.deps.iso());
    const tags = !store.setting(TAGS);
    for (const c of chats) {
      if (c.createdAt < from) c.lookedAt ??= from; // goes to the disk with whatever is kept of the chat next
      if (tags && c.words && hasTags(`${c.words.asked?.text} ${c.words.said?.text}`)) {
        this.tagged.set(c.id, older ? null : c.words);
        delete c.words;
      }
      const kept = !stays && c.words && withoutGone(c.words, this.line);
      if (kept && kept !== c.words) {
        c.words = kept;
        this.changed.add(c.id);
        this.soon();
      }
      if (cuts && c.words && !c.words.cutAt && ['idle', 'finished_unread'].includes(c.state)) {
        const last = store.lastTranscriptEvents(c.id, 20);
        if (cutByQuit(last)) {
          c.words = { ...c.words, cutAt: last.at(-1)!.at };
          this.changed.add(c.id);
          this.soon();
        }
      }
      if ((c.words?.seq ?? 0) < store.lastSeq(c.id)) this.catchUp(c);
      else if (older && c.words && !c.removedAt && !c.leftAt) {
        this.older.add(c.id);
        this.catchUp(c);
      }
    }
    if (tags) this.tagsRead();
    if (store.setting(PLANS)) return;
    for (const c of chats) {
      if (c.removedAt || c.leftAt || !store.lastSeq(c.id)) continue;
      this.unplanned.add(c.id);
      this.catchUp(c);
    }
    this.plansRead();
  }

  // As tagsRead.
  private plansRead(): void {
    if (!this.unplanned.size) this.deps.store.putSetting(PLANS, this.deps.iso());
  }

  // Kept once none of them waits to be read any more: a start that was cut short is made up for by the next one.
  private tagsRead(): void {
    if (![...this.tagged.keys()].some((id) => this.behind.has(id))) this.deps.store.putSetting(TAGS, this.deps.iso());
  }

  // The words are read from the store soon.
  catchUp(chat: Chat): void {
    this.behind.add(chat.id);
    this.soon();
  }

  follow({ chatId, seq, at, item }: TranscriptEvent): void {
    const chat = this.deps.getChat(chatId);
    if (!chat) return;
    const n = (this.came.get(chatId) ?? 0) + 1;
    this.came.set(chatId, n);
    if (this.behind.has(chatId) || n > AT_ONCE || (chat.words?.seq ?? 0) !== seq - 1) return this.catchUp(chat);
    const next = this.heard(chat, chat.words, { item, at, seq }, item.type === 'assistant_text' ? this.deps.forUser(chat) : undefined);
    if (next !== chat.words) this.changed.add(chatId);
    chat.words = next;
    const plan = planAfter(chat.plan, item, at, ranOutside(chat, seq));
    if (this.planned(chat, plan === chat.plan ? plan : this.settled(chat, plan))) this.changed.add(chatId);
    if (item.type === 'user_text') this.nameOf(chat);
    this.soon();
  }

  private heard(chat: Chat, was: ChatWords | undefined, { item, at, seq }: Pick<TranscriptEvent, 'item' | 'at' | 'seq'>, forUser?: boolean): ChatWords {
    const w = heard(was, item, at, seq, chat.found === 'command', forUser, runsOutside(chat));
    return at < this.line ? withoutGone(w, this.line) : w;
  }

  // A message between two chats: outside, the app reads it only after the line that brought it.
  wrote({ from, to }: Message): void {
    for (const chat of [from, to].map((id) => this.deps.getChat(id))) {
      if (!chat?.plan?.pauses || this.behind.has(chat.id) || !this.planned(chat, this.settled(chat, chat.plan))) continue;
      this.changed.add(chat.id);
      this.soon();
    }
  }

  // Without the pauses in which an agent of it, or a chat that it gave work to, worked: later nobody may know that any more, as
  // when that one is called again.
  private settled(chat: Chat, plan: ChatPlan | undefined, newest = 3): ChatPlan | undefined {
    if (!plan?.pauses?.length) return plan;
    const kept = plan.pauses.slice(0, -newest);
    const pauses = [...kept, ...plan.pauses.slice(kept.length).filter((p) => rested(p, [...(chat.agents ?? []), ...this.deps.given(chat, p[1])]))];
    return pauses.length === plan.pauses.length ? plan : { ...plan, pauses };
  }

  // A long chat takes a while: true once all its lines are read.
  private planRead(chat: Chat): boolean {
    const from = this.unplanned.has(chat.id) ? 0 : (chat.words?.seq ?? 0);
    let { seq, plan } = this.plans.get(chat.id) ?? { seq: from, plan: from ? chat.plan : undefined };
    const last = this.deps.store.lastSeq(chat.id);
    for (const since = performance.now(); seq < last && performance.now() - since < SLICE_MS; seq += PLAN_LINES)
      plan = this.deps.store.planLines(chat.id, seq, seq + PLAN_LINES, PLAN_TOOLS, plan?.callId).reduce((p, e) => planAfter(p, e.item, e.at, ranOutside(chat, e.seq)), plan);
    if (seq < last) this.plans.set(chat.id, { seq, plan });
    else {
      this.plans.delete(chat.id);
      this.planned(chat, this.settled(chat, plan, 10));
    }
    return seq >= last;
  }

  private planned(chat: Chat, plan: ChatPlan | undefined): boolean {
    if (plan === chat.plan) return false;
    if (plan) chat.plan = plan;
    else delete chat.plan;
    return true;
  }

  private soon(): void {
    this.timer ??= setImmediate(() => {
      this.timer = null;
      this.flush();
    }).unref();
  }

  // One chat that is behind at a time: the engine does other things in between.
  private flush(): void {
    if (this.deps.closing()) return;
    this.came.clear();
    const [next] = this.behind;
    const id = next !== undefined && this.readsPlan(next) ? next : undefined; // undefined: none, or its plan is not read to the end
    const tagged = id !== undefined && this.tagged.has(id);
    if (id !== undefined) {
      this.behind.delete(id);
      const chat = this.deps.getChat(id);
      if (chat && this.read(chat)) this.changed.add(id);
    }
    try {
      for (const id of this.changed) {
        const chat = this.deps.getChat(id);
        if (chat) this.deps.save(chat);
        this.changed.delete(id);
      }
      if (tagged) this.tagsRead();
      if (id !== undefined && this.unplanned.delete(id)) this.plansRead();
    } catch (err) {
      this.deps.log(`keeping what a chat said last failed: ${appError(err)}`); // a full disk: with the next line it is tried again
    }
    if (this.behind.size) this.soon();
  }

  private readsPlan(id: Id): boolean {
    const chat = this.deps.getChat(id);
    try {
      if (chat) return this.planRead(chat);
    } catch (err) {
      this.deps.log(`reading the plan of a chat failed: ${err instanceof Error ? err.name : 'unknown'}`);
      delete chat!.plan;
    }
    this.plans.delete(id);
    return true;
  }

  private read(chat: Chat): boolean {
    try {
      for (const { item, at, seq } of this.deps.store.saidSince(chat.id, chat.words?.seq ?? 0)) {
        if (seq !== (chat.words?.seq ?? 0) + 1) skipped((chat.words ??= { seq }));
        chat.words = this.heard(chat, chat.words, { item, at, seq });
      }
      const last = this.deps.store.lastSeq(chat.id);
      if (this.older.delete(chat.id)) {
        const { ends } = this.deps.store.saidSince(chat.id, 0).reduce<ChatWords | undefined>((w, e) => this.heard(chat, w, e), undefined) ?? {};
        if (ends) chat.words = { ...chat.words!, ends };
      }
      // Read once more, it has no question that the user has seen, and keeps the one that he has not.
      const was = this.tagged.get(chat.id);
      this.tagged.delete(chat.id);
      if (was && chat.words && was.answeredAt === chat.words.answeredAt) chat.words = { ...chat.words, ends: was.ends };
      if (!last) return false;
      chat.words = { ...chat.words, seq: last };
      this.nameOf(chat);
      return true;
    } catch (err) {
      this.deps.log(`reading what a chat said failed: ${err instanceof Error ? err.name : 'unknown'}`);
      return false;
    }
  }

  private nameOf(chat: Chat): void {
    const w = chat.words!;
    if (w.name?.of === chat.name) return;
    const name = wholeName(chat.name, () => this.deps.store.firstOrder(chat.id));
    if (name) w.name = { of: chat.name, text: name };
    else delete w.name;
  }
}

const CUT_AT = 40; // the window cuts a name there, without a sign (newChat.ts)

// The first sentence of an order whose beginning, cut off, is this name; null when the name is one by itself.
export function wholeName(name: string, first: () => string | null): string | null {
  const [, bare, number] = /^(.*?)( \(\d+\))?$/s.exec(name)!;
  const signed = /(?:…|\.\.)$/.test(bare!);
  if (!signed && (bare!.length < CUT_AT / 2 || bare!.length > CUT_AT)) return null;
  const raw = first();
  if (!raw) return null;
  const order = ownWords(raw);
  const flat = [order, raw, wordsOf(order), order.replace(/^\s*\/plan\s+/, '')].map((t) => plainName(t.replace(/\s+/g, ' '))).find((t) => onlyBegins(bare!, t));
  if (!flat) return null;
  const cut = bare!.replace(/[\s.…]+$/, '');
  const next = /^\S*(?:\s+\S+)?/.exec(flat.slice(cut.length))![0];
  if (!signed && (!next || cut.length + next.length <= CUT_AT)) return null; // it would have had room: the user's own words
  const whole = orderOf(order);
  return whole?.kind === 'tells' ? whole.text + (number ?? '') : null;
}

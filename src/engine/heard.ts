// Who heard this? Reads the store for the answer (shared/heard.ts), in short stretches: first the messages between chats, then the
// lines of the chats that these say it can have come to, then all others. The first answer comes after a moment with what is known
// by then; asked for all of it, the same reading goes on. Nothing is sent, waked, marked or kept on disk by it.
import type { Chat, HeardOf, HeardTell, HeardWork, Id, Message, OutsideText, Task, TranscriptEvent, WhoHeard } from '../shared/protocol.js';
import { canHear, hasWords, Hearing, sameWords, type Around } from '../shared/heard.js';
import { ownWords } from '../shared/own-words.js';
import type { ChatReader, Saying } from '../shared/sayings.js';
import { slashName } from './adapters/common.js';
import { known, ofCommand, OutsideReading, passedOn, sinceTheUser } from './provenance.js';
import { pauses, SayingsIn } from './sayings.js';
import type { Store } from './store.js';
import { timesIn } from './trail.js';

const MORE_LINES = 5_000; // that are looked through in front of his order for the calls whose results came behind it
// What can stand between the end of a turn and the order that begins the next one.
const IN_FRONT = new Set<TranscriptEvent['item']['type']>(['user_text', 'note', 'shell', 'shell_end', 'subagent', 'permission_closed', 'question_answered', 'error']);
const FIRST_MS = 250; // of reading before the first answer; what it counts from that comes on top

export interface HeardDeps {
  store: Store;
  ownServer: string; // the name of the app's own MCP server
  chat(id: Id): Chat | undefined; // also one that was removed
  onMap(id: Id): boolean; // false: it was removed, or has left
  chats(): Iterable<Chat>; // with those
  task(id: Id): Task | undefined;
  worktreesOf(task: Task): string[];
  isOver(task: Task): HeardWork['is'] | null; // null: somebody is at it
  tell(chatId: Id): HeardTell;
  firstMs?: number; // for tests
}

interface Read {
  reader: ChatReader;
  to: number; // the last line that was read
}
interface Run {
  of: HeardOf;
  hearing: Hearing;
  since: string;
  read: Map<Id, Read>;
}

export class WhoHeardIt {
  private readonly source: SayingsIn;
  private readonly last = new WeakMap<object, Run>(); // the question of each window
  private readonly asked = new WeakMap<object, object>(); // changes with each time that it asks

  constructor(private readonly deps: HeardDeps) {
    this.source = new SayingsIn(deps.store);
  }

  // by: the window that asks.
  async ask(of: HeardOf, whole: boolean, by: object = this): Promise<WhoHeard> {
    const was = this.last.get(by);
    const same = was && was.of.chatId === of.chatId && was.of.seq === of.seq && was.of.text === of.text && was.of.part === of.part;
    const now = {};
    this.asked.set(by, now);
    const goesOn = () => this.asked.get(by) === now;
    const run = same ? was : await this.begin(of);
    if (goesOn()) this.last.set(by, run);
    const until = whole ? Infinity : performance.now() + (this.deps.firstMs ?? FIRST_MS);
    const left = await this.readOn(run, () => performance.now() < until && goesOn());
    const answer = run.hearing.answer(this.around(), left);
    const pause = pauses();
    for (;;) {
      const { done, value } = answer.next();
      if (done) return value;
      await pause();
    }
  }

  // The line that was asked with, and who said it.
  private lineOf({ chatId, seq, text }: HeardOf) {
    const e = this.deps.chat(chatId) && this.source.line(chatId, seq);
    if (!e) throw new Error('That line is not in the app any more.');
    const reader = this.source.reader(chatId);
    const said = reader.read(e);
    const message = said?.messageId ? this.deps.store.getMessage(said.messageId) : undefined;
    const by = saidBy(said, chatId, reader);
    // What others wrote on GitHub came in his message, behind his own words: it is not his.
    const own = by.from === 'user' && message?.readOutside ? said!.text.split(/^\[From GitHub: /m)[0]! : null;
    return { e, said, by: own !== null && !hasWords(own, text) && hasWords(said!.text, text) ? { from: 'app' as const } : by, message };
  }

  private async begin(of: HeardOf): Promise<Run> {
    if (!canHear(of.part ?? of.text)) throw new Error('Mark a little more: with so few letters it would be found everywhere.');
    const line = this.lineOf(of);
    const { e, said, by, message } = line;
    const outside = await this.outsideOf(line);
    const since = (said?.kind === 'message' && message?.at) || e.at; // it was sent before it came
    return { of, since, hearing: new Hearing({ text: of.text, part: of.part, at: since, chatId: of.chatId, seq: of.seq, said, ...by, ...(outside ? { outside } : {}) }), read: new Map() };
  }

  // For a correction: did the user say it, and did it come with text from outside this Mac?
  async whose(of: HeardOf): Promise<{ byUser: boolean; outside?: OutsideText }> {
    const line = this.lineOf(of);
    const byUser = line.by.from === 'user';
    const outside = await this.outsideOf(line);
    return { byUser, ...(outside ? { outside: byUser ? outside : passedOn(outside) } : {}) };
  }

  private async outsideOf({ e, said, by, message }: ReturnType<WhoHeardIt['lineOf']>): Promise<OutsideText | null | undefined> {
    if (message) return message.readOutside ?? (message.from === 'user' ? null : message.heardOutside);
    if (said && typeof said.from === 'string') return null;
    // From before messages were named in the lines: what its sender has now is all that is known.
    return by.from === e.chatId ? this.outsideAt(e) : sinceTheUser(this.deps.chat(by.from));
  }

  // What this chat had from outside when it wrote this line, out of the record, as later orders take the mark from the chat itself: what
  // it read since the user's last order before the line. In doubt whether an order began a turn it does not count as one, so that the
  // mark stays. agent: whose words the line has, by the call that started it. What that one read counts too, also before the order.
  async outsideAt(line: Pick<TranscriptEvent, 'chatId' | 'seq' | 'at'>, agent?: string): Promise<OutsideText | null> {
    const { chatId } = line;
    const pause = pauses();
    const lines: TranscriptEvent[] = []; // the last one first
    const calls = new Set(agent ? [agent] : []); // whose result is among them, and not yet the call itself
    let begins: number | null = null; // the first line of the turn of his order
    let order = false; // one of his, and until now nothing but what can stand in front of a turn
    let more = MORE_LINES;
    for (let from = line.seq; from > 0; await pause()) {
      const page = this.source.back(chatId, from);
      from = page.from;
      for (const e of page.events) {
        const { item } = e;
        if (begins === null) {
          if (order && item.type === 'turn_end' && !item.cut) begins = lines.at(-1)!.seq;
          else if (this.isOrder(e)) order = true;
          else if (order && !IN_FRONT.has(item.type)) order = false;
        }
        if (begins !== null && (!calls.size || !more--)) {
          from = 0;
          break;
        }
        lines.push(e);
        if (item.type === 'tool_call') calls.delete(item.callId);
        else if (item.type === 'tool_result' || (item.type === 'subagent' && item.status !== 'started')) calls.add(item.callId);
      }
    }
    const reading = new OutsideReading(this.deps.ownServer);
    const of = (m: Message | undefined) => m && (m.from === 'user' ? m.readOutside : (m.readOutside ?? m.heardOutside) && passedOn((m.readOutside ?? m.heardOutside)!));
    let first = line.at;
    for (const { seq, at, item } of lines.reverse()) {
      const read = reading.follow(chatId, item); // also of the calls before his order, whose results came behind it
      if (seq < (begins ?? 0)) continue;
      if (at < first) first = at;
      const found = read ?? (item.type === 'shell' ? known(ofCommand(item.command)) : item.type === 'user_text' && item.messageId ? of(this.deps.store.getMessage(item.messageId)) : null);
      if (found) return found;
    }
    const its = agent && reading.follow(chatId, { type: 'subagent', callId: agent, status: 'done', description: '' });
    if (its) return its;
    // Answers that came as the result of a call have no line.
    for (const m of this.source.got(chatId, first, line.at)) if (of(m)) return of(m)!;
    return null;
  }

  private isOrder({ item }: TranscriptEvent): boolean {
    if (item.type !== 'user_text' || item.from !== 'user' || slashName(ownWords(item.text))) return false;
    return !item.messageId || !this.deps.store.getMessage(item.messageId)?.byApp;
  }

  // Reads what is not read yet, also what came since the last answer. How many chats are left?
  private async readOn(run: Run, goesOn: () => boolean): Promise<number> {
    const { deps, source } = this;
    const pause = pauses();
    const chats = [...deps.chats()].map((c) => c.id);
    const letters: Message[] = [];
    for (const from of ['user', 'app', ...chats]) {
      letters.push(...source.sent(from, run.since));
      await pause();
    }
    for (const _ of run.hearing.sent(letters)) await pause();
    const left = new Set([run.of.chatId, ...run.hearing.reached(), ...chats.reverse()].filter((id) => deps.chat(id)));
    for (const id of left) {
      const read = run.read.get(id) ?? { reader: source.reader(id), to: 0 };
      run.read.set(id, read);
      if (deps.store.lastSeq(id) <= read.to) {
        left.delete(id);
        continue;
      }
      for (let more = true; more; await pause()) {
        if (!goesOn()) return left.size;
        const page = source.page(id, read.to, run.since);
        for (const e of page.events) {
          if (e.item.type === 'tool_result' && !e.item.ok) run.hearing.failed(id, e.item.callId);
          const s = read.reader.read(e);
          if (s) run.hearing.said(s);
        }
        run.hearing.read(id, page.lines, read.reader.agents);
        more = page.to !== null;
        read.to = page.to ?? Math.max(read.to, deps.store.lastSeq(id));
      }
      left.delete(id);
    }
    return 0;
  }

  private around(): Around {
    const { deps, source } = this;
    const works = new Map<Id, ReturnType<Around['work']>>();
    const times = new Map<Id, ReturnType<typeof timesIn>>();
    return {
      knows: (id) => !!deps.chat(id),
      goneName: (id) => (deps.onMap(id) ? undefined : deps.chat(id)?.name),
      tell: deps.tell,
      folder: (id) => deps.chat(id)?.cwd ?? '',
      taskAt: (id, at) => {
        const chat = deps.chat(id);
        if (chat && !times.has(id)) times.set(id, timesIn(chat, deps.task));
        return (times.get(id)?.findLast((t) => at >= t.from && (!t.to || at <= t.to))?.id) ?? null;
      },
      work: (id) => {
        if (!works.has(id)) {
          const task = deps.task(id);
          const is = task && deps.isOver(task);
          works.set(id, task && is ? { is, folders: deps.worktreesOf(task) } : null);
        }
        return works.get(id)!;
      },
      line: (chatId, from, to, has) => {
        const reader = source.reader(chatId);
        for (const e of source.between(chatId, from, to)) {
          const text = e.item.type === 'tool_result' ? e.item.text : reader.read(e)?.text;
          if (text && has(text)) return { seq: e.seq, text, ...(e.item.type === 'tool_call' ? { tool: e.item.name } : {}) };
        }
        const seq = source.lastUpTo(chatId, to);
        return seq ? { seq, text: '' } : null;
      },
    };
  }
}

// Who said it: an agent has its name.
function saidBy(said: Saying | null, chatId: Id, reader: ChatReader): { from: Id | 'user' | 'app'; agent?: string } {
  if (!said || typeof said.from === 'string') return { from: said?.from === 'user' || said?.from === 'app' ? said.from : chatId };
  const { agent } = said.from;
  return { from: said.from.chatId, ...(agent ? { agent: reader.agent(agent, said.seq).name } : {}) };
}

/* ---------- the correction ---------- */

// Did this chat get exactly this as the last correction of these words? A second press sends nothing.
export const toldBefore = (store: Store, chatId: Id, old: string, text: string): Message | null => {
  const last = store.lastMessagesTo(chatId, 'user', 200).findLast((m) => m.corrects !== undefined && sameWords(m.corrects, old) && !['failed', 'dropped'].includes(m.status));
  return last?.text === text ? last : null;
};

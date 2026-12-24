// Who heard this? Reads the store for the answer (shared/heard.ts), in short stretches: first the messages between chats, then the
// lines of the chats that these say it can have come to, then all others. The first answer comes after a moment with what is known
// by then; asked for all of it, the same reading goes on. Nothing is sent, waked, marked or kept on disk by it.
import type { Chat, HeardOf, HeardTell, HeardWork, Id, Message, OutsideText, Task, WhoHeard } from '../shared/protocol.js';
import { canHear, Hearing, sameWords, type Around } from '../shared/heard.js';
import type { ChatReader, Saying } from '../shared/sayings.js';
import { passedOn, sinceTheUser } from './provenance.js';
import { pauses, SayingsIn } from './sayings.js';
import type { Store } from './store.js';
import { timesIn } from './trail.js';

const FIRST_MS = 250; // of reading before the first answer; what it counts from that comes on top

export interface HeardDeps {
  store: Store;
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

  constructor(private readonly deps: HeardDeps) {
    this.source = new SayingsIn(deps.store);
  }

  // by: the window that asks.
  async ask(of: HeardOf, whole: boolean, by: object = this): Promise<WhoHeard> {
    const was = this.last.get(by);
    const same = was && was.of.chatId === of.chatId && was.of.seq === of.seq && was.of.text === of.text && was.of.part === of.part;
    const run = same ? { ...was } : this.begin(of);
    this.last.set(by, run);
    const goesOn = () => this.last.get(by) === run;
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
  private lineOf({ chatId, seq }: HeardOf) {
    const e = this.deps.chat(chatId) && this.source.line(chatId, seq);
    if (!e) throw new Error('That line is not in the app any more.');
    const reader = this.source.reader(chatId);
    const said = reader.read(e);
    return { e, said, by: saidBy(said, chatId, reader), message: said?.messageId ? this.deps.store.getMessage(said.messageId) : undefined };
  }

  private begin(of: HeardOf): Run {
    if (!canHear(of.part ?? of.text)) throw new Error('Mark a little more: with so few letters it would be found everywhere.');
    const line = this.lineOf(of);
    const { e, said, by, message } = line;
    const outside = this.outsideOf(line);
    const since = (said?.kind === 'message' && message?.at) || e.at; // it was sent before it came
    return { of, since, hearing: new Hearing({ text: of.text, part: of.part, at: since, chatId: of.chatId, seq: of.seq, said, ...by, ...(outside ? { outside } : {}) }), read: new Map() };
  }

  // For a correction: did the user say it, and did it come with text from outside this Mac?
  whose(of: HeardOf): { byUser: boolean; outside?: OutsideText } {
    const line = this.lineOf(of);
    const byUser = line.by.from === 'user';
    const outside = this.outsideOf(line);
    return { byUser, ...(outside ? { outside: byUser ? outside : passedOn(outside) } : {}) };
  }

  private outsideOf({ by, message }: ReturnType<WhoHeardIt['lineOf']>): OutsideText | null | undefined {
    return by.from === 'user' ? message?.readOutside : (message?.readOutside ?? message?.heardOutside ?? sinceTheUser(by.from === 'app' ? undefined : this.deps.chat(by.from)));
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
  const last = store.lastMessagesTo(chatId, 'user', 200).findLast((m) => m.corrects !== undefined && !['failed', 'dropped'].includes(m.status));
  return last && last.text === text && sameWords(last.corrects!, old) ? last : null;
};

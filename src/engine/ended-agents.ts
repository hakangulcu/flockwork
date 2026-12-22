// The agents of each chat that ended in the last day, as the app keeps them over a restart: one line each in the settings,
// written once when it ends. Of those that a chat's list has no room for only the time stays, so that it can say how many.
import type { Chat, ChatAgent, Id, IsoTime } from '../shared/protocol.js';
import { AgentTree, DAY_MS } from './agents.js';
import type { Store } from './store.js';

const LOOK_MS = 10 * 60_000; // between two looks at what is older than a day

type Kept = ChatAgent | IsoTime;
const endOf = (x: Kept): IsoTime => (typeof x === 'string' ? x : x.endedAt!);

export class EndedAgents {
  private readonly byChat = new Map<Id, Map<Id, Kept>>();
  private looked = 0;

  constructor(
    private readonly store: Pick<Store, 'endedAgents' | 'putEndedAgent' | 'dropEndedAgent'>,
    private readonly now: () => number,
  ) {
    for (const { chatId, id, kept } of store.endedAgents()) this.of(chatId).set(id, kept);
  }

  // What the windows are told of a chat's agents, for the app's copy of them: `agents` are those that changed, or all.
  keep(chatId: Id, agents: readonly ChatAgent[], left: ReadonlyMap<Id, IsoTime>): void {
    const kept = this.of(chatId);
    const put = (id: Id, x: Kept) => {
      kept.set(id, x);
      this.store.putEndedAgent(chatId, id, x);
    };
    for (const a of agents) if (a.endedAt && kept.get(a.id) !== a) put(a.id, a);
    for (const [id, at] of left) if (typeof kept.get(id) !== 'string') put(id, at);
  }

  // Into the tree of a chat that begins, or that was followed elsewhere in between. No agent of an older day stays in it.
  into(tree: AgentTree, chatId: Id, since?: IsoTime): void {
    const day = this.day();
    const agents: ChatAgent[] = [];
    const left = new Map<Id, IsoTime>();
    for (const [id, x] of this.byChat.get(chatId) ?? []) {
      if (endOf(x) < day) continue;
      if (typeof x === 'string') left.set(id, x);
      else agents.push(x);
    }
    tree.restore(agents, left, since);
    tree.tidy(new Date(this.now()).toISOString());
  }

  // For a chat that nothing follows yet.
  show(chat: Chat): void {
    const tree = new AgentTree(() => new Date(this.now()).toISOString());
    this.into(tree, chat.id);
    tree.on(chat);
  }

  // Lets go of what is older than a day, and says of which chats.
  dayOver(): Id[] {
    if (this.now() - this.looked < LOOK_MS) return [];
    this.looked = this.now();
    const day = this.day();
    const chats: Id[] = [];
    for (const [chatId, kept] of this.byChat) {
      const old = [...kept].filter(([, x]) => endOf(x) < day);
      for (const [id] of old) {
        this.store.dropEndedAgent(chatId, id);
        kept.delete(id);
      }
      if (old.length) chats.push(chatId);
      if (!kept.size) this.byChat.delete(chatId);
    }
    return chats;
  }

  private day(): IsoTime {
    return new Date(this.now() - DAY_MS).toISOString();
  }

  private of(chatId: Id): Map<Id, Kept> {
    if (!this.byChat.has(chatId)) this.byChat.set(chatId, new Map());
    return this.byChat.get(chatId)!;
  }
}

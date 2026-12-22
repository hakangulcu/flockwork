// The Claude chats that no program has open now, but that a chat of the app wrote with, started or was started by in the last
// days: without them the app would know one end of a connection only. Such a chat comes in as a found one that was closed when
// its file was last written: on the map for 30 minutes after that, as every found chat, and off it from then on.
import type { Account, Chat } from '../shared/protocol.js';
import { realPath } from './adapters/common.js';
import type { Adapter, DescribedSession, OpenSession } from './adapters/types.js';

const AGAIN_MS = 60_000; // one that cannot be shown is looked for again after this
const TRIES = 5; // by itself. Its CLI may have been killed a moment ago, and still count as open

export interface ClosedDeps {
  now(): number;
  on(): boolean; // the switch for open chats in Setup
  accounts(): Account[]; // of Claude
  adapterOf(account: Account): Adapter | undefined;
  holds(sessionId: string): boolean; // a chat of the app, on the map or not, or one that the user took out of it
  inClaudeApp(sessionId: string): Promise<boolean>;
  folderOf(cwd: string): Promise<string | null>; // of its project. null: it has no place in the app
  show(session: OpenSession & { sessionId: string }, listed: DescribedSession, folder: string): Promise<Chat | null>;
}

export class ClosedChats {
  private readonly none = new Map<string, number>(); // session -> when to look for it again
  private readonly tries = new Map<string, number>();

  constructor(private readonly deps: ClosedDeps) {}

  // Those that did not come when they were asked for, and may now: what named them is not read again.
  late(): string[] {
    const due = [...this.none].filter(([id, at]) => at <= this.deps.now() && (this.tries.get(id) ?? 0) < TRIES && !this.deps.holds(id)).map(([id]) => id);
    for (const id of due) this.tries.set(id, (this.tries.get(id) ?? 0) + 1);
    return due;
  }

  // The new chat. Null: it is there already, it cannot be shown, or it is open and shows by itself.
  async bring(sessionId: string): Promise<Chat | null> {
    const { deps } = this;
    if (!deps.on() || deps.holds(sessionId) || (this.none.get(sessionId) ?? 0) > deps.now()) return null;
    this.none.set(sessionId, deps.now() + AGAIN_MS);
    const owners = new Map<string, Account>(); // accounts may share the folder
    for (const a of deps.accounts()) {
      const file = deps.adapterOf(a)?.sessionFile?.(a, sessionId, '');
      if (file && !owners.has(realPath(file))) owners.set(realPath(file), a);
    }
    const [account] = owners.values();
    if (!account || owners.size > 1) return null;
    const adapter = deps.adapterOf(account)!;
    if ((await adapter.openElsewhereIds?.(account, [sessionId]))?.has(sessionId)) return null;
    const where = (await deps.inClaudeApp(sessionId)) ? 'claude_app' : 'terminal';
    const runsOn = where === 'claude_app' ? await adapter.ranOn?.(deps.accounts(), account, sessionId, '').catch(() => null) : undefined;
    const s = { pid: 0, sessionId, accountId: account.id, cwd: '', name: null, where, runsOn, headless: false } as const;
    const listed = await adapter.describeSession?.(account, s);
    const folder = listed && (await deps.folderOf(listed.cwd));
    return listed && folder ? deps.show({ ...s, cwd: listed.cwd }, listed, folder) : null;
  }
}

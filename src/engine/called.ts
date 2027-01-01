// Finds the chats outside the app that a chat on the map calls with a command, for example `agy -r <id> -p`, where
// the app did not see the process itself (started.ts), or writes to or hears from with Claude Code's own messaging (peers.ts).
// - A called chat comes into the app by itself, under the chat that called it. While the user has the switch for open chats
//   off, and for messaging, the user can add it with one click instead.
// - A chat counts as called only when its full session id stands in a command that runs agy or claude, or in what that
//   command printed, exactly one account has that session, its file was written since the call, and no wall between
//   accounts (Keep separate) stands between the two chats.
// - Unless the command resumes that session or is a run of one prompt that prints it as its own, the app says "probably", and
//   only when the session began while the command ran. A command can print the ids of chats that were there before, as a list
//   of processes does: that starts nothing. Of several commands that name it the first that fits counts, and those after it
//   are runs of it too: a script goes on with the chat that it started.
// - A run of one prompt mostly prints no id, and can be over before the finder has seen its process: then only its session
//   file is left. It counts as called when it is the only session that began while the command ran and whose first prompt
//   stands in that command. The same goes for one that a chat of the app started, and that was over before the engine
//   looked again after a kill: it began since the command that was cut. Each command is looked for once, for good.
// - A look that fails, as when agy answers with an error, is tried again with the next ones, TRIES times in all.
import fs from 'node:fs';
import { appError } from '../shared/clean.js';
import type { Account, Chat, ExistingChat, Id } from '../shared/protocol.js';
import type { Adapter, ImportedTranscriptEntry } from './adapters/types.js';
import { every } from './clock.js';
import { plain, runsBehind, type Call, type StartedChats } from './started.js';
import type { Store } from './store.js';

// Also a script or an alias that has the name in it (~/agy-gemini/ask.py, claude-work), but not a folder of the CLI:
// ~/.claude, or ~/.claude/projects/-Users-me-shop--claude-worktrees.
export const RUNS_CLI = /(?<![.\w-])(agy|claude)\b(?!-\d)/;
const IDS = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi;
const RUNS_PROMPT = /\b(agy|claude)\b[^|;&\n]*\s(?:-p|--print|--prompt)\b/;
const CHECK_MS = 2_000;
const LOOK_MS = 30 * 60_000; // a call that started longer ago is history
const LOOKED = 'cut-commands-looked'; // setting: up to when the commands that a kill cut were looked for
const HEAD_BYTES = 64 * 1024;
const BEGAN_SLACK_MS = 1_000; // a session file can give its times to the second
const BEHIND_MS = 15_000; // a CLI that a command left running begins this soon after it
const UNNAMED_CHECKS = 3; // so many times the finder looks first for a run that printed no id: it knows more of it
const TRIES = 5; // of a look that fails
const SIGNED_OUT = -32000; // what a CLI answers over ACP when its account is not signed in
const PROMPT_SAYS = 10; // so many letters of a prompt say which command it stood in

export interface CalledDeps {
  now(): number;
  closing(): boolean;
  store: Store;
  chats(): Chat[];
  accounts(): Account[];
  adapterOf(account: Account): Adapter | undefined;
  listExisting(accountId: Id): Promise<ExistingChat[]>; // annotated
  canTalk(a: Chat, b: Chat | Id): boolean; // no wall between it and the other chat, or an account
  saveChat(chat: Chat): void;
  started: StartedChats;
  // Shows it under the chat that called it. False: the switch for open chats is off. Null: it cannot be shown.
  // command: that it ran.
  show(by: Chat, account: Account, sessionId: string, listed: ExistingChat | undefined, doubt: boolean, command?: string): Promise<Chat | null | false>;
  found(): Chat[]; // that came from outside, on the map or not
  log(line: string): void;
}

// When its first line was written; NaN when it does not say so.
async function begun(file: string | null | undefined): Promise<number> {
  const handle = file ? await fs.promises.open(file, 'r').catch(() => null) : null;
  if (!handle) return NaN;
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
    return Date.parse(/"(?:timestamp|created_at)":\s*"([^"]+)"/.exec(buffer.toString('utf8', 0, bytesRead))?.[1] ?? '');
  } finally {
    await handle.close();
  }
}

// The parts of a command, and those that only look at something: a CLI or a session that they are asked for does not run. One
// that runs inside such a part does.
const PART = /(?:"(?:\\[^]|[^"\\])*"|'[^']*'|\\[^]|[^|;&\n"'\\])+/g;
const LOOKS = /^[\s({!]*(?:(?:do|then|else|if|while|until|time|env|nohup|sudo|command|\w+=\S*)\s+)*(?:\S*\/)?(?:ps|pgrep|pkill|kill|lsof|[ef]?grep|rg|find|ls|cat|head|tail|less|wc|stat|file|which|type|echo|printf|sed|awk|jq|sort|cut|diff)(?=\s|$)/;
const INSIDE = /\$\(|[<>]\(|`|\s-exec(?:dir)?\s/;
export function runsIn(command: string, deep = 0): string[] {
  return (command.match(PART) ?? []).flatMap((part) => {
    if (deep > 20 || !LOOKS.test(part)) return [part];
    const inside = INSIDE.exec(part);
    return inside ? runsIn(part.slice(inside.index + inside[0].length), deep + 1) : [];
  });
}
const running = (command: string): string => runsIn(command).join(' ; ');
// A command that names a session. doubt: it does not say that it runs it.
interface Named {
  call: Call & { command?: string };
  doubt: boolean;
}

// A look that may have to be tried again.
interface Tried {
  tries: number; // that failed
  step: string; // what it was at last, for the log
}
const SHOWS = 'showing it';

interface Pending extends Tried {
  chat: Chat;
  sessionId: string;
  calls: Named[];
  offered?: number; // when the chat named the session itself: its file need not be written since
}

type Ran = Call & { command: string };

// A run of one prompt that named no session.
interface Unnamed extends Tried {
  chat: Chat;
  call: Ran;
  checks: number;
  look(u: Unnamed, listed: Map<Id, Promise<ExistingChat[]>>): Promise<void>;
}

const LEFT_BEHIND = /(?:^|[^&>|])&(?![&>\d])/; // `&` behind a command, not `&&`, `2>&1` or `&>`

// Can this call have started a session that began then?
const canHaveStarted = (began: number, call: Named['call']): boolean =>
  began >= call.at - BEGAN_SLACK_MS && (call.to === null || began <= call.to + (LEFT_BEHIND.test(call.command ?? '') ? BEHIND_MS : BEGAN_SLACK_MS));

const ignoredKey = (sessionId: string) => `not-called:${sessionId}`;

export class CalledChats {
  private readonly calls = new Map<string, Ran>(); // chat and call id -> a command that runs a CLI
  private unnamed: Unnamed[] = []; // that are over, or were cut by a kill
  private readonly pending = new Map<string, Pending>(); // chat and session -> what names the session, not looked at yet or not written since
  private readonly passed = new Map<string, Named[]>(); // those that did not start it: an earlier command may be read after them
  private end: (() => void) | null = null;
  private checking = false;

  constructor(
    private readonly deps: CalledDeps,
    private readonly checkMs = CHECK_MS,
  ) {}

  start(): void {
    this.end ??= every(this.checkMs, () => void this.check());
  }

  shutdown(): void {
    this.end?.();
    this.end = null;
  }

  // The commands of a chat, or of its agents, that left something running behind their shell: whose a process is that has
  // nothing above it (started.ts).
  leftBehind(chat: Chat, entries: readonly Pick<ImportedTranscriptEntry, 'at' | 'item' | 'ran'>[]): void {
    for (const { at, item, ran } of entries) {
      if (item.type === 'tool_result') this.deps.started.shellOver(chat.id, item.callId, Date.parse(at));
      if (item.type !== 'tool_call' || this.deps.now() - Date.parse(at) > LOOK_MS) continue;
      const input = item.input as Record<string, unknown> | null;
      const command = ran?.command ?? input?.command ?? input?.CommandLine;
      if (typeof command !== 'string' || !LEFT_BEHIND.test(command)) continue;
      const cwd = ran?.cwd ?? (typeof input?.Cwd === 'string' ? input.Cwd : chat.cwd);
      this.deps.started.ranBehind({ by: chat.id, callId: item.callId, command, cwd, at: Date.parse(at), to: null });
    }
  }

  // New lines of a chat, of the app or outside.
  seen(chat: Chat, entries: readonly ImportedTranscriptEntry[]): void {
    this.leftBehind(chat, entries);
    const now = this.deps.now();
    for (const { at, item, ran } of entries) {
      if (item.type === 'tool_call') {
        const input = item.input as Record<string, unknown> | null;
        const command = ran?.command ?? input?.command ?? input?.CommandLine;
        const runs = typeof command === 'string' ? running(command) : '';
        if (typeof command !== 'string' || !RUNS_CLI.test(runs) || now - Date.parse(at) > LOOK_MS) continue;
        const key = `${chat.id} ${item.callId}`;
        const call: Ran = this.calls.get(key) ?? { command, callId: item.callId, at: Date.parse(at), to: null }; // what ran outside while nobody looked comes twice
        this.calls.set(key, call);
        this.found(chat, runs, call, (id) => !new RegExp(`(?:-r|--resume|--conversation|--session-id)[ =]["']?${id}`, 'i').test(runs));
      } else if (item.type === 'tool_result') {
        const call = this.calls.get(`${chat.id} ${item.callId}`);
        const behind = runsBehind(item.text);
        if (call && behind) call.behind = true;
        else if (call) call.to = Date.parse(at);
        this.deps.started.callOver(chat, item.callId, Date.parse(at), behind);
        if (call && RUNS_PROMPT.test(running(call.command)) && !item.text.match(IDS) && !this.unnamed.some((u) => u.call === call)) this.unnamed.push({ chat, call, checks: 0, tries: 0, step: '', look: (u, listed) => this.showRun(u, listed) });
        if (call) this.found(chat, item.text, call, (id) => !RUNS_PROMPT.test(running(call.command)) || !new RegExp(`"(?:session|conversation)_id"\\s*:\\s*"${id}"`, 'i').test(item.text));
      }
    }
    for (const [key, call] of this.calls) if (now - call.at > LOOK_MS) this.calls.delete(key);
    for (const [key, calls] of this.passed) if (calls.every((c) => now - c.call.at > LOOK_MS)) this.passed.delete(key);
  }

  // After the first look of an engine that follows one that was killed. Most often no such command was cut, and it costs
  // nothing.
  async cut(): Promise<void> {
    try {
      const { started, store } = this.deps;
      await started.cutKnown;
      if (this.deps.closing()) return;
      const cuts = started.cutCommands.filter((c) => RUNS_PROMPT.test(c.command));
      const looked = Number(store.setting(LOOKED) ?? 0);
      const fresh = cuts.filter((c) => c.at > looked);
      if (fresh.length) store.putSetting(LOOKED, String(Math.max(...fresh.map((c) => c.at))));
      for (const { by, callId, command, text, at } of fresh) {
        const chat = this.deps.chats().find((c) => c.id === by);
        if (!chat) continue;
        const look: Unnamed['look'] = (u, listed) => this.showBegun(u, { command, text }, (began) => began >= at, (prompt) => cuts.some((c) => c.by !== by && c.text.includes(prompt)), listed);
        this.unnamed.push({ chat, call: { callId, command, at, to: null, behind: true }, checks: UNNAMED_CHECKS, tries: 0, step: '', look });
      }
    } catch (err) {
      this.deps.log(`looking for what a cut command started failed: ${appError(err)}`);
    }
  }

  // The runs of one prompt that named no session. What the finder shows meanwhile is known, and stays as it is.
  private async showUnnamed(): Promise<void> {
    const due = this.unnamed.filter((u) => ++u.checks > UNNAMED_CHECKS);
    if (!due.length) return;
    this.unnamed = this.unnamed.filter((u) => !due.includes(u));
    const listed = new Map<Id, Promise<ExistingChat[]>>(); // many can be over at once
    for (const u of due) {
      if (this.deps.closing()) return;
      if (!this.deps.chats().includes(u.chat)) continue;
      try {
        await u.look(u, listed);
      } catch (err) {
        if (this.again(u, err)) this.unnamed.push(u);
      }
    }
  }

  private showRun(u: Unnamed, listed: Map<Id, Promise<ExistingChat[]>>): Promise<void> {
    const { call } = u;
    const others = [...this.calls.values()].filter((c) => c !== call);
    return this.showBegun(u, { command: running(call.command), text: plain(call.command) }, (began) => canHaveStarted(began, call), (prompt, began) => others.some((c) => plain(c.command).includes(prompt) && canHaveStarted(began, c)), listed);
  }

  // A look failed: is it tried again?
  private again(t: Tried, err: unknown): boolean {
    const again = ++t.tries < TRIES;
    this.deps.log(`looking for a called chat failed${again ? '' : `, given up after ${TRIES} tries`}, at ${t.step}: ${appError(err)}`);
    return again;
  }

  // Shows the session that this command began: the only one that began at a time that fits, and whose first prompt stands in
  // the command. others: another command can have begun it too. Rather none than a wrong one.
  private async showBegun(
    u: Unnamed,
    { command, text }: { command: string; text: string },
    when: (began: number) => boolean,
    others: (prompt: string, began: number) => boolean,
    listed: Map<Id, Promise<ExistingChat[]>>,
  ): Promise<void> {
    const { chat, call } = u;
    const broke = u.step === SHOWS; // the last try: the chat can be on the map already
    const accounts = this.deps.accounts().filter((a) => a.provider !== 'grok' && a.provider !== 'codex' && (a.provider === 'gemini') === (RUNS_PROMPT.exec(command)![1] === 'agy'));
    const fits: { e: ExistingChat; account: Account; prompt: string; began: number }[] = []; // also one that still runs: it can be the run
    for (const account of accounts) {
      if (!listed.has(account.id)) listed.set(account.id, this.deps.listExisting(account.id));
      u.step = `listing the sessions of ${account.name}`;
      // Nothing began on an account that is not signed in: it does not keep the others from being looked at.
      const sessions = await listed.get(account.id)!.catch((err: { code?: unknown }) => {
        if (err?.code === SIGNED_OUT) return [];
        throw err;
      });
      u.step = 'reading when a session began';
      for (const e of sessions) {
        const prompt = plain(e.title);
        if (Date.parse(e.lastUsedAt) < call.at || prompt.length < PROMPT_SAYS || !text.includes(prompt)) continue;
        const began = await begun(this.deps.adapterOf(account)?.sessionFile?.(account, e.sessionId, e.cwd));
        if (when(began)) fits.push({ e, account, prompt, began });
      }
    }
    if (fits.length !== 1) return;
    const { e, account, prompt, began } = fits[0]!;
    const here = broke && this.shownUnder(chat, e.sessionId);
    if (here) return this.deps.started.called(chat, here, call, true);
    if (others(prompt, began) || e.openElsewhere || !this.deps.canTalk(chat, account.id) || e.inAppChat || e.removedChat || e.removedProject || this.deps.closing() || this.known(chat, e.sessionId)) return;
    u.step = SHOWS;
    const shown = await this.deps.show(chat, account, e.sessionId, e, true, call.command);
    if (shown) this.deps.started.called(chat, shown, call, true);
  }

  // A chat outside the app that this one wrote to or heard from with Claude Code's own messaging: its session is sure.
  offer(chat: Chat, sessionId: string): void {
    if (this.known(chat, sessionId)) return;
    const key = `${chat.id} ${sessionId}`;
    const p = this.pending.get(key) ?? { chat, sessionId, calls: [], tries: 0, step: '' };
    p.offered = this.deps.now();
    this.pending.set(key, p);
  }

  // A chat came into the app: nobody offers it any more, and what it calls itself is seen from now on.
  added(chat: Chat, entries: readonly ImportedTranscriptEntry[]): void {
    const sessionId = chat.sessionId ?? chat.importedFrom?.sessionId;
    for (const c of this.deps.chats()) this.drop(c, sessionId);
    if (chat.openElsewhere) this.seen(chat, entries);
  }

  ignore(chat: Chat, sessionId: string): void {
    this.deps.store.putSetting(ignoredKey(sessionId), '1');
    for (const c of this.deps.chats()) this.drop(c, sessionId);
    this.drop(chat, sessionId);
  }

  // Did the user say no to it?
  ignored(sessionId: string): boolean {
    return this.deps.store.setting(ignoredKey(sessionId)) !== undefined;
  }

  // A wall went up: what it stands between is offered no more.
  prune(): void {
    for (const chat of this.deps.chats()) {
      const kept = chat.called?.filter((x) => this.deps.canTalk(chat, x.accountId));
      if (kept && kept.length !== chat.called!.length) {
        chat.called = kept;
        this.deps.saveChat(chat);
      }
    }
  }

  private drop(chat: Chat, sessionId: string | undefined): void {
    if (!chat.called?.some((x) => x.sessionId === sessionId)) return;
    chat.called = chat.called.filter((x) => x.sessionId !== sessionId);
    this.deps.saveChat(chat);
  }

  private found(chat: Chat, text: string, call: Call, doubted: (id: string) => boolean): void {
    for (const id of new Set(text.match(IDS) ?? [])) {
      const sessionId = id.toLowerCase();
      const doubt = doubted(id);
      const inApp = this.deps.chats().find((c) => c.sessionId === sessionId);
      if (inApp && (!doubt || (inApp.found && inApp.parentId === chat.id))) this.deps.started.called(chat, inApp, call, doubt);
      if (this.known(chat, sessionId)) continue;
      const key = `${chat.id} ${sessionId}`;
      const p = this.pending.get(key) ?? { chat, sessionId, calls: this.passed.get(key) ?? [], tries: 0, step: '' };
      this.passed.delete(key);
      const named = p.calls.find((c) => c.call.callId === call.callId);
      if (named) named.doubt &&= doubt;
      else p.calls.push({ call, doubt });
      this.pending.set(key, p);
    }
  }

  // These commands did not run it. While another one still may, all of them stay.
  private unfit(key: string, p: Pending, which: (c: Named) => boolean): void {
    if (p.offered !== undefined || !p.calls.every(which)) return;
    this.pending.delete(key);
    this.passed.set(key, p.calls);
  }

  // Did this chat start it before? Then a command that names it again goes on with it.
  private isUnder(chat: Chat, sessionId: string): boolean {
    return this.deps.found().some((c) => c.sessionId === sessionId && c.parentId === chat.id);
  }

  private shownUnder(chat: Chat, sessionId: string): Chat | undefined {
    return this.deps.chats().find((c) => c.found && c.sessionId === sessionId && c.parentId === chat.id);
  }

  private known(chat: Chat, sessionId: string): boolean {
    return (
      chat.called?.some((x) => x.sessionId === sessionId) ||
      this.ignored(sessionId) ||
      this.deps.chats().some((c) => c.sessionId === sessionId || c.importedFrom?.sessionId === sessionId)
    );
  }

  private async check(): Promise<void> {
    if (this.checking || this.deps.closing() || !(this.pending.size || this.unnamed.length)) return;
    this.checking = true;
    try {
      for (const [key, p] of [...this.pending]) {
        try {
          await this.lookAt(key, p);
        } catch (err) {
          if (!this.again(p, err)) this.pending.delete(key);
        }
      }
      await this.showUnnamed();
    } finally {
      this.checking = false;
    }
  }

  private async lookAt(key: string, p: Pending): Promise<void> {
    const recent = (at: number) => this.deps.now() - at <= LOOK_MS;
    const { chat, sessionId } = p;
    p.step = 'reading its file';
    p.calls = p.calls.filter((c) => recent(c.call.at));
    const offered = p.offered !== undefined && recent(p.offered);
    if ((!p.calls.length && !offered) || this.known(chat, sessionId) || chat.removedAt) {
      this.pending.delete(key);
      // Shown under it meanwhile: these are runs of it too.
      const here = this.shownUnder(chat, sessionId);
      if (here) for (const { call, doubt } of p.calls) this.deps.started.called(chat, here, call, doubt);
      return;
    }
    const owners: { account: Account; file: string; wroteAt: number }[] = [];
    for (const account of this.deps.accounts()) {
      const file = this.deps.adapterOf(account)?.sessionFile?.(account, sessionId, chat.cwd);
      const st = file ? await fs.promises.stat(file).catch(() => null) : null;
      if (st && (offered || p.calls.some((c) => st.mtimeMs >= c.call.at))) owners.push({ account, file: file!, wroteAt: st.mtimeMs });
    }
    const [owner] = owners;
    if (!owner || owners.length > 1) {
      this.unfit(key, p, (c) => c.doubt && !!c.call.to); // the command is over and has not run it, e.g. it only listed sessions
      return;
    }
    // Of all commands that name it, the first that can have run it. Those after it may have gone on with it.
    const began = p.calls.some((c) => c.doubt) ? await begun(owner.file) : NaN;
    const ran = (c: Named) => (c.doubt ? this.isUnder(chat, sessionId) || canHaveStarted(began, c.call) : owner.wroteAt >= c.call.at);
    const calls = p.calls.toSorted((a, b) => a.call.at - b.call.at);
    const first = calls.find(ran);
    if (!first && !offered) {
      if (!Number.isNaN(began)) this.unfit(key, p, (c) => c.doubt); // else its file does not say so yet
      return;
    }
    // Only these are runs of it, also when this breaks off with the chat on the map already.
    if (first) p.calls = calls.slice(calls.indexOf(first)).filter((c) => c.doubt || ran(c));
    const runs = p.calls.length;
    await this.showNamed(p, owner.account, first);
    if (p.calls.length === runs) this.pending.delete(key); // else another command named it meanwhile
  }

  private async showNamed(p: Pending, account: Account, first: Named | undefined): Promise<void> {
    const { chat, sessionId } = p;
    const runs = [...p.calls];
    if (!this.deps.canTalk(chat, account.id)) return;
    p.step = `listing the sessions of ${account.name}`;
    const e = (await this.deps.listExisting(account.id)).find((x) => x.sessionId === sessionId);
    // removedChat, removedProject: the user took it out of the app.
    if (e?.inAppChat || e?.removedChat || e?.removedProject || this.deps.closing() || this.known(chat, sessionId)) return;
    if (first) {
      p.step = SHOWS;
      const shown = await this.deps.show(chat, account, sessionId, e, runs.every((c) => c.doubt), first.call.command);
      if (shown) for (const { call, doubt } of runs) this.deps.started.called(chat, shown, call, doubt);
      if (shown !== false) return;
    }
    if (!e) return;
    chat.called = [...(chat.called ?? []), { accountId: account.id, sessionId, title: e.name ?? e.title }];
    this.deps.saveChat(chat);
  }
}

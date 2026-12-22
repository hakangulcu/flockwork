// Finds the chats outside the app that a followed outside chat calls with a command, for example `agy -r <id> -p`, where
// the app did not see the process itself (started.ts), or writes to or hears from with Claude Code's own messaging (peers.ts).
// - A called chat comes into the app by itself, under the chat that called it. While the user has the switch for open chats
//   off, and for messaging, the user can add it with one click instead.
// - A chat counts as called only when its full session id stands in a command that runs agy or claude, or in what that
//   command printed, exactly one account has that session, its file was written since the call, and no wall between
//   accounts (Keep separate) stands between the two chats.
// - Unless the command resumes that session or is a run of one prompt that prints it as its own, the app says "probably", and
//   only when the session began while the command ran. A command can print the ids of chats that were there before, as a list
//   of processes does: that starts nothing.
// - agy writes a new chat's id nowhere when the command does not print it: such a call shows nothing here.
// - One more case: a run that a chat of the app started, and that was over before the engine looked again after a kill.
//   Only its session file is left. It counts as called when it is the only session that began since the command that was
//   cut and whose first prompt stands in it. Each command is looked for once, for good.
import fs from 'node:fs';
import { setImmediate as breath } from 'node:timers/promises';
import { appError } from '../shared/clean.js';
import type { Account, Chat, ExistingChat, Id } from '../shared/protocol.js';
import type { Adapter, ImportedTranscriptEntry } from './adapters/types.js';
import { commandOf, plain, PROBABLY, runsBehind, type Call, type StartedChats } from './started.js';
import type { Store } from './store.js';

// Also a script or an alias that has the name in it (~/agy-gemini/ask.py, claude-work), but not a folder of the CLI:
// ~/.claude, or ~/.claude/projects/-Users-me-shop--claude-worktrees.
const RUNS_CLI = /(?<![.\w-])(agy|claude)\b(?!-\d)/;
const IDS = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi;
const RUNS_PROMPT = /\b(agy|claude)\b[^|;&\n]*\s(?:-p|--print|--prompt)\b/;
const CHECK_MS = 2_000;
const LOOK_MS = 30 * 60_000; // a call that started longer ago is history
const LOOKED = 'cut-commands-looked'; // setting: up to when the commands that a kill cut were looked for
const HEAD_BYTES = 64 * 1024;
const LINES = 500; // of a chat read at once
const BEGAN_SLACK_MS = 1_000; // a session file can give its times to the second
const TRUE_KEY = 'calledTrue'; // setting: the chats that an earlier version put under a chat were looked at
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
  show(by: Chat, account: Account, sessionId: string, listed: ExistingChat | undefined, doubt: boolean): Promise<Chat | null | false>;
  // It stands under a chat that did not start it.
  notStarted(chat: Chat, by: Id): Promise<void>;
  found(): Chat[]; // on the map or not
  log(line: string): void;
}

// A command without its parts that only look at something: what they are asked for, a CLI or a session, does not run.
const PART = /(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^|;&\n"'\\])+/g;
const LOOKS = /^[\s({]*(?:sudo\s+)?(?:\S*\/)?(?:ps|pgrep|pkill|kill|lsof|e?grep|rg|ag|find|fd|ls|cat|head|tail|less|wc|stat|file|which|type|echo|printf|sed|awk|jq|sqlite3|sort|cut|diff|git|cd)(?=\s|$)/;
const running = (command: string): string => (command.match(PART) ?? []).filter((part) => !LOOKS.test(part)).join(' ; ');

// Did this command name the session as the one that it runs?
const resumes = (command: string, id: string): boolean => new RegExp(`(?:-r|--resume|--conversation|--session-id)[ =]["']?${id}`, 'i').test(command);
const printsOwn = (command: string, id: string, result: string): boolean => RUNS_PROMPT.test(command) && new RegExp(`"(?:session|conversation)_id"\\s*:\\s*"${id}"`, 'i').test(result);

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

// Can a command that ran from `at` to `to` have started a session that began then? to null: it runs on.
const startedBy = (began: number, at: number, to: number | null): boolean => began >= at - BEGAN_SLACK_MS && (to === null || began <= to + BEGAN_SLACK_MS);

const ignoredKey = (sessionId: string) => `not-called:${sessionId}`;

export class CalledChats {
  private readonly calls = new Map<string, Call & { command: string }>(); // chat and call id -> a command that runs a CLI
  // Not written since the call yet. sure: the chat named its session itself, so its file need not be written since.
  private readonly pending = new Map<string, { chat: Chat; sessionId: string; at: number; sure?: boolean; call?: Call; doubt?: boolean }>();
  private timer: NodeJS.Timeout | null = null;
  private checking = false;

  constructor(
    private readonly deps: CalledDeps,
    private readonly checkMs = CHECK_MS,
  ) {}

  start(): void {
    this.timer ??= setInterval(() => void this.check(), this.checkMs);
    this.timer.unref();
  }

  shutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // New lines of an outside chat.
  seen(chat: Chat, entries: readonly ImportedTranscriptEntry[]): void {
    const now = this.deps.now();
    for (const { at, item } of entries) {
      if (item.type === 'tool_call') {
        const input = item.input as Record<string, unknown> | null;
        const text = input?.command ?? input?.CommandLine;
        const command = typeof text === 'string' ? running(text) : '';
        if (!RUNS_CLI.test(command) || now - Date.parse(at) > LOOK_MS) continue;
        const call = { command, callId: item.callId, at: Date.parse(at), to: null };
        this.calls.set(`${chat.id} ${item.callId}`, call);
        this.found(chat, command, call, (id) => !resumes(command, id));
      } else if (item.type === 'tool_result') {
        const call = this.calls.get(`${chat.id} ${item.callId}`);
        const behind = runsBehind(item.text);
        if (call && behind) call.behind = true;
        else if (call) call.to = Date.parse(at);
        this.deps.started.callOver(chat, item.callId, Date.parse(at), behind);
        if (call) this.found(chat, item.text, call, (id) => !printsOwn(call.command, id, item.text));
      }
    }
    for (const [key, call] of this.calls) if (now - call.at > LOOK_MS) this.calls.delete(key);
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
        const accounts = this.deps.accounts().filter((a) => a.provider !== 'grok' && a.provider !== 'codex' && (a.provider === 'gemini') === (RUNS_PROMPT.exec(command)![1] === 'agy'));
        const fits: { e: ExistingChat; account: Account }[] = []; // also one that still runs: it can be the run
        for (const account of accounts) {
          for (const e of await this.deps.listExisting(account.id)) {
            const prompt = plain(e.title);
            if (Date.parse(e.lastUsedAt) < at || prompt.length < PROMPT_SAYS || !text.includes(prompt)) continue;
            if ((await begun(this.deps.adapterOf(account)?.sessionFile?.(account, e.sessionId, e.cwd))) >= at) fits.push({ e, account });
          }
        }
        // Rather none than a wrong one.
        if (fits.length !== 1) continue;
        const { e, account } = fits[0]!;
        const others = cuts.some((c) => c.by !== by && c.text.includes(plain(e.title)));
        if (others || e.openElsewhere || !this.deps.canTalk(chat, account.id) || e.inAppChat || e.removedChat || e.removedProject || this.deps.closing() || this.known(chat, e.sessionId)) continue;
        const shown = await this.deps.show(chat, account, e.sessionId, e, true);
        if (shown) started.called(chat, shown, { callId, at, to: null, behind: true }, true);
      }
    } catch (err) {
      this.deps.log(`looking for what a cut command started failed: ${appError(err)}`);
    }
  }

  // A chat outside the app that this one wrote to or heard from with Claude Code's own messaging: its session is sure.
  offer(chat: Chat, sessionId: string): void {
    if (this.known(chat, sessionId)) return;
    this.pending.set(`${chat.id} ${sessionId}`, { chat, sessionId, at: this.deps.now(), sure: true });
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

  // Once: an earlier version put a chat under another one also when a command of that one only printed its id. A chat stays
  // where a command stands that can have started it, or that is not known any more.
  async correct(): Promise<void> {
    const { store } = this.deps;
    if (this.deps.closing() || store.setting(TRUE_KEY)) return;
    try {
      for (const chat of this.deps.found()) {
        const { parentId: by, sessionId } = chat;
        if (!by || !sessionId || !store.hasNote(chat.id, PROBABLY)) continue;
        const account = this.deps.accounts().find((a) => a.id === chat.accountId);
        const began = account ? await begun(this.deps.adapterOf(account)?.sessionFile?.(account, sessionId, chat.cwd)) : NaN;
        const calls = await this.naming(by, sessionId);
        if (this.deps.closing()) return;
        if (Number.isNaN(began) || !calls.length || calls.some((c) => c.sure || (c.runs && startedBy(began, c.at, c.to)))) continue;
        await this.deps.notStarted(chat, by);
        if (this.deps.closing()) return;
      }
      store.putSetting(TRUE_KEY, 'looked');
    } catch (err) {
      this.deps.log(`looking who started the chats of an earlier version failed: ${appError(err)}`);
    }
  }

  // The commands of a chat that have this session's id in them or in what they printed.
  private async naming(by: Id, sessionId: string): Promise<{ at: number; to: number | null; runs: boolean; sure: boolean }[]> {
    const calls = new Map<string, { command: string; at: number }>();
    const out: Awaited<ReturnType<CalledChats['naming']>> = [];
    for (let seq = 0; ; ) {
      const events = this.deps.store.transcriptAfter(by, seq, LINES);
      if (!events.length || this.deps.closing()) break;
      for (const { at, item } of events) {
        if (item.type === 'tool_call') {
          const text = commandOf(item.input);
          if (text) calls.set(item.callId, { command: running(text), at: Date.parse(at) });
        } else if (item.type === 'tool_result') {
          const call = calls.get(item.callId);
          calls.delete(item.callId);
          const named = call && resumes(call.command, sessionId);
          if (!call || !(named || call.command.toLowerCase().includes(sessionId) || item.text.toLowerCase().includes(sessionId))) continue;
          out.push({ at: call.at, to: runsBehind(item.text) ? null : Date.parse(at), runs: RUNS_CLI.test(call.command), sure: named || printsOwn(call.command, sessionId, item.text) });
        }
      }
      seq = events.at(-1)!.seq;
      await breath();
    }
    for (const { command, at } of calls.values()) if (command.toLowerCase().includes(sessionId)) out.push({ at, to: null, runs: RUNS_CLI.test(command), sure: resumes(command, sessionId) });
    return out;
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
      if (inApp && !doubt) this.deps.started.called(chat, inApp, call, false);
      if (this.known(chat, sessionId)) continue;
      const key = `${chat.id} ${sessionId}`;
      this.pending.set(key, { chat, sessionId, at: call.at, call, doubt: doubt && this.pending.get(key)?.doubt !== false });
    }
  }

  private known(chat: Chat, sessionId: string): boolean {
    return (
      chat.called?.some((x) => x.sessionId === sessionId) ||
      this.ignored(sessionId) ||
      this.deps.chats().some((c) => c.sessionId === sessionId || c.importedFrom?.sessionId === sessionId)
    );
  }

  private async check(): Promise<void> {
    if (this.checking || this.deps.closing() || !this.pending.size) return;
    this.checking = true;
    try {
      for (const [key, p] of [...this.pending]) {
        if (this.deps.now() - p.at > LOOK_MS || this.known(p.chat, p.sessionId) || p.chat.removedAt) {
          this.pending.delete(key);
          continue;
        }
        const owners: Account[] = [];
        for (const account of this.deps.accounts()) {
          const file = this.deps.adapterOf(account)?.sessionFile?.(account, p.sessionId, p.chat.cwd);
          const st = file ? await fs.promises.stat(file).catch(() => null) : null;
          if (st && (p.sure || st.mtimeMs >= p.at)) owners.push(account);
        }
        if (owners.length !== 1) {
          if (p.doubt && p.call?.to) this.pending.delete(key); // the command is over and has not run it, e.g. it only listed sessions
          continue;
        }
        const [owner] = owners;
        if (p.doubt) {
          const began = await begun(this.deps.adapterOf(owner!)?.sessionFile?.(owner!, p.sessionId, p.chat.cwd));
          if (!startedBy(began, p.at, p.call?.to ?? null)) {
            this.pending.delete(key);
            continue;
          }
        }
        this.pending.delete(key);
        if (!this.deps.canTalk(p.chat, owner!.id)) continue;
        const e = (await this.deps.listExisting(owner!.id)).find((x) => x.sessionId === p.sessionId);
        // removedChat, removedProject: the user took it out of the app.
        if (e?.inAppChat || e?.removedChat || e?.removedProject || this.deps.closing() || this.known(p.chat, p.sessionId)) continue;
        if (p.call) {
          const shown = await this.deps.show(p.chat, owner!, p.sessionId, e, !!p.doubt);
          if (shown) this.deps.started.called(p.chat, shown, p.call, !!p.doubt);
          if (shown !== false) continue;
        }
        if (!e) continue;
        p.chat.called = [...(p.chat.called ?? []), { accountId: owner!.id, sessionId: p.sessionId, title: e.name ?? e.title }];
        this.deps.saveChat(p.chat);
      }
    } catch (err) {
      this.deps.log(`looking for called chats failed: ${appError(err)}`);
    } finally {
      this.checking = false;
    }
  }
}

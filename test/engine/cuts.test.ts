// Random runs: four chats ask and tell each other while chats are stopped, crash, are interrupted, hit a limit or an error
// or hand over their role, and the app quits or dies. Whatever is cut when, every message shown as delivered was read by
// its chat, no turn that went well read one twice, what one sender tells stays in order, nothing waits for ever, and
// nothing starts by itself after a restart. More runs: CUT_RUNS=300 CUT_SEED=1 CUTS=kill npx vitest run test/engine/cuts.test.ts
import { cpSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import type { ChatProcessEvent } from '../../src/engine/adapters/types.js';
import { startHarness, type FakeProcess, type Harness, type Turn } from './harness.js';

const ACCOUNT = { A: 'Claude Work', B: 'Claude Personal', C: 'Claude Personal', D: 'Gemini' };
const NAMES = Object.keys(ACCOUNT);
const CUTS = (process.env.CUTS ?? 'stop,crash,quit,kill,interrupt,hand,limit,error').split(',');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// One run. Returns what went wrong, after the steps that led there.
async function run(seed: number): Promise<string[]> {
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const pick = <T>(list: T[]): T => list[Math.floor(random() * list.length)]!;
  const steps: string[] = [];
  const bad: string[] = [];
  // What each chat was given. read: it may have read it, as nobody knows how far a cut turn came. sure: its turn went well
  // to the end.
  const seen: { chat: string; text: string; read: boolean; sure: boolean }[] = [];
  const told = new Map<string, string>(); // tells that went out at once: text -> chat
  const broken = new Set<Turn>(); // turns that ended in a limit or an error: their scripts run on here
  const open = new Map<Turn, number>(); // its calls that have not returned
  const onWay = new Map<string, string>(); // calls that have not reached the engine: their first message -> the chat
  const first = (args: any): string => args.asks?.[0].message ?? args.message;
  const engines: Harness[] = [];
  const killed = new Set<Harness>(); // their processes run on here: what happens there does not count
  let mark = 0;
  let calm = false;

  const boot = async (dataDir?: string): Promise<Harness> => {
    const h = await startHarness({ dataDir, askWaitMs: 25, geminiAskWaitMs: 25, interruptMs: 100, stopTimeoutMs: 100, limitRetryMs: 30 });
    engines.push(h);
    for (const tool of ['toolAsk', 'toolAskMany', 'toolTell'] as const) {
      const real = h.engine[tool].bind(h.engine) as (...args: unknown[]) => Promise<never>;
      h.engine[tool] = (id: string, args: unknown, signal?: AbortSignal) => {
        onWay.delete(first(args));
        return real(id, args, signal);
      };
    }
    for (const n of NAMES) {
      h.scripts.set(n, async (prompt, ctx) => {
        const idle = (n === 'D' ? h.gemini : h.claude).silent;
        const entry = { chat: n, text: prompt, read: !idle && !killed.has(h), sure: false };
        const mine = [entry];
        seen.push(entry);
        const turn = h.turns.filter((t) => t.chat === n).at(-1)!;
        const proc = h.proc(n);
        const from = proc.sentNow.length;
        const interrupts = proc.interruptCalls;
        // A cut turn's script runs on here, unlike a real CLI: what it reads then does not count.
        const live = () => !broken.has(turn) && !killed.has(h) && engines.at(-1) === h && proc.used && proc.interruptCalls === interrupts && h.turns.filter((t) => t.chat === n).at(-1) === turn;
        const call = async (tool: string, args: Record<string, unknown>) => {
          if (!live()) return new Promise<never>(() => {});
          if (!open.get(turn)) for (const got of mine) got.read = true; // the model went on
          open.set(turn, (open.get(turn) ?? 0) + 1);
          onWay.set(first(args), n);
          const { text } = await ctx.call(tool, args).finally(() => onWay.delete(first(args)));
          open.set(turn, open.get(turn)! - 1);
          if (tool === 'tell' && !text.startsWith('Not sent')) told.set(String(args.message), String(args.chat));
          const got = { chat: n, text, read: false, sure: false };
          mine.push(got);
          seen.push(got);
        };
        const others = NAMES.filter((x) => x !== n);
        const ask = (chat: string) => ({ chat, message: `<${++mark}>`, reason: 'x', summary: 'x' });
        if (idle) await sleep(random() * 60);
        for (let i = calm || idle ? 0 : Math.floor(random() * 4); i > 0; i--) {
          if (random() < 0.4) await sleep(random() * 20);
          const what = random();
          if (what < 0.35) await call('tell', ask(pick(others)));
          else if (what < 0.7) await call('ask', ask(pick(others)));
          else if (what < 0.85) await call('ask_many', { asks: others.slice(0, 2).map(ask) });
          else await Promise.all(others.slice(0, 2).map((chat) => call('ask', ask(chat))));
        }
        if (live()) for (const got of mine) got.read = got.sure = true;
        if (live()) for (const text of proc.sentNow.slice(from)) seen.push({ chat: n, text, read: true, sure: true });
        return `<${++mark}>`;
      });
    }
    return h;
  };

  let h = await boot();
  await h.setup(ACCOUNT);
  const send = (n: string, text: string) => h.cmd({ type: 'send', chatId: h.chat(n).id, text });
  const restarted = async (dataDir: string) => {
    h = await boot(dataDir);
    await sleep(30);
    if (h.turns.length) bad.push('a chat woke by itself after a restart');
  };
  // The turn ends with this, in place of the model's next word: so not while its calls run.
  const breaks = (n: string, why: ChatProcessEvent): void => {
    const proc = h.proc(n);
    const turn = h.turns.filter((t) => t.chat === n).at(-1);
    if (!turn || open.get(turn) || !proc?.breakOff(why)) return;
    broken.add(turn);
  };
  const cut: Record<string, (n: string) => Promise<unknown>> = {
    stop: (n) => h.cmd({ type: 'stop_chat', chatId: h.chat(n).id }),
    crash: async (n) => {
      const proc = h.proc(n) as FakeProcess | undefined;
      if (proc && !['stopped', 'starting'].includes(h.chat(n).state)) proc.emit({ type: 'exit', code: 1, error: 'boom' });
    },
    interrupt: async (n) => {
      // The call is a sign of work: from a chat that does nothing else it would count for a turn that gave none.
      const master = NAMES.filter((x) => x !== n).map((x) => h.chat(x)).find((c) => ['idle', 'finished_unread'].includes(c.state));
      if (!master) return;
      master.parentId = null; // else the two could manage each other, and after a hand-over one of them itself
      h.chat(n).parentId = master.id;
      h.claude.untaken = h.gemini.untaken = [...(h.proc(n)?.sentNow ?? [])];
      await h.engine.toolInterrupt(master.id, { chat: n, reason: 'enough' }).catch(() => {}); // not in a turn
    },
    hand: async (n) => {
      const heir = pick(NAMES.filter((x) => x !== n));
      steps.push(`(to ${heir})`);
      await h.cmd({ type: 'hand_over_master', fromChatId: h.chat(n).id, toChatId: h.chat(heir).id }).catch(() => {}); // not to a stopped one
    },
    limit: async (n) => breaks(n, { type: 'account_limit', resetsAt: n === 'D' ? null : new Date(Date.now() + 40).toISOString() }),
    error: async (n) => breaks(n, { type: 'item', item: { type: 'error', text: 'API Error' } }),
    quit: async () => {
      await h.close(true);
      await restarted(h.dataDir);
    },
    kill: async () => {
      const copy = mkdtempSync(path.join(os.tmpdir(), 'orchestrator-test-'));
      killed.add(h);
      cpSync(h.dataDir, copy, { recursive: true });
      await restarted(copy);
    },
  };
  for (let i = 0; i < 14; i++) {
    h.claude.silent = h.gemini.silent = random() < 0.25;
    const n = pick(NAMES);
    const what = random() < 0.6 ? 'send' : pick(CUTS);
    steps.push(`${what} ${n}${h.claude.silent ? ' (silent)' : ''}`);
    if (what === 'send') await send(n, `${random() < 0.15 ? '/compact ' : ''}<${++mark}>`);
    else {
      // A cut CLI's call does not come in later: the fake one's would count for the chat's next turn.
      while ([...onWay.values()].includes(n)) await sleep(1);
      await cut[what]!(n);
    }
    await sleep(random() * 40);
  }

  // The user writes to every chat until nothing waits any more.
  calm = true;
  h.claude.silent = h.gemini.silent = false;
  for (const n of NAMES) h.chat(n).parentId = null; // a master gets a note on each message
  const nameOf = (id: string) => NAMES.find((n) => h.chat(n).id === id);
  const waits = () => h.engine.snapshot().messages.filter((m) => m.status === 'queued' && nameOf(m.to));
  const stuck = () =>
    NAMES.filter((n) => {
      const c = h.chat(n);
      const r = (h.engine as unknown as { runtimes: Map<string, { stopping?: boolean }> }).runtimes.get(c.id);
      return ['working', 'starting', 'waiting_for_chat'].includes(c.state) || !!r?.stopping;
    });
  for (let round = 0; round < 8 && (round === 0 || waits().length || NAMES.some((n) => h.chat(n).waitingFor) || stuck().length); round++) {
    for (const n of NAMES) await send(n, `<${++mark}>`);
    try {
      await h.waitFor(() => !stuck().length, 'all chats to settle');
    } catch {
      const errs = stuck()
        .map((n) => {
          const last = h.turns.filter((t) => t.chat === n).at(-1);
          return last?.error && last.result === null ? `${n}: ${last.error}` : null;
        })
        .filter((x): x is string => !!x);
      bad.push(`chats did not settle in round ${round}: ${stuck().map((n) => `${n} (${h.chat(n).state})`).join(', ')}${errs.length ? `; turn errors: ${errs.join('; ')}` : ''}`);
      break;
    }
    await sleep(20);
  }
  const all = h.engine.snapshot().messages;
  // Without what the app quotes: earlier replies, and the messages that its notes and a hand-over name.
  const plain = (t: string) =>
    t
      .replace(/\[Before it had every answer it waited for\][^]*?\[Then, its final reply\]/g, '')
      .replace(/Before that, "[^"]*" had replied:[^]*/g, '')
      .split('\n')
      .filter((l) => !/^- "|^The user asked|^Its last report|^(\[Note from the app\] )?\[No reply|^\[Note from the app\] (Your ask|You crashed|The user stopped|Your message|The app closed before)/.test(l))
      .join('\n');
  for (const m of all) {
    const to = nameOf(m.to);
    const part = m.text.match(/<\d+>/g)?.at(m.kind === 'answer' ? -1 : 0);
    if (!to || !part) continue;
    const what = `${m.kind} ${part} to ${to}`;
    const reads = seen.filter((s) => s.read && s.chat === to && s.text.includes(part)).length;
    if (m.status === 'queued') bad.push(`${what} waits for ever`);
    if (m.status === 'delivered' && !reads) bad.push(`${what} is lost, and shown as delivered`);
    if (m.kind === 'answer' && m.status === 'failed') bad.push(`${what} failed`);
    const sure = seen.filter((s) => s.sure && s.chat === to && plain(s.text).includes(part)).length;
    // One reply may answer several asks of the same chat.
    const same = m.kind === 'answer' ? all.filter((x) => ['answer', 'note'].includes(x.kind) && x.to === m.to && x.text.match(/<\d+>/g)?.at(-1) === part).length : 1;
    if (['tell', 'user', 'answer'].includes(m.kind) && sure > same) bad.push(`${what} was read ${sure} times`);
  }
  for (const n of NAMES) {
    for (const from of ['user', ...NAMES]) {
      const list = all.filter((m) => nameOf(m.to) === n && m.status === 'delivered' && (from === 'user' ? m.kind === 'user' && !m.text.startsWith('/') : m.kind === 'tell' && nameOf(m.from) === from && told.get(m.text) === n));
      let last = { at: -1, part: '' };
      for (const m of list) {
        const part = /<\d+>/.exec(m.text)![0];
        const i = seen.findIndex((s) => s.sure && s.chat === n && plain(s.text).includes(part));
        const at = i * 1e6 + plain(seen[i]?.text ?? '').indexOf(part);
        if (i >= 0 && at < last.at) bad.push(`${m.kind} ${part} from ${from} to ${n} came before ${last.part}`);
        if (at > last.at) last = { at, part };
      }
    }
  }
  for (const n of NAMES) if (h.chat(n).waitingFor) bad.push(`${n} still waits for a chat`);
  for (const x of engines) await x.close().catch(() => {}); // closed by a quit
  return bad.length ? [`seed ${seed}: ${steps.join(', ')}`, ...bad] : [];
}

it('no message is lost, doubled or left waiting, whatever is cut when', async () => {
  const first = Number(process.env.CUT_SEED ?? 1);
  const seeds = Array.from({ length: Number(process.env.CUT_RUNS ?? 8) }, (_, i) => first + i);
  const found: string[][] = [];
  const next = async (): Promise<void> => {
    for (let s = seeds.shift(); s !== undefined; s = seeds.shift()) {
      const n = s;
      const bad = await run(n).catch((err: unknown) => [`failed: ${String(err)}`]);
      if (bad.length) found.push([`run ${n}`, ...bad]);
    }
  };
  await Promise.all([next(), next(), next(), next()]);
  expect(found).toEqual([]);
}, 600_000);

// Random runs: four chats ask and tell each other while chats are stopped, crash or are interrupted, and the app quits or
// dies. Whatever is cut when, every message shown as delivered was read, none is read twice, none waits for ever, and
// nothing starts by itself after a restart. More runs: CUT_RUNS=300 CUT_SEED=1 CUTS=kill npx vitest run test/engine/cuts.test.ts
import { cpSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { startHarness, type FakeProcess, type Harness } from './harness.js';

const ACCOUNT = { A: 'Claude Work', B: 'Claude Personal', C: 'Claude Personal', D: 'Gemini' };
const NAMES = Object.keys(ACCOUNT);
const CUTS = (process.env.CUTS ?? 'stop,crash,quit,kill,interrupt').split(',');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// One run. Returns what went wrong, after the steps that led there.
async function run(seed: number): Promise<string[]> {
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const pick = <T>(list: T[]): T => list[Math.floor(random() * list.length)]!;
  const steps: string[] = [];
  const bad: string[] = [];
  // What each chat was given, and whether its CLI worked on it: what it did not work on must come again.
  const seen: { chat: string; text: string; read: boolean }[] = [];
  const engines: Harness[] = [];
  const killed = new Set<Harness>(); // their processes run on here: what happens there does not count
  let mark = 0;
  let calm = false;

  const boot = async (dataDir?: string): Promise<Harness> => {
    const h = await startHarness({ dataDir, askWaitMs: 25, geminiAskWaitMs: 25, interruptMs: 100, stopTimeoutMs: 100, limitRetryMs: 30 });
    engines.push(h);
    for (const n of NAMES) {
      h.scripts.set(n, async (prompt, ctx) => {
        const idle = (n === 'D' ? h.gemini : h.claude).silent;
        const entry = { chat: n, text: prompt, read: !idle && !killed.has(h) };
        seen.push(entry);
        const turn = h.turns.filter((t) => t.chat === n).at(-1)!;
        const proc = h.proc(n);
        const from = proc.sentNow.length;
        const interrupts = proc.interruptCalls;
        // A cut turn's script runs on here, unlike a real CLI: what it reads then does not count.
        const live = () => !killed.has(h) && engines.at(-1) === h && proc.listeners.size > 0 && proc.interruptCalls === interrupts && h.turns.filter((t) => t.chat === n).at(-1) === turn;
        const call = async (tool: string, args: Record<string, unknown>) => {
          if (!live()) return new Promise<never>(() => {});
          const { text } = await ctx.call(tool, args);
          seen.push({ chat: n, text, read: !killed.has(h) }); // the app cannot know whether a turn cut right now still reads it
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
        if (live()) entry.read = true;
        if (live()) for (const text of proc.sentNow.slice(from)) seen.push({ chat: n, text, read: true });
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
      h.chat(n).parentId = master.id;
      h.claude.untaken = h.gemini.untaken = [...(h.proc(n)?.sentNow ?? [])];
      await h.engine.toolInterrupt(master.id, { chat: n, reason: 'enough' }).catch(() => {}); // not in a turn
    },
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
    else await cut[what]!(n);
    await sleep(random() * 40);
  }

  // The user writes to every chat until nothing waits any more.
  calm = true;
  h.claude.silent = h.gemini.silent = false;
  for (const n of NAMES) h.chat(n).parentId = null; // a master gets a note on each message
  const nameOf = (id: string) => NAMES.find((n) => h.chat(n).id === id);
  const waits = () => h.engine.snapshot().messages.filter((m) => m.status === 'queued' && nameOf(m.to));
  for (let round = 0; round < 8 && (round === 0 || waits().length); round++) {
    for (const n of NAMES) await send(n, `<${++mark}>`);
    const busy = () => NAMES.some((n) => ['working', 'starting', 'waiting_for_chat'].includes(h.chat(n).state));
    for (const until = Date.now() + 3_000; Date.now() < until && busy(); ) await sleep(5);
    await sleep(20);
  }
  for (const m of h.engine.snapshot().messages) {
    const to = nameOf(m.to);
    const part = /<\d+>/.exec(m.text)?.[0];
    if (!to || !part) continue;
    const what = `${m.kind} ${part} to ${to}`;
    const reads = seen.filter((s) => s.read && s.chat === to && s.text.includes(part)).length;
    if (m.status === 'queued') bad.push(`${what} waits for ever`);
    if (m.status === 'delivered' && !reads) bad.push(`${what} is lost, and shown as delivered`);
    if (m.kind === 'answer' && m.status === 'failed') bad.push(`${what} failed`);
    if ((m.kind === 'tell' || m.kind === 'user') && reads > 1) bad.push(`${what} was read ${reads} times`);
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

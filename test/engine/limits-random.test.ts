// Random runs of what happens at a limit: messages, stops, moves, accounts that fill up and get room again, readings, rules,
// walls between accounts, Night mode, merges, sign-outs and restarts, in a made-up world (limits-world.ts). At the end of each nobody writes, and every account
// refuses each turn after some work while its readings say it has room: within any limitRetryMs the app may start a chat there
// once by itself, once more when a reset that was named has passed, and have its cut turn go on once on each account.
// No ask may be open then that no chat has any more, and over the whole run four promises about the work must have been kept
// (limits-promises.ts).
// Two checkouts of the engine can be compared: the same seeds must show the user and the CLIs the same things in the same
// order, up to where one of the faults of older checkouts comes up in a run (World.differs), and but for what the user is told
// of work that waits or goes on (NEWS): that is up to the promises. LIMITS_OLD is the root of the other checkout, with its node_modules; runs that differ are written to LIMITS_OUT:
//   LIMITS_OLD=/path/to/checkout LIMITS_RUNS=1000 LIMITS_SEED=1 LIMITS_OUT=/tmp npx vitest run test/engine/limits-random.test.ts
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { Engine } from '../../src/engine/engine.js';
import { Store } from '../../src/engine/store.js';
import { ACCOUNTS, play, type Code } from './limits-world.js';

const HERE: Code = { Engine, Store };
const first = Number(process.env.LIMITS_SEED ?? 1);
const old = process.env.LIMITS_OLD;
const seeds = Array.from({ length: Number(process.env.LIMITS_RUNS ?? (old ? 200 : 15)) }, (_, i) => first + i);

const NEWS = /"type":"notify",.*"title":"([^"]* can work again|[^"]* waits at its limit|\d+ chats wait at their limit|Signing out of [^"]*|\w+ did not go on by itself)"/;

// The first line of `now` that `then` does not have there, or null.
function difference(then: string[], now: string[]): number | null {
  const was = then.filter((line) => !NEWS.test(line));
  let i = 0;
  for (const [n, line] of now.entries()) if (!NEWS.test(line) && line !== was[i++]) return n;
  return i < was.length ? now.length : null;
}

it('starts a chat that nobody writes to no more often than the brake says, whatever came before', async () => {
  const other: Code | null = old
    ? {
        Engine: ((await import(/* @vite-ignore */ path.join(old, 'src/engine/engine.ts'))) as { Engine: typeof Engine }).Engine,
        Store: ((await import(/* @vite-ignore */ path.join(old, 'src/engine/store.ts'))) as { Store: typeof Store }).Store,
      }
    : null;
  const bad: string[] = [];
  let lines = 0;
  let apart = 0; // runs that are compared in part
  let news = 0; // lines of NEWS that the new code has more
  const most: number[] = []; // how many chats were started that often
  for (const seed of seeds) {
    const now = await play(HERE, seed);
    for (const ask of now.forgotten) bad.push(`seed ${seed}: nobody answers ${ask}`);
    for (const what of now.broken) bad.push(`seed ${seed}: ${what}`);
    for (const { chat, starts, names } of now.alone) {
      most[starts] = (most[starts] ?? 0) + 1;
      if (starts > ACCOUNTS.length + (names ? 2 : 1)) bad.push(`seed ${seed}: ${chat} was started ${starts} times in limitRetryMs`);
    }
    const then = other ? await play(other, seed) : null;
    const end = now.apart ?? now.seen.length;
    lines += then ? end : now.seen.length;
    if (!then) continue;
    if (now.apart !== null) apart++;
    const before = then.seen.slice(0, then.apart ?? then.seen.length);
    news += end - before.length;
    const i = difference(before, now.seen.slice(0, end));
    if (i === null && (then.apart === null) === (now.apart === null)) continue;
    bad.push(`seed ${seed} differs at line ${i ?? end}: ${now.seen[i ?? end]?.slice(0, 400)}`);
    if (process.env.LIMITS_OUT) for (const [name, p] of Object.entries({ then, now })) writeFileSync(path.join(process.env.LIMITS_OUT, `${seed}-${name}.txt`), [...p.seen, '', ...p.log].join('\n'));
  }
  if (process.env.LIMITS_OUT) writeFileSync(path.join(process.env.LIMITS_OUT, `summary-${first}.txt`), `${seeds.length} runs, ${lines} lines${old ? ` compared, ${news} of them news, ${apart} runs in part` : ''}, ${bad.length} bad; chats by their starts in limitRetryMs: ${most.map((n, i) => `${i}x ${n}`).join(', ')}\n`);
  expect(bad).toEqual([]);
}, 3 * 60 * 60_000);

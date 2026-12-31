// One clock for all looks that come again and again: a look of 500 ms runs at each second beat of one of 250 ms. So all that is
// due runs in one go, and the engine sleeps in between. With a timer for each, every chat at rest woke it at moments of its own.

interface Look {
  readonly ms: number;
  readonly look: () => void;
  due: number;
}

export const looks = new Set<Look>(); // exported for test/same, where an engine dies and its process lives on
let timer: NodeJS.Timeout | undefined;

const EARLY_MS = 1; // a timer counts whole milliseconds: it can come this much before its time

// The next beat for looks of so many ms.
const beat = (ms: number): number => (Math.floor((performance.now() + EARLY_MS) / ms) + 1) * ms;

// Runs `look` every `ms`, for the first time at the next beat, until what it gives back is called. It keeps no process alive.
export function every(ms: number, look: () => void): () => void {
  const mine = { ms, look, due: beat(ms) };
  looks.add(mine);
  wait();
  return () => {
    if (looks.delete(mine)) wait();
  };
}

function wait(): void {
  clearTimeout(timer);
  timer = undefined;
  if (!looks.size) return;
  let due = Infinity;
  for (const l of looks) due = Math.min(due, l.due);
  timer = setTimeout(run, Math.max(1, Math.ceil(due - performance.now())));
  timer.unref();
}

function run(): void {
  const now = performance.now() + EARLY_MS;
  const all = [...looks].filter((l) => l.due <= now).sort((a, b) => a.due - b.due); // several beats late, after the Mac slept: as timers come
  for (const l of all) l.due = beat(l.ms);
  for (const l of all) {
    if (!looks.has(l)) continue; // one before it has stopped it
    try {
      l.look();
    } catch (err) {
      queueMicrotask(() => {
        throw err; // as if it came from a timer of its own
      });
    }
  }
  wait();
}

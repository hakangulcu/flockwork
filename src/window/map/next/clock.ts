// One clock for all ages on the map: it goes only while one of them shows, and stands still while nobody sees the window.
import { useSyncExternalStore } from 'react';

const BEAT = 30_000;
const heard = new Set<() => void>();
let now = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;

const tick = () => {
  now = Date.now();
  for (const f of [...heard]) f();
};
const set = () => {
  clearInterval(timer);
  timer = undefined;
  if (!heard.size || document.hidden) return;
  if (Date.now() - now >= BEAT) tick();
  timer = setInterval(tick, BEAT);
};
function hear(f: () => void): () => void {
  if (!heard.size) document.addEventListener('visibilitychange', set);
  heard.add(f);
  if (!timer) set();
  return () => {
    heard.delete(f);
    if (heard.size) return;
    document.removeEventListener('visibilitychange', set);
    set();
  };
}
const still = () => () => {};

// on: false: it does not ask to be told.
export const useClock = (on = true): number => useSyncExternalStore(on ? hear : still, () => now);

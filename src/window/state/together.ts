// Many chats at work say hundreds of things a second, and each one that reaches the window's state draws the window again. So
// they are taken together: what comes after a rest at once, and then at most ten times a second.
import type { EngineEvent } from '../../shared/protocol';

export const EVERY_MS = 100;

export function together(take: (events: readonly EngineEvent[]) => void): { got(event: EngineEvent): void; stop(): void } {
  let waiting: EngineEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = -Infinity;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    last = performance.now();
    const events = waiting;
    waiting = [];
    take(events);
  };
  return {
    got(event) {
      waiting.push(event);
      // Who waits for a reply goes on with what the engine said before it.
      if (event.type === 'reply' || event.type === 'snapshot') return flush();
      timer ??= setTimeout(flush, Math.max(0, last + EVERY_MS - performance.now()));
    },
    stop: () => clearTimeout(timer),
  };
}

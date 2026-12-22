// What the user points at or has chosen, and all it is joined to. Things and lines ask here themselves, so nothing else is
// drawn again: `on` that one, `near` its neighbours, `off` the rest. No answer: nothing is pointed at or chosen.
import { createContext, use, useSyncExternalStore } from 'react';

export type Touched = 'on' | 'near' | 'off' | undefined;
const REST = 90; // ms: a pointer that only passes over the map touches nothing

export class Touch {
  private near: ReadonlyMap<string, ReadonlySet<string>> = new Map();
  private chosen: string | null = null;
  private pointed: string | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly heard = new Set<() => void>();

  of = (id: string): Touched => {
    const on = this.pointed ?? this.chosen;
    if (!on) return undefined;
    return on === id ? 'on' : this.near.get(on)?.has(id) ? 'near' : 'off';
  };
  hear = (f: () => void) => {
    this.heard.add(f);
    return () => void this.heard.delete(f);
  };
  join(near: ReadonlyMap<string, ReadonlySet<string>>): void {
    this.near = near;
    if (this.pointed && !near.has(this.pointed)) this.pointed = null;
    this.say();
  }
  choose(id: string | null): void {
    if (id === this.chosen) return;
    this.chosen = id;
    this.say();
  }
  // From one to the next at once, from the empty ground after a moment.
  point(id: string | null, now = false): void {
    clearTimeout(this.timer);
    const go = () => {
      if (id === this.pointed) return;
      this.pointed = id;
      this.say();
    };
    if (now || !id || this.pointed) go();
    else this.timer = setTimeout(go, REST);
  }
  private say(): void {
    for (const f of [...this.heard]) f();
  }
}

export const TouchContext = createContext(new Touch());
export function useTouched(id: string): Touched {
  const touch = use(TouchContext);
  return useSyncExternalStore(touch.hear, () => touch.of(id));
}

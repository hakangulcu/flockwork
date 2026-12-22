// ?map-next=swarm in the demo: the new map with an invented day (next-day.ts has the others), to look at it and to measure it.
// What happens on it comes from the console, or by itself with &play: nextMap.do('say', 'design', 'front').
import { useEffect, useRef, useState } from 'react';
import { Wings, type WingsHandle } from '../map/next/wings';
import type { Thing } from '../side/thing';
import { Actions, Button } from '../components/parts';
import * as days from './next-day';

// The page has no engine: it shows only where the buttons stand.
const wants = (id: string) =>
  id === 'q' ? (
    <Button small>Move to Claude Work</Button>
  ) : id !== 'u' && id !== 'l2' ? null : (
    <Actions>
      <Button small kind="filled">
        Allow
      </Button>
      <Button small>Deny</Button>
    </Actions>
  );

export function NextMapPage({ which, play }: { which: string; play: boolean }) {
  const [day, setDay] = useState(() => days.dayOf(days.CASES.find((c) => c === which) ?? 'swarm'));
  const [opened, setOpened] = useState<Thing | null>(null);
  const map = useRef<WingsHandle>(null);
  useEffect(() => {
    const act = { say: days.say, step: days.step, come: days.come, give: days.give, newChat: days.newChat, write: days.write } as unknown as Record<string, (d: days.Day, ...x: unknown[]) => days.Day>;
    Object.assign(window, { nextMap: { map: map.current, do: (what: string, ...x: unknown[]) => setDay((d) => act[what]!(d, ...x)), case: (c: days.Case) => setDay(days.dayOf(c)) } });
  }, []);
  useEffect(() => {
    if (!play) return;
    let n = 0;
    const timer = setInterval(() => {
      const kind = n++ % 5;
      setDay((d) => {
        const [a, b] = [d.app.chats[n % d.app.chats.length], d.app.chats[(n + 1) % d.app.chats.length]];
        if (!a || !b) return d;
        return kind === 0 ? days.say(d, a.id, b.id) : kind === 1 ? days.come(d, a.id) : kind === 2 ? days.give(d, a.id) : kind === 3 ? days.say(d, b.id, a.id) : days.step(d, a.id, 'Editing the page');
      });
    }, 1500);
    return () => clearInterval(timer);
  }, [play]);
  return (
    <main style={{ position: 'fixed', inset: 0 }}>
      <Wings ref={map} app={day.app} transcripts={day.transcripts} project="shop" opened={opened} sideWidth={opened ? 460 : 0} onOpen={setOpened} onBlank={() => setOpened(null)} wants={wants} />
    </main>
  );
}

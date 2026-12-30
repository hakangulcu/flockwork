// ?map-states=asks in the demo: the states of the new map (map-states.ts has the others), to look at them and to press their
// buttons. What was pressed last stands in document.title.
import { useState } from 'react';
import { EmptyProject } from '../calm/settings/EmptyProject';
import type { Thing } from '../side/thing';
import { inShort, overChat } from '../map/next/over/Over';
import type { OverActs } from '../map/next/over/state';
import { Wings } from '../map/next/wings';
import { Model } from '../model';
import { STATES, asMap, stateDay } from './map-states';

const pressed = (what: string) => (...x: unknown[]) => void (document.title = `${what} ${x.map((v) => JSON.stringify(v)).join(' ')}`);

export function MapStatesPage({ which }: { which: string }) {
  const [day] = useState(() => stateDay(STATES.find((s) => s === which) ?? 'asks'));
  const [opened, setOpened] = useState<Thing | null>(null);
  const [model] = useState(() => new Model(day.app, day.transcripts));
  const open = (id: string) => setOpened({ kind: 'chat', id });
  const acts: OverActs = { model, onOpenChat: open, onFullChat: open, onOpenAgent: open, onAnswer: pressed('answer'), onReply: pressed('reply'), onTrust: pressed('trust'), onStop: pressed('stop'), onRestart: pressed('restart'), onMove: pressed('move'), onSwitchModel: pressed('model'), onRules: pressed('rules'), onRemove: pressed('remove'), onContinue: pressed('continue') };
  return (
    <main style={{ position: 'fixed', inset: 0 }}>
      <Wings app={asMap(day.app)} transcripts={day.transcripts} project="shop" opened={opened} onOpen={setOpened} onBlank={() => setOpened(null)} wants={(id, folded) => overChat(acts, id, folded)} wantsInShort={(id) => inShort(acts, id)}>
        {!day.app.chats.length && <EmptyProject before={false} noAccount={null} onSettings={pressed('settings')} onChat={pressed('new chat')} onBranch={pressed('new branch')} />}
      </Wings>
    </main>
  );
}

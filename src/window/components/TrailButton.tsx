// "What happened", where it stands: at a turn, a message or a chat. The app shows the trail (Trail.tsx).
import { createContext, useContext } from 'react';
import type { TrailOf } from '../../shared/protocol';
import { Button, IconButton } from './parts';

export const OpenTrail = createContext<(of: TrailOf, at?: string) => void>(() => {}); // at: the step to show
export const useOpenTrail = () => useContext(OpenTrail);

// row: the key of a row of the chat, which ends in the number of its line. icon: where there is no room for the words.
export function TrailButton({ of, row, icon, large }: { of: TrailOf; row?: string; icon?: boolean; large?: boolean }) {
  const open = useOpenTrail();
  const seq = row && Number(/\d+$/.exec(row)?.[0]);
  const rest = {
    type: 'button',
    className: 'trail-go',
    title: 'seq' in of || row ? 'What happened between this order and its result: every chat and agent that worked on it' : 'In short what was checked, changed and decided, and below it every chat and agent that worked on it',
    onClick: (e: React.MouseEvent) => {
      e.stopPropagation();
      open(seq && 'chatId' in of && !('taskId' in of) ? { ...of, seq } : of);
    },
    onDoubleClick: (e: React.MouseEvent) => e.stopPropagation(),
  } as const;
  return icon ? (
    <IconButton small icon="trail" label="What happened" {...rest} />
  ) : (
    <Button small={!large} {...rest}>
      What happened
    </Button>
  );
}

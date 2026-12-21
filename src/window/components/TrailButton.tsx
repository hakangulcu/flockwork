// "What happened", where it stands: at a turn, a message or a chat. The app shows the trail (Trail.tsx).
import { createContext, useContext } from 'react';
import type { TrailOf } from '../../shared/protocol';

export const OpenTrail = createContext<(of: TrailOf) => void>(() => {});

// row: the key of a row of the chat, which ends in the number of its line.
export function TrailButton({ of, row, className = 'mini', children = 'What happened' }: { of: TrailOf; row?: string; className?: string; children?: React.ReactNode }) {
  const open = useContext(OpenTrail);
  const seq = row && Number(/\d+$/.exec(row)?.[0]);
  return (
    <button
      type="button"
      className={className}
      aria-label="What happened"
      title="What happened between this order and its result: every chat and agent that worked on it"
      onClick={(e) => {
        e.stopPropagation();
        open(seq && 'chatId' in of ? { ...of, seq } : of);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {children}
    </button>
  );
}

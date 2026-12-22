// The head of a chat's or a task's panel: its name, where it is, and at the right what one does with the panel itself.
import type { ReactNode } from 'react';

export function PanelHead({ name, where, children, below }: { name: string; where: ReactNode; children: ReactNode; below?: ReactNode }) {
  return (
    <header className="cp-head">
      <div className="cp-top">
        <div>
          <h2 title={name}>{name}</h2>
          <p>{where}</p>
        </div>
        {children}
      </div>
      {below}
    </header>
  );
}

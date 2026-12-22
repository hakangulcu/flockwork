// What the dialogs of the new look are made of. Values: calm/values.css.
import { useId, type ReactNode } from 'react';
import type { Account, Id } from '../../../shared/protocol';
import type { Model } from '../../model';
import { Who } from '../parts';
import { leftOf } from './limits';
import './dialogs.css';

// One line of a dialog: a word at the left, what is chosen for it at the right.
export function Asked({ word, children }: { word: string; children: ReactNode }) {
  return (
    <div className="q-asked">
      <span className="q-word" aria-hidden="true">
        {word}
      </span>
      <div>{children}</div>
    </div>
  );
}

// One of a few, all of them seen at once. The arrow keys go from one to the next, Enter is for the dialog.
export function Tiles({ label, value, tiles, onChoose, disabled }: { label: string; value: Id | undefined; tiles: readonly { value: Id; title?: string; body: ReactNode }[]; onChoose(id: Id): void; disabled?: boolean }) {
  const name = useId();
  return (
    <div className="q-tiles" role="radiogroup" aria-label={label}>
      {tiles.map((t) => (
        <label key={t.value} className="q-tile" title={t.title}>
          <input type="radio" name={name} checked={t.value === value} disabled={disabled} onChange={() => onChoose(t.value)} />
          {t.body}
        </label>
      ))}
    </div>
  );
}

// Accounts, each with what is left of it.
export function Accounts({ model, accounts, ...rest }: { model: Model; accounts: readonly Account[]; value: Id | undefined; onChoose(id: Id): void; disabled?: boolean }) {
  return (
    <Tiles
      label="Account"
      tiles={accounts.map((a) => {
        const l = leftOf(model, a);
        return {
          value: a.id,
          title: l.all,
          body: (
            <>
              <Who vendor={a.provider}>{a.name}</Who>
              <small data-is={l.is}>{l.text}</small>
            </>
          ),
        };
      })}
      {...rest}
    />
  );
}

// One account in Setup: what the engine read from its CLI, and its name and look, which the user can change.
import { useState } from 'react';
import type { Account, WindowCommandBody } from '../../shared/protocol';
import { COLORS, shortPath } from '../model';
import { Icon, Own } from './icons';

const COLOR_NAMES = Object.keys(COLORS) as Account['look']['color'][];
const ICON_NAMES: Account['look']['icon'][] = ['briefcase', 'person', 'star', 'circle'];

export function AccountSetup({ a, run }: { a: Account; run: (body: WindowCommandBody, done?: string) => Promise<unknown> }) {
  const [name, setName] = useState(a.name);
  const [look, setLook] = useState(a.look);
  const changed = name.trim() !== a.name || look.color !== a.look.color || look.icon !== a.look.icon;
  return (
    <form
      className="form acct"
      onSubmit={(e) => {
        e.preventDefault();
        void run({ type: 'rename_account', accountId: a.id, name: name.trim(), look }, `Saved as ${name.trim()}`);
      }}
    >
      <div className="w">
        <Own account={{ ...a, name: name.trim() || a.name, look }} full />
        <p className="note">
          {a.signedIn === false ? 'Not signed in' : (a.plan ?? 'Plan unknown')}
          <br />
          {a.models.length} {a.models.length === 1 ? 'model' : 'models'}
          {a.models.length ? `: ${a.models.map((m) => m.label).join(', ')}` : ''}
          {a.configDir && (
            <>
              <br />
              {shortPath(a.configDir)}
            </>
          )}
        </p>
      </div>
      <label className="w">
        Name
        <input required maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        Colour
        <select value={look.color} onChange={(e) => setLook({ ...look, color: e.target.value as Account['look']['color'] })}>
          {COLOR_NAMES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="icons">
        <legend>Icon</legend>
        {ICON_NAMES.map((i) => (
          <button key={i} type="button" className="mini" aria-label={i} aria-pressed={look.icon === i} onClick={() => setLook({ ...look, icon: i })}>
            <Icon name={i} />
          </button>
        ))}
      </fieldset>
      <div className="end">
        <button className="btn main" disabled={!changed || !name.trim()}>
          Save
        </button>
      </div>
    </form>
  );
}

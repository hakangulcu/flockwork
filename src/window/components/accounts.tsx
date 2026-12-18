// One account in Setup: what the engine read from its CLI, and its name and look, which the user can change.
import { useState } from 'react';
import { accountProblem, type Account, type WindowCommandBody } from '../../shared/protocol';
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
        <AccountStatus a={a} />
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

// What the engine found out about an account's CLI: installed, signed in, its version, where its folder is, and
// what to do when chats cannot run on it.
export function AccountStatus({ a }: { a: Account }) {
  const cli = a.provider === 'claude' ? 'claude' : 'agy';
  const problem = accountProblem(a);
  const folder = a.provider === 'claude' ? shortPath(a.configDir ?? '~/.claude') : 'agy keeps its own sign-in (~/.gemini)';
  const checking = a.installed === null && a.signedIn === null;
  return (
    <div className="note acst">
      {checking ? (
        <p>Checking {cli}…</p>
      ) : problem ? (
        <p className="err" role="status">
          <b>{problem.what[0]!.toUpperCase() + problem.what.slice(1)}.</b> {problem.fix}
        </p>
      ) : a.signedIn === null ? (
        <p role="status">
          <b>Could not check whether {cli} is signed in</b> (it failed or did not answer). Chats can still start; press
          Rescan to check again.
        </p>
      ) : (
        <p>
          Installed and signed in{a.plan ? `: ${a.plan}` : ''}
        </p>
      )}
      {a.installed && (
        <p>
          {cli} {a.cliVersion ?? 'version unknown'}
          {a.cliVersion && (a.testedVersion ? ', tested with this app' : ', not tested with this app: it may still work')}
        </p>
      )}
      {a.installed && (
        <p>
          {a.models.length} {a.models.length === 1 ? 'model' : 'models'}
          {a.models.length ? `: ${a.models.map((m) => m.label).join(', ')}` : ''}
        </p>
      )}
      <p>
        Folder: <code>{folder}</code>
      </p>
    </div>
  );
}

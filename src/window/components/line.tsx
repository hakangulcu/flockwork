// The lines of Settings: a sentence, and at its right what holds now, as a choice or a switch.
import { createContext, useContext, useId, useRef, useState, type ReactNode } from 'react';
import { hintOf } from '../calm/settings/hint';
import { NEXT } from '../state/pages';
import { useSession } from '../state/session';
import { LineName } from './choose';
import { Button, IconButton } from './parts';

// `setting`: what of the shared types it sets, for the test that none is forgotten. about: what it means as it is now; it
// opens behind the sign, and by itself once the user changes the setting. hint: the same in one line, which the new look
// always shows; null: none now. below: what belongs to it and needs the whole width.
export function Line({ setting, words, about, hint, below, error, children }: { setting?: string; words: ReactNode; about?: ReactNode; hint?: string | null; below?: ReactNode; error?: string | null; children?: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const changed = (e: React.SyntheticEvent) => (e.target as Element).closest('[role=switch],[role=menuitemradio],input') && !NEXT && setOpen(true);
  const says = NEXT ? hintOf(hint, about) : null;
  return (
    <div className="st" data-setting={setting} onClick={changed}>
      <div className="st-line">
        <p id={id}>{words}</p>
        {about && says !== about && <IconButton small type="button" icon="info" label={open ? 'Hide what this means' : 'What this means'} aria-expanded={open} aria-controls={id + 'a'} aria-describedby={id} onClick={() => setOpen(!open)} />}
        <div className="st-end">
          <LineName value={id}>{children}</LineName>
        </div>
      </div>
      {says && <p className="st-hint">{says}</p>}
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
      <div id={id + 'a'} hidden={!open} className="st-about">
        {about}
      </div>
      {below}
    </div>
  );
}

// The line that he looked for by its name (SettingsAt.line).
export const AskedFor = createContext<string | null>(null);

// Lines that are seldom used stand behind More, but one that is set to something always shows, and one that was asked for.
export function Seldom({ name, what, lines }: { name: string; what: string; lines: readonly { key: string; setting?: string; set: boolean; line: ReactNode }[] }) {
  const [open, setOpen] = useSession(`settings:more:${name}`, false);
  const shown = useRef(new Set<string>()); // since the page opened: a line does not go away under the pointer
  const asked = useContext(AskedFor);
  for (const l of lines) if (l.set || (l.setting && l.setting === asked)) shown.current.add(l.key);
  const hidden = lines.filter((l) => !shown.current.has(l.key));
  return (
    <>
      {lines.map((l) => (open || shown.current.has(l.key) ? <div key={l.key} className="st-part">{l.line}</div> : null))}
      {hidden.length > 0 && (
        <p className="st-more">
          <Button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Less' : 'More'}
          </Button>
          {!open && what}
        </p>
      )}
    </>
  );
}

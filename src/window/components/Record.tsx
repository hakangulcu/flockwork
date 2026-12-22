// A record of the work, as two files: of a task, a project or everything. The user chooses the time, what is in it, and the
// folder; the engine writes it there (engine/record.ts).
import { useEffect, useRef, useState } from 'react';
import type { Id, IsoTime, RecordApart, RecordOf, RecordResult } from '../../shared/protocol';
import { shortPath } from '../model';
import type { Run } from './chat';
import { Actions, Button, Check, Dialog, Field, Input, Select } from './parts';

type Span = 'today' | '7' | '30' | 'all' | 'own';
const midnight = (back = 0): Date => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - back);
  return d;
};
// from, until: days as the date fields give them, in the time of this Mac. The last day counts whole.
export function spanOf(span: Span, from = '', until = ''): { from: IsoTime | null; to: IsoTime | null } {
  if (span === 'all') return { from: null, to: null };
  if (span !== 'own') return { from: midnight(span === 'today' ? 0 : Number(span) - 1).toISOString(), to: null };
  const day = (text: string, after: number) => {
    const [y, m, d] = text.split('-').map(Number);
    return text ? new Date(y!, m! - 1, d! + after).toISOString() : null;
  };
  return { from: day(from, 0), to: day(until, 1) };
}

export function RecordDialog({ of, name, run, onClose }: { of: RecordOf; name: string; run: Run; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const bridge = window.orchestrator;
  const [span, setSpan] = useState<Span>('7');
  const [from, setFrom] = useState('');
  const [until, setUntil] = useState('');
  const [texts, setTexts] = useState(false);
  const [apart, setApart] = useState<RecordApart[]>([]);
  const [also, setAlso] = useState<readonly Id[]>([]);
  const [folder, setFolder] = useState('');
  const [synced, setSynced] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<RecordResult | null>(null);
  const looked = useRef(''); // the folder that `synced` is about
  const last = useRef(0); // of several looks only the last one counts
  const ask = (to: string | null, look = false) => run({ type: 'write_record', of, ...spanOf(span, from, until), texts, also: [...also], folder: to, look }, false) as Promise<RecordResult>;
  // What is left out here, and whether this folder is synced: known before anything is written.
  const look = async (to: string): Promise<string | null> => {
    const n = ++last.current;
    setError('');
    setSynced(null);
    try {
      const r = await ask(to || null, true);
      if (n !== last.current) return null;
      looked.current = to;
      setApart(r.apart);
      setSynced(r.synced);
      return r.synced;
    } catch (e) {
      if (n === last.current) setError(e instanceof Error ? e.message : String(e));
      return null;
    }
  };
  useEffect(() => {
    void look('');
    return () => void (last.current++);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const choose = async () => {
    const to = await bridge?.pickFolder('record');
    if (!to) return;
    setFolder(to);
    await look(to);
  };
  const write = async () => {
    setError('');
    setBusy(true);
    try {
      const to = folder.trim();
      if (looked.current !== to && (await look(to))) return; // nobody has read that line yet: the next press writes
      setDone(await ask(to));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  if (done)
    return (
      <Dialog key="done" ref={ref} title="The record is written" className="ask" onClose={onClose}>
        <p role="status">{done.orders ? `${done.orders.toLocaleString()} ${done.orders === 1 ? 'order is' : 'orders are'} in it.` : 'No order was given in that time, so it is empty.'} To read:</p>
        <p>
          <code title={done.files[0]}>{shortPath(done.files[0]!)}</code>
        </p>
        <p>For programs, a fact on each line:</p>
        <p>
          <code title={done.files[1]}>{shortPath(done.files[1]!)}</code>
        </p>
        <Actions end>
          <Button kind="filled" type="button" onClick={() => ref.current?.close()}>
            Done
          </Button>
        </Actions>
      </Dialog>
    );
  const days = span === 'own';
  return (
    <Dialog key="ask" ref={ref} title={`Record of ${name}`} className="ask" onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void write();
        }}
      >
        <p className="note w">Who gave which work to whom, when, on which account and model, how long it took, its tokens and what came of it. Two files in a folder you choose; the app itself sends them nowhere.</p>
        <Field className="w">
          Orders given
          <Select value={span} onChange={(e) => setSpan(e.target.value as Span)}>
            <option value="today">Today</option>
            <option value="7">In the last 7 days</option>
            <option value="30">In the last 30 days</option>
            <option value="all">At any time</option>
            <option value="own">Between two days</option>
          </Select>
        </Field>
        {days && (
          <>
            <Field>
              First day
              <Input type="date" max={until || undefined} value={from} onChange={(e) => setFrom(e.target.value)} />
            </Field>
            <Field>
              Last day
              <Input type="date" min={from || undefined} value={until} onChange={(e) => setUntil(e.target.value)} />
            </Field>
          </>
        )}
        <div className="w">
          <Check checked={texts} onChange={(e) => setTexts(e.target.checked)}>
            With the texts
            <small>Messages, answers, commands and file paths. Without them: names, times, counts and tokens. What looks like a password or a key is taken out, but no app knows them all: read it before you give it to someone.</small>
          </Check>
        </div>
        {apart.map((a) => (
          <div key={a.id} className="w">
            <Check checked={also.includes(a.id)} onChange={(e) => setAlso(e.target.checked ? [...also, a.id] : also.filter((x) => x !== a.id))}>
              Also {a.name}
              <small>{a.what === 'account' ? 'This account is kept separate, so what it has or had a part in is left out unless you choose it.' : 'You removed this project, so its work is left out unless you choose it.'}</small>
            </Check>
          </div>
        ))}
        {bridge ? (
          <div className="w">
            <div className="says">
              {folder ? (
                <>
                  Goes into <code title={folder}>{shortPath(folder)}</code>{' '}
                </>
              ) : (
                'Where should it go? '
              )}
              <Button type="button" disabled={busy} onClick={() => void choose()}>
                {folder ? 'Change' : 'Choose a folder…'}
              </Button>
            </div>
          </div>
        ) : (
          <Field className="w">
            Folder
            <Input required placeholder="/Users/you/Documents" value={folder} onChange={(e) => setFolder(e.target.value)} onBlur={() => void look(folder.trim())} />
          </Field>
        )}
        {synced && (
          <p className="note w" role="status">
            This folder is synced by {synced}: the record will be uploaded there.
          </p>
        )}
        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
        <Actions end className="w">
          <Button type="button" onClick={() => ref.current?.close()}>
            Cancel
          </Button>
          <Button kind="filled" disabled={busy || !folder.trim() || (days && !from && !until)}>
            {busy ? 'Writing…' : 'Write the record'}
          </Button>
        </Actions>
      </form>
    </Dialog>
  );
}

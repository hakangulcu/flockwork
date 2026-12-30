// Cmd+K: one field that finds any chat, agent, task and project by its name, what the app can do, and what was said or done in
// any chat. Enter opens it at the right of the page that shows, Cmd+Enter shows it lit on its map.
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ChatSearch, FoundPlace, Id } from '../../../shared/protocol';
import { nameOf } from '../../../shared/says';
import { Dialog } from '../../components/parts';
import { Icon } from '../../components/icons';
import { markedNow } from '../../components/AskWho';
import { literal } from '../../literal';
import { ago, type Model } from '../../model';
import { resolvePaletteSelection, stepPaletteSelection, type PaletteAction, type PaletteContext } from '../../palette';
import { toolName } from '../../rows';
import type { Thing } from '../../side/thing';
import type { Connection } from '../../state/client';
import { Sign, type Vendor } from '../parts';
import { TITLES, allOf, find, marksOf, wordsIn, type Found, type GroupIs } from './found';
import './find.css';

const TYPING_MS = 120;
const AGAIN_MS = 1_000; // while the engine still reads chats
const SAID = 4; // places under the names; all of them on a page of their own

interface Line {
  id: string;
  does: string; // what Enter does, for the foot
  onMap?: () => void;
  run(): void;
  stays?: true; // it changes what shows here, and shuts nothing
}

export function Find({ first, conn, onDo, onOpen, onMap, onPlace, onClose, ...ctx }: PaletteContext & {
  first: string | null; // what to look for in all chats at first; null: names, and nothing is typed yet
  conn: Connection;
  onDo(action: PaletteAction): void;
  onOpen(t: Thing): void;
  onMap(t: Thing): void;
  onPlace(chatId: Id, seq: number | undefined, typed: string): void;
  onClose(): void;
}) {
  const { model } = ctx;
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [typed, setTyped] = useState(first ?? '');
  const [said, setSaid] = useState(first !== null); // only what was said, all of it
  const [whole, setWhole] = useState<ReadonlySet<GroupIs>>(new Set());
  const [picked, setPicked] = useState<string | null>(null);
  const got = useSaid(conn, typed, said);
  const [marked] = useState(first === null ? markedNow : null); // as he opened it: words of a line of a chat

  // What there is as it was at the last key: a line never moves while he reads. The first key after a change looks again.
  const now = useRef(ctx);
  now.current = ctx;
  const kept = useRef<{ model: Model; all: Found[] } | null>(null);
  const groups = useMemo(() => {
    if (said) return [];
    if (kept.current?.model !== now.current.model) kept.current = { model: now.current.model, all: allOf(now.current) };
    return find(kept.current.all, typed, whole);
  }, [typed, said, whole]);

  const words = wordsIn(typed);
  const places = (got.found?.chats ?? []).flatMap((x) => {
    const c = model.chat(x.chatId) ?? model.leftChat(x.chatId); // not one on its way out
    return c ? [{ c, places: x.places }] : [];
  });
  // Under the names the best place of each chat, and then its next ones.
  const few = said ? [] : places.flatMap(({ c, places: of }) => of.map((p, i) => ({ c, p, i }))).sort((a, b) => a.i - b.i).slice(0, SAID);
  const count = places.reduce((n, x) => n + x.places.length, 0);

  const nowhere = !groups.length && got.typed === typed && !!got.found && !got.found.unread && !places.length;
  const lines: Line[] = [];
  const add = (line: Line) => (lines.push(line), line.id);
  const lineOf = (x: Found): Line => ({
    id: x.id,
    does: x.kind === 'do' && x.action?.type !== 'settings' ? 'Run' : 'Open',
    onMap: x.thing && (() => onMap(x.thing!)),
    run: () => (x.thing ? onOpen(x.thing) : x.left ? onPlace(x.left, undefined, typed) : x.action?.type === 'search_chats' ? turn() : x.action && onDo(x.action)),
  });
  const placeOf = (id: Id, p: FoundPlace): Line => ({ id: `said ${id}:${p.seq}`, does: 'Open at this line', run: () => onPlace(id, p.seq, typed) });
  const turn = () => {
    setSaid(true);
    setPicked(null);
  };

  const row = (line: Line, inside: ReactNode, kind: string, is?: string | null) => {
    add(line);
    return (
      <button
        key={line.id}
        id={`cf-${line.id}`}
        type="button"
        role="option"
        tabIndex={-1}
        className="cf-row"
        data-line={line.id}
        data-kind={kind}
        data-is={is ?? undefined}
        onMouseMove={() => line.id !== picked && setPicked(line.id)}
        onMouseDown={(e) => e.preventDefault()} // the field keeps the keys
        onClick={(e) => go(line, e.metaKey)}
      >
        {inside}
      </button>
    );
  };
  const go = (line: Line | undefined, map = false) => {
    if (!line) return;
    if (line.stays) return line.run();
    dialog.current?.close();
    (map && line.onMap ? line.onMap : line.run)();
  };

  const body = (
    <>
      {!said && marked && !typed.trim() && row({ id: 'who heard', does: 'Ask', run: marked.ask }, <span className="cf-more">Who heard “{literal(cut(marked.text))}”?</span>, 'do')}
      {groups.map((g) => (
        <section key={g.is} role="group" aria-label={TITLES[g.is]}>
          <h3 data-is={g.is}>{TITLES[g.is]}</h3>
          {g.rows.map((x) => row(lineOf(x), <Named x={x} words={words} now={model.now} />, x.kind, x.is))}
          {g.more > 0 && row({ id: `more ${g.is}`, does: 'Show them', stays: true, run: () => (setWhole(new Set([...whole, g.is])), setPicked(g.rows.at(-1)!.id)) }, <span className="cf-more">{g.more} more</span>, 'more')}
        </section>
      ))}
      {!said && words.length > 0 && !groups.length && <p className="cf-none">Nothing is called “{typed.trim()}”{nowhere ? ', and no chat said it' : ''}.</p>}
      {!said && words.length > 0 && !nowhere && (
        <section role="group" aria-label="Said in the chats">
          <h3>Said in the chats</h3>
          {few.map(({ c, p }) => row(placeOf(c.id, p), <Place model={model} c={c} p={p} named />, 'said'))}
          {row({ id: 'said all', does: 'Search', stays: true, run: turn }, <span className="cf-more">{few.length ? (count > few.length || got.found?.more ? `All ${got.found?.more ? '' : `${count} `}places with “${typed.trim()}”` : 'Search only in what was said') : `Search in all chats: “${typed.trim()}”`}</span>, 'more')}
        </section>
      )}
      {said &&
        places.map(({ c, places: of }) => (
          <section key={c.id} role="group" aria-label={nameOf(c)}>
            <h3 className="cf-chat">
              <Sign vendor={vendorOf(model, c.id)} />
              <b>{nameOf(c)}</b>
              {[model.project(c.projectId)?.name ?? c.cwd.split('/').at(-1), c.closedAt || c.leftAt ? 'closed' : ''].filter(Boolean).join(', ')}
            </h3>
            {of.map((p) => row(placeOf(c.id, p), <Place model={model} c={c} p={p} />, 'said'))}
          </section>
        ))}
    </>
  );
  const at = lines[resolvePaletteSelection(lines, picked)];
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    if (at && at.id === lines[0]?.id) el.scrollTop = 0; // with its title
    else el.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [at?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Which line has the keys is put on after all are known.
  useLayoutEffect(() => {
    for (const el of list.current?.querySelectorAll<HTMLElement>('.cf-row') ?? []) el.setAttribute('aria-selected', String(el.dataset.line === at?.id));
  });

  return (
    <Dialog
      ref={dialog}
      onClose={onClose}
      className="cf"
      aria-label={said ? 'Search in all chats' : 'Find'}
      onMouseDown={(e) => e.target === dialog.current && dialog.current.close()}
    >
      <div className="cf-field">
        {said && (
          <button type="button" className="cf-back" title="Back to names (Backspace in an empty field)" onClick={() => setSaid(false)}>
            Said in the chats
            <Icon name="close" />
          </button>
        )}
        <input
          type="text"
          autoFocus
          role="combobox"
          aria-expanded={lines.length > 0}
          aria-controls="cf-list"
          aria-activedescendant={at && `cf-${at.id}`}
          aria-label={said ? 'Search in all chats' : 'Find a chat, an agent, a branch, or a word'}
          placeholder={said ? 'Words, or “a phrase”' : 'Find a chat, an agent, a branch, or a word'}
          autoComplete="off"
          spellCheck={false}
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            setPicked(null);
            setWhole(new Set());
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Escape') {
              e.stopPropagation();
              dialog.current?.close();
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setPicked(stepPaletteSelection(lines, at?.id ?? null, e.key === 'ArrowDown' ? 1 : -1));
            else if (e.key === 'Enter') go(got.typed !== typed && at?.id.startsWith('said ') && !at.stays ? undefined : at, e.metaKey); // not a place of what was typed before
            else if (e.key === 'Backspace' && said && !typed) setSaid(false);
            else return;
            e.preventDefault();
          }}
        />
      </div>
      <div className="cf-list" id="cf-list" role="listbox" aria-label="Results" ref={list}>
        {body}
        {said && !places.length && <p className="cf-none">{sayNone(typed, got)}</p>}
      </div>
      <footer className="cf-foot">
        {at && (
          <>
            <span><kbd>↩</kbd> {at.does}</span>
            {at.onMap && <span><kbd>⌘↩</kbd> Show on its map</span>}
          </>
        )}
        <span role="status">{status(typed, got, said ? count : 0)}</span>
      </footer>
    </Dialog>
  );
}

/* ---------- a line ---------- */

const vendorOf = (model: Model, id: Id): Vendor => {
  const c = model.named(id);
  const a = c && model.accountOf(c);
  return a && 'provider' in a ? a.provider : null;
};

export function Marked({ text, marks }: { text: string; marks: readonly [number, number][] }) {
  return (
    <>
      {marks.map(([from, to], i) => (
        <Fragment key={from}>
          {text.slice(marks[i - 1]?.[1] ?? 0, from)}
          <mark>{text.slice(from, to)}</mark>
        </Fragment>
      ))}
      {text.slice(marks.at(-1)?.[1] ?? 0)}
    </>
  );
}

const when = (at: string, now: number) => (ago(at, now) === 'now' ? 'now' : ago(at, now));

function Named({ x, words, now }: { x: Found; words: readonly string[]; now: number }) {
  const name = (
    <b>
      <Marked text={x.name} marks={marksOf(x.name, words)} />
    </b>
  );
  if (x.kind === 'chat' || x.kind === 'agent') {
    const says = x.says();
    return (
      <>
        <span className="cf-lead">{x.kind === 'chat' ? <Sign vendor={x.vendor} size={15} /> : <i className="cf-dot" data-vendor={x.vendor ?? undefined} data-is={x.is} />}</span>
        <span className="cf-main">
          {name}
          {says && <span className="cf-says">{says}</span>}
        </span>
        <span className="cf-end">
          {x.where}
          {x.at && <time dateTime={x.at}>{when(x.at, now)}</time>}
        </span>
      </>
    );
  }
  return (
    <>
      <span className="cf-lead">{x.kind === 'task' ? <Icon name="branch" /> : null}</span>
      <span className="cf-main one">
        {name}
        <span className="cf-says">{x.says()}</span>
      </span>
      <span className="cf-end">{x.keys && <kbd>{x.keys}</kbd>}</span>
    </>
  );
}

function Place({ model, c, p, named }: { model: Model; c: { id: Id; name: string }; p: FoundPlace; named?: boolean }) {
  const by = p.from === 'user' ? 'You' : p.from === 'app' ? 'The app' : p.from === c.id ? nameOf(c) : model.named(p.from) ? nameOf(model.named(p.from)!) : 'Another chat';
  const own = p.from === c.id;
  // Under the name of its chat that name is not said again.
  const did = p.tool === 'shell' ? `${by} ran a command` : own && !named ? (p.tool ? toolName(p.tool) : '') : p.tool ? `${by}, ${toolName(p.tool)}` : by;
  return (
    <>
      <span className="cf-lead">{named && <Sign vendor={vendorOf(model, c.id)} size={15} />}</span>
      <span className="cf-main">
        <span className="cf-text">
          <Marked text={p.text} marks={p.marks} />
        </span>
        {did && <span className="cf-says">{named && !own ? `${did} in ${nameOf(c)}` : did}</span>}
      </span>
      <span className="cf-end">
        <time dateTime={p.at}>{when(p.at, model.now)}</time>
      </span>
    </>
  );
}

/* ---------- what was said ---------- */

interface Got {
  typed: string;
  found?: ChatSearch;
  error?: string;
}

function useSaid(conn: Connection, typed: string, only: boolean): Got {
  const [got, setGot] = useState<Got>({ typed: '' });
  const asked = useRef(false);
  useEffect(() => {
    if (!typed.trim() || (!only && !LONG.test(typed))) return setGot({ typed });
    let gone = false;
    let timer: ReturnType<typeof setTimeout>;
    const look = () =>
      conn.send({ type: 'search_chats', text: typed }).then(
        (data) => {
          if (gone) return;
          const found = data as ChatSearch;
          setGot({ typed, found });
          if (found.unread) timer = setTimeout(look, AGAIN_MS);
        },
        (e: unknown) => gone || setGot({ typed, error: e instanceof Error ? e.message : String(e) }),
      );
    timer = setTimeout(look, asked.current ? TYPING_MS : 0);
    asked.current = true;
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [conn, typed, only]);
  return got;
}

const cut = (text: string, most = 40) => (text.length > most ? `${text.slice(0, most).trimEnd()}…` : text);
const LONG = /[^\s"“”]{3}/; // the engine looks for words of three letters and more

function sayNone(typed: string, got: Got): string {
  if (!typed.trim()) return 'An order, an answer, a command or the name of a file. Closed chats are searched too.';
  if (got.error) return got.error;
  if (got.typed !== typed || !got.found) return 'Searching…';
  if (!LONG.test(typed)) return 'Type at least three letters of a word.';
  return got.found.unread ? 'Not found so far.' : `Nothing found for “${typed.trim()}”.`; // the foot says how many are still being read
}

function status(typed: string, got: Got, count: number): string {
  if (!typed.trim() || !got.found) return '';
  const unread = got.found.unread;
  return [count ? (got.found.more ? 'Only the best matches show. Type more to narrow them' : `${count} ${count === 1 ? 'place' : 'places'}`) : '', unread ? `${unread} ${unread === 1 ? 'chat is' : 'chats are'} still being read` : ''].filter(Boolean).join('. ');
}

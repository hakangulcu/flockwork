// Finds a place in any chat by what was said or done there. Each result is a sentence; it opens its chat at that line.
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ChatSearch, FoundPlace, Id } from '../../shared/protocol';
import { canFind, someLeftOut, wordsOf } from '../../shared/search';
import { Model, ago } from '../model';
import { resolvePaletteSelection, stepPaletteSelection } from '../palette';
import { toolName } from '../rows';
import type { Connection } from '../state/client';
import { AccountIcon, Dialog, Input } from './parts';

const TYPING_MS = 120;
const AGAIN_MS = 1_000; // while the engine still reads chats
const LONG_MS = 600; // it found nothing in the newest chats

export function SearchChats({ model, conn, first, onOpen, onClose }: {
  model: Model;
  conn: Connection;
  first: string; // what to look for at first
  onOpen(chatId: Id, seq: number, typed: string): void;
  onClose(): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [typed, setTyped] = useState(first);
  const [got, setGot] = useState<{ typed: string; found?: ChatSearch; error?: string } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (!typed.trim()) return setGot(null);
    let gone = false;
    let timer: ReturnType<typeof setTimeout>;
    setSlow(false);
    const long = setTimeout(() => setSlow(true), LONG_MS);
    const look = () =>
      conn.send({ type: 'search_chats', text: typed }).then(
        (data) => {
          if (gone) return;
          const found = data as ChatSearch;
          setGot({ typed, found });
          if (found.unread) timer = setTimeout(look, AGAIN_MS);
        },
        (e: unknown) => !gone && setGot({ typed, error: e instanceof Error ? e.message : String(e) }),
      );
    timer = setTimeout(look, got ? TYPING_MS : 0);
    return () => {
      gone = true;
      clearTimeout(timer);
      clearTimeout(long);
    };
  }, [conn, typed]); // eslint-disable-line react-hooks/exhaustive-deps

  // Not the chats that are on their way out.
  const chats = (got?.found?.chats ?? []).flatMap((x) => {
    const chat = model.chat(x.chatId) ?? model.leftChat(x.chatId);
    return chat ? [{ chat, places: x.places.map((p) => ({ ...p, id: `${x.chatId}:${p.seq}` })) }] : [];
  });
  const rows = chats.flatMap((x) => x.places.map((p) => ({ id: p.id, chatId: x.chat.id, seq: p.seq })));
  const at = rows[resolvePaletteSelection(rows, picked)];
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [at?.id]);
  const open = (row: (typeof rows)[number] | undefined) => {
    if (!row) return;
    ref.current?.close();
    onOpen(row.chatId, row.seq, typed);
  };

  const who = (p: FoundPlace) => {
    const name = p.from === 'user' ? 'You' : p.from === 'app' ? 'The app' : (model.named(p.from)?.name ?? 'Another chat');
    return p.tool === 'shell' ? `${name} ran a command` : p.tool ? `${name} · ${toolName(p.tool)}` : name;
  };
  const say = () => {
    const found = got?.found;
    if (!typed.trim()) return 'An order, an answer, a command or the name of a file.';
    if (got?.error) return got.error;
    if (!found || got.typed !== typed) return slow ? 'Still looking in older chats…' : 'Searching…';
    const reads = found.unread ? ` ${found.unread} ${found.unread === 1 ? 'chat is' : 'chats are'} still being read.` : '';
    const words = someLeftOut(typed) ? ' Only the first 12 words count.' : '';
    if (chats.length) return `${found.more ? 'These are the best and newest. Add a word to find the others.' : `${rows.length} ${rows.length === 1 ? 'place' : 'places'}.`}${words}${reads}`;
    if (!canFind(wordsOf(typed))) return 'Type at least three letters of a word.';
    if (found.more) return `Nothing so far. Add a word to look further.${words}${reads}`;
    return `No chat has ${words ? 'these words' : `“${typed.trim()}”`} in one message.${words}${reads}`;
  };

  return (
    <Dialog
      ref={ref}
      onClose={onClose}
      className="pal"
      aria-label="Search in all chats"
      onMouseDown={(e) => {
        if (e.target === ref.current) ref.current.close();
      }}
    >
      <div className="pal-in">
        <Input
          type="text"
          autoFocus
          role="combobox"
          aria-expanded={rows.length > 0}
          aria-controls="found-list"
          aria-activedescendant={at && `found-${at.id}`}
          aria-label="Search in all chats"
          placeholder="Search in all chats: words, or “a phrase”"
          autoComplete="off"
          spellCheck={false}
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            setPicked(null);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Escape') {
              e.stopPropagation();
              ref.current?.close();
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setPicked(stepPaletteSelection(rows, at?.id ?? null, e.key === 'ArrowDown' ? 1 : -1));
            else if (e.key === 'Enter') open(got?.typed === typed ? at : undefined); // not a result of what was typed before
            else return;
            e.preventDefault();
          }}
        />
      </div>
      <div className="pal-list" id="found-list" role="listbox" aria-label="Results" ref={list}>
        {chats.map(({ chat, places }) => (
          <div key={chat.id} role="group" aria-label={chat.name}>
            <p className="pal-group">
              <AccountIcon account={model.account(chat.accountId)} />
              <b>{chat.name}</b>
              <span>{[model.project(chat.projectId)?.name ?? chat.cwd.split('/').at(-1), model.account(chat.accountId).name, chat.closedAt || chat.leftAt ? 'closed' : ''].filter(Boolean).join(' · ')}</span>
            </p>
            {places.map((p) => (
              <button
                key={p.id}
                id={`found-${p.id}`}
                type="button"
                tabIndex={-1}
                className="pal-row found"
                role="option"
                aria-selected={p.id === at?.id}
                onMouseMove={() => p.id !== at?.id && setPicked(p.id)}
                onMouseDown={(e) => e.preventDefault()} // the text field keeps the keys
                onClick={() => open({ id: p.id, chatId: chat.id, seq: p.seq })}
              >
                <span className="pal-lead">
                  <small>{ago(p.at, model.now)}</small>
                </span>
                <span className="pal-main">
                  <span>
                    {p.marks.map(([from, to], i) => (
                      <Fragment key={from}>
                        {p.text.slice(p.marks[i - 1]?.[1] ?? 0, from)}
                        <mark>{p.text.slice(from, to)}</mark>
                      </Fragment>
                    ))}
                    {p.text.slice(p.marks.at(-1)?.[1] ?? 0)}
                  </span>
                  <small>{who(p)}</small>
                </span>
              </button>
            ))}
          </div>
        ))}
      </div>
      <p className="note pal-empty" role="status">
        {say()}
      </p>
    </Dialog>
  );
}

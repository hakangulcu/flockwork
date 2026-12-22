// All that two chats wrote each other, the newest letter on top: its subject, two lines of it, and all of it with one press. From
// each a way to the line of the chat where it came in.
import { useContext, useEffect, useState } from 'react';
import type { Id, Message } from '../../shared/protocol';
import { nameOf } from '../../shared/says';
import { Row, clockOf } from '../calm/parts';
import { useUnfolded } from '../components/chat';
import { Markdown } from '../components/Markdown';
import { gist } from '../exchanges';
import { preview } from '../markdown';
import type { Model } from '../model';
import { LoadLines } from '../state/transcript';
import { countOf, lettersOf, lineOf } from './letters';
import { Body, Foot, Frame, Go, Named, type SideProps } from './parts';
import { short } from './AgentSide';
import type { Thing } from './thing';

const FIRST = 40;

export function TalkSide({ s, thing }: { s: SideProps; thing: Extract<Thing, { kind: 'talk' }> }) {
  const { model } = s;
  const [a, b] = [model.named(thing.a)!, model.named(thing.b)!];
  const letters = lettersOf(model, a.id, b.id);
  const all = countOf(model, a.id, b.id, letters.length);
  const [shown, setShown] = useState(FIRST);
  // The older ones are read page by page, of all chats, until some of these two came or there are none left.
  const [wants, setWants] = useState<number | null>(null); // how many there were when he asked
  const more = model.app.messagesHidden > 0 && all > letters.length;
  const hidden = model.app.messagesHidden;
  useEffect(() => {
    if (wants === null) return;
    if (!more || letters.length > wants) return setWants(null);
    let gone = false;
    s.onOlder().catch(() => !gone && setWants(null));
    return () => void (gone = true);
  }, [wants, hidden, more, letters.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const first = letters.at(-1);
  const boss = [a, b].map((c) => c.parentId ?? c.startedBy?.chatId);
  const up = boss[0] && boss[0] === boss[1] ? model.named(boss[0]) : undefined;
  const says = [all === 1 ? '1 letter' : `${all} letters`, first && all === letters.length && all > 1 && `since ${dayOf(first.at, model.now)}${clockOf(first.at)}`].filter(Boolean).join(' ');
  return (
    <Frame
      s={s}
      thing={thing}
      name={`${nameOf(a)} and ${nameOf(b)}`}
      who={
        <span className="s-two">
          <Named model={model} c={a} onGo={s.onGo} />
          <Named model={model} c={b} onGo={s.onGo} />
        </span>
      }
      about={<p className="s-words">{[says, up && `both work for ${nameOf(up)}`].filter(Boolean).join(' · ')}</p>}
    >
      <Body thing={thing}>
        {letters.slice(0, shown).map((m, i) => {
          const day = dayOf(m.at, model.now);
          return (
            <div key={m.id}>
              {day !== (i ? dayOf(letters[i - 1]!.at, model.now) : '') && <h3>{day.trim() || 'Today'}</h3>}
              <Letter model={model} m={m} newest={i === 0} onGo={s.onGo} />
            </div>
          );
        })}
        {!letters.length && <p className="s-none">{all ? 'Their letters are older than what is loaded.' : 'They have not written to each other yet.'}</p>}
        {(letters.length > shown || more) && (
          <button
            className="s-link s-more"
            disabled={wants !== null}
            onClick={() => {
              setShown((n) => n + FIRST);
              if (letters.length <= shown + FIRST && more) setWants(letters.length);
            }}
          >
            {wants !== null ? 'Reading older letters…' : `${all - Math.min(shown, letters.length)} older`}
          </button>
        )}
      </Body>
      <Foot
        to={
          <>
            {[a, b].map((c) => model.chat(c.id) && <Go key={c.id} onClick={() => s.onGo({ kind: 'chat', id: c.id })}>Open {short(nameOf(c))}</Go>)}
          </>
        }
      >
        To write, open one of them.
      </Foot>
    </Frame>
  );
}

// "" for today, else "Yesterday, " or "12 Dec, ".
function dayOf(at: string, now: number): string {
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000);
  return days <= 0 ? '' : days === 1 ? 'Yesterday ' : `${new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} `;
}

function Letter({ model, m, newest, onGo }: { model: Model; m: Message; newest: boolean; onGo(t: Thing): void }) {
  const { read } = useContext(LoadLines);
  const [open, setOpen] = useUnfolded(`letter ${m.id}`);
  const [way, setWay] = useState<'' | 'looks' | 'none'>('');
  const from = model.named(m.from as Id);
  const to = model.chat(m.to);
  const head = gist(m);
  const body = m.text.trim();
  const rest = preview(body);
  const all = rest === head ? '' : rest; // the subject says it all
  const long = body.length > 170 || body.includes('\n');
  const go = () => {
    if (!to || way === 'looks') return;
    setWay('looks');
    lineOf(m, model.transcripts[to.id] ?? [], (of) => read(to.id, of)).then(
      (seq) => (seq === null ? setWay('none') : (setWay(''), onGo({ kind: 'chat', id: to.id, seq }))),
      () => setWay('none'),
    );
  };
  return (
    <Row at={m.at} by={from && <Named model={model} c={from} />} plain>
      <button className="s-letter" aria-expanded={long ? open : undefined} disabled={!long} onClick={() => setOpen(!open)}>
        <b>{head}</b>
        {!open && all && <span className="s-gist" style={{ WebkitLineClamp: newest ? 6 : 2 }}>{all}</span>}
      </button>
      {open && <Markdown text={body} />}
      {m.status === 'failed' && <p className="s-bad">It did not arrive{m.statusReason ? `: ${m.statusReason}` : '.'}</p>}
      {m.status === 'queued' && <p className="s-none">Not read yet: it waits until {to ? nameOf(to) : 'the chat'} is free.</p>}
      {to && m.status !== 'failed' && m.status !== 'queued' && (
        <p className="s-line">
          <button className="s-link" onClick={go}>
            In the chat of {nameOf(to)}
          </button>
          {way === 'looks' && ' Looking for it…'}
          {way === 'none' && ' Its line was not found there.'}
        </p>
      )}
    </Row>
  );
}

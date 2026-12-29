// All that two chats wrote each other, the newest letter on top: its subject, two lines of it, and all of it with one press. From
// each a way to the line of the chat where it came in.
import { useContext, useEffect, useState } from 'react';
import type { Id, Message } from '../../shared/protocol';
import { nameOf } from '../../shared/says';
import { agentThatRan } from '../../shared/trail';
import { Sign, Time } from '../calm/parts';
import { AskWho } from '../components/AskWho';
import { useUnfolded } from '../components/chat';
import { Markdown } from '../components/Markdown';
import { gist } from '../exchanges';
import { preview } from '../markdown';
import type { Model } from '../model';
import { LoadLines } from '../state/transcript';
import { countOf, lettersOf, lineOf } from './letters';
import { Body, Foot, Frame, Go, Named, Words, vendorOf, type SideProps } from './parts';
import { goTo } from './AgentSide';
import { dayOf, whenAt } from './around';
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
  // Who heard words of a letter: asked with the line of the chat where it came in.
  const { read } = useContext(LoadLines);
  const [asks, setAsks] = useState<{ id: string; is: 'looks' | 'none' } | null>(null);
  const textOf = (id: string) => {
    const m = letters.find((x) => x.id === id);
    return m && m.status !== 'queued' && m.status !== 'failed' && model.named(m.to) ? [m.summary, m.text].filter(Boolean).join('\n') : null;
  };
  const ask = (id: string, text: string) => {
    const m = letters.find((x) => x.id === id)!;
    setAsks({ id, is: 'looks' });
    lineOf(m, model.transcripts[m.to] ?? [], (of) => read(m.to, of)).then(
      (seq) => (seq === null ? setAsks({ id, is: 'none' }) : (setAsks(null), s.onGo({ kind: 'heard', of: { chatId: m.to, seq, text } }))),
      () => setAsks({ id, is: 'none' }),
    );
  };
  const first = letters.at(-1);
  const boss = [a, b].map((c) => c.parentId ?? c.startedBy?.chatId);
  const up = boss[0] && boss[0] === boss[1] ? model.named(boss[0]) : undefined;
  const says = [all === 1 ? '1 message' : `${all} messages`, first && all === letters.length && all > 1 && `since ${whenAt(first.at, model.now)}`].filter(Boolean).join(' ');
  return (
    <Frame
      s={s}
      thing={thing}
      name={`${nameOf(a)} and ${nameOf(b)}`}
      who={
        <span className="c-who">
          {[...new Set([a, b].map((c) => vendorOf(model, c)))].map((v) => (
            <Sign key={v ?? ''} vendor={v} />
          ))}
          Talk between two chats
        </span>
      }
      about={<Words words={[{ key: 'n', text: says }, ...(up ? [{ key: 'up', text: `both work for ${nameOf(up)}`, ...(model.chat(up.id) && { to: { kind: 'chat' as const, id: up.id } }) }] : [])]} onGo={s.onGo} />}
    >
      <AskWho textOf={textOf} onAsk={ask}>
        <Body thing={thing}>
          {letters.slice(0, shown).map((m, i) => {
            const day = dayOf(m.at, model.now);
            return (
              <div key={m.id}>
                {day !== (i ? dayOf(letters[i - 1]!.at, model.now) : '') && <h3 className="s-day">{day || 'today'}</h3>}
                <Letter model={model} m={m} newest={i === 0} right={m.from === b.id} asks={asks?.id === m.id ? asks.is : ''} onGo={s.onGo} />
              </div>
            );
          })}
          {!letters.length && <p className="s-none">{all ? 'Their messages are older than what is loaded.' : 'They have not written to each other yet.'}</p>}
          {(letters.length > shown || more) && (
            <button
              className="s-link s-more"
              disabled={wants !== null}
              onClick={() => {
                setShown((n) => n + FIRST);
                if (letters.length <= shown + FIRST && more) setWants(letters.length);
              }}
            >
              {wants !== null ? 'Reading older messages…' : `${all - Math.min(shown, letters.length)} older`}
            </button>
          )}
        </Body>
      </AskWho>
      <Foot
        to={
          <>
            {[a, b].map((c) => model.chat(c.id) && <Go key={c.id} onClick={() => s.onGo({ kind: 'chat', id: c.id })}>{goTo(c)}</Go>)}
          </>
        }
      />
    </Frame>
  );
}

function Letter({ model, m, newest, right, asks, onGo }: { model: Model; m: Message; newest: boolean; right: boolean; asks: '' | 'looks' | 'none'; onGo(t: Thing): void }) {
  const { read } = useContext(LoadLines);
  const [open, setOpen] = useUnfolded(`letter ${m.id}`);
  const [way, setWay] = useState<'' | 'looks' | 'none'>('');
  const from = model.named(m.from as Id);
  const to = model.chat(m.to);
  const head = gist(m, model.app.messages);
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
    <article className={`s-lt${right ? ' b' : ''}${newest ? ' first' : ''}`} data-key={m.id}>
      <header>
        {from && <Named model={model} c={from} />}
        <Time at={m.at} />
      </header>
      <button className="s-letter" aria-expanded={long ? open : undefined} disabled={!long} onClick={() => setOpen(!open)}>
        <b data-said>{head}</b>
        {agentThatRan(m) && <span className="s-line">{m.reason}</span>}
        {!open && all && <span className="s-gist" data-said style={{ WebkitLineClamp: newest ? 6 : 2 }}>{all}</span>}
      </button>
      {open && <Markdown text={body} />}
      {m.status === 'failed' && <p className="s-bad">It did not arrive{m.statusReason ? `: ${m.statusReason}` : '.'}</p>}
      {m.status === 'queued' && <p className="s-none">Not read yet: it waits until {to ? nameOf(to) : 'the chat'} is free.</p>}
      {to && m.status !== 'failed' && m.status !== 'queued' && (
        <p className="s-line way">
          <button className="s-link" onClick={go}>
            Show it in {nameOf(to)}
          </button>
          {(way || asks) === 'looks' && ' Looking for it…'}
          {(way || asks) === 'none' && ' Its line was not found there.'}
        </p>
      )}
    </article>
  );
}

// Who heard a sentence, beside the map: the map says who and by which way, this says with which words, in which files, and has the one
// field to correct it. Nothing goes out without a press on a button that says to how many, and when.
import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';
import type { HeardChat, HeardWork, Id, WhoHeard } from '../../shared/protocol';
import { correctionLine } from '../../shared/correction';
import { nameIn, nameOf as ownName } from '../../shared/says';
import { Sign, clockOf, whenOf } from '../calm/parts';
import { RequestButton } from '../components/AllowButton';
import { IconButton } from '../components/parts';
import { Splitter } from '../components/Splitter';
import { DID, agentsOf, around, buttonWords, canTell, filesOf, isTicked, isWoken, leftOut, lineOf, planOf, sumOf, toldOf, toldWords, whyWords } from '../heard';
import { literal } from '../literal';
import type { Model } from '../model';
import { fresh, sameOf, type HeardNow, type Question } from '../state/heard';
import { vendorOf, type SideProps } from './parts';
import { keepTop, topIn } from './places';
import type { Thing } from './thing';
import './heard.css';

// What the App knows for it.
export interface HeardProps {
  now: HeardNow;
  onPoint(id: Id | null): void; // its way stands out on the map
  isOlder(id: Id): boolean; // it stands there behind "older chats"
  ready: ReadonlyMap<Id, string>; // tasks whose branch is, in the words that Home has for it
}

const plural = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const nameOf = (model: Model, id: Id, gone?: string): string => {
  const c = model.named(id);
  return literal(c ? nameIn(c, model.task(c.taskId)) : (gone ?? 'a closed chat'));
};
// Within one task its role is enough.
const near = (model: Model, id: Id | 'user', by: Id): string => {
  if (id === 'user') return 'you';
  const [a, b] = [model.named(id), model.named(by)];
  return a && b && a.taskId && a.taskId === b.taskId ? literal(ownName(a)) : nameOf(model, id);
};
const on = (at: string) => (whenOf(at) === clockOf(at) ? `at ${clockOf(at)}` : `on ${whenOf(at)}`);

interface Shows {
  s: SideProps;
  n: Question;
  w: WhoHeard;
  ask: HeardNow;
}

export function HeardSide({ s, thing }: { s: SideProps; thing: Extract<Thing, { kind: 'heard' }> }) {
  const { model } = s;
  const ask = s.heard.now;
  const stands = useSyncExternalStore(ask.subscribe, ask.get, ask.get);
  const n = stands && sameOf(stands.of, thing.of) ? stands : fresh(thing.of);
  const h2 = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => h2.current?.focus({ preventScroll: true }), []);
  const there = !!n.answer && n.is !== 'late';
  useEffect(() => {
    if (there) body.current!.scrollTop = topIn(thing);
  }, [there]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => s.heard.onPoint(null), []); // eslint-disable-line react-hooks/exhaustive-deps

  // One thing for each press: first out of the field when it is empty, then one step back. His words are kept with the question.
  const esc = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    if (!n.chooses || n.text.trim()) return s.onBack();
    ask.choose(false);
    h2.current?.focus({ preventScroll: true });
  };
  const w = n.answer;
  const by = w && saidBy(model, w, thing.of.chatId);
  return (
    <aside className="c-side h-side" data-kind="heard" style={{ width: s.width }} aria-label="Who heard this?" onKeyDown={esc}>
      <Splitter edge="left" label="Width of what is open" size={s.width} limits={s.room} onSize={s.onWidth} />
      <header>
        <div className="s-top">
          {s.far && <IconButton className="s-back" icon="back" label="Back" title="Back (Esc)" onClick={s.onBack} />}
          <div className="s-who">
            <span title={by || undefined}>{by || nameOf(model, thing.of.chatId)}</span>
          </div>
          <IconButton icon="close" label="Close" title={s.far ? 'Close' : 'Close (Esc)'} onClick={s.onShut} />
        </div>
        <h2 ref={h2} tabIndex={-1} title={literal(thing.of.text)}>
          “<Asked all={thing.of.text} part={n.part} />”
        </h2>
        {w?.said.outside && <p className="s-words">{`${w.said.from === 'user' ? 'With text' : w.said.from === 'app' ? 'Text' : 'It had read text'} from outside: ${literal(w.said.outside.what)}`}</p>}
        {!!w?.parts.length && (
          <div className="s-faces h-parts" role="group" aria-label="Ask with">
            <button type="button" aria-pressed={n.part === null} onClick={() => ask.with(null)}>
              All of it <i>{n.whole}</i>
            </button>
            {w.parts.map((p) => (
              <button type="button" key={p.text} aria-pressed={n.part === p.text} onClick={() => ask.with(p.text)}>
                {literal(p.text)} <i>{p.chats}</i>
              </button>
            ))}
          </div>
        )}
      </header>
      <div className="c-side-body scroll" ref={body} onScroll={(e) => keepTop(thing, e.currentTarget.scrollTop)}>
        <p className="h-sum" role="status">
          {n.is === 'failed' ? (
            <>
              The app could not look.{' '}
              <button type="button" className="s-link" onClick={() => ask.retry()}>
                Try again
              </button>
            </>
          ) : there ? (
            <Sum {...{ s, n, w: w!, ask }} toWork={() => body.current?.querySelector('.h-work')?.scrollIntoView()} />
          ) : (
            n.is === 'late' && 'Looking…'
          )}
        </p>
        {n.is === 'failed' && n.why && <p className="h-was">{literal(n.why)}</p>}
        {there && n.is !== 'failed' && <Answer {...{ s, n, w: w!, ask }} />}
      </div>
      {there && n.is !== 'failed' && <Foot {...{ s, n, w: w!, ask }} />}
    </aside>
  );
}

function saidBy(model: Model, { said: { from, agent, at, outside } }: WhoHeard, to: Id): string {
  const time = whenOf(at);
  if (from === 'user') return `You told ${nameOf(model, to)}, ${time}`;
  if (from === 'app') return `${outside ? 'To' : 'The app to'} ${nameOf(model, to)}, ${time}`;
  return `${agent ? `${literal(agent)}, an agent of ` : ''}${nameOf(model, from)}, ${time}`;
}

function Asked({ all, part }: { all: string; part: string | null }) {
  const i = part === null ? -1 : all.indexOf(part);
  if (i < 0) return <>{literal(all)}</>;
  return (
    <span className="h-part">
      {literal(all.slice(0, i))}
      <b>{literal(part!)}</b>
      {literal(all.slice(i + part!.length))}
    </span>
  );
}

const isAlone = (w: WhoHeard) => w.whole && w.chats.length === 1;

function Sum({ s, n, w, toWork }: Shows & { toWork(): void }) {
  const { has, soon, may, work } = sumOf(w);
  const parts = [
    isAlone(w) ? `Only ${nameOf(s.model, w.chats[0]!.chatId, w.chats[0]!.name)} has it` : has === 1 && n.part === null ? '1 chat has all of it' : plural(has, 'chat has it', 'chats have it'),
    soon > 0 && `${soon} ${soon === 1 ? 'gets it with its' : 'get it with their'} next turn`,
    may > 0 && `${may} may have it`,
  ].filter(Boolean);
  return (
    <>
      {!w.whole && <i className="h-looks">Still looking. So far </i>}
      {parts.join(' · ')}
      {work > 0 && (
        <>
          {' · '}
          <button type="button" className="s-link" onClick={toWork}>
            {plural(work, 'finished branch', 'finished branches')}
          </button>
        </>
      )}
    </>
  );
}

function Answer(x: Shows) {
  const { n, w, ask } = x;
  const best = w.parts.reduce<WhoHeard['parts'][number] | null>((a, p) => (a && a.chats >= p.chats ? a : p), null);
  const { looked } = w;
  return (
    <>
      {w.whole && n.part === null && sumOf(w).has === 1 && best && best.chats > 1 && (
        <p className="h-was">
          <button type="button" className="s-link" onClick={() => ask.with(best.text)}>
            {best.chats} chats have “{literal(best.text)}”
          </button>
        </p>
      )}
      {w.corrected && !n.told && (
        <p className="h-was">
          You corrected it {on(w.corrected.at)}: “{literal(w.corrected.text)}”
        </p>
      )}
      <Group title="Have it" is="has" {...x} />
      <Group title="May have it" is="may" {...x} />
      {w.work.length > 0 && <Work {...x} />}
      <p className="h-looked">
        {isAlone(w) && 'It has written to no other chat since. '}
        {w.whole ? `Looked at ${plural(looked.chats, 'chat')}, ${looked.lines.toLocaleString('en-US')} ${looked.lines === 1 ? 'line' : 'lines'} since ${whenOf(w.said.at)}, for these words. Who says the same in other words is not found.` : `${plural(looked.left, 'chat')} not looked at yet.`}
      </p>
    </>
  );
}

const MANY = 14; // chats: with more than that only the first ones show
const FIRST = { has: 6, may: 3 };
function Group({ title, is, ...x }: Shows & { title: string; is: 'has' | 'may' }) {
  const { n, w, ask } = x;
  const [open, setOpen] = useState(false);
  const of = w.chats.filter((h) => h.heard === is);
  if (!of.length) return null;
  const can = of.filter(canTell);
  const all = can.every((h) => isTicked(n.ticks, h));
  const few = open || w.chats.length <= MANY || of.length <= FIRST[is] + 1 ? of.length : FIRST[is];
  const rest = of.slice(few);
  return (
    <section aria-label={title}>
      <div className="t-h">
        <h3>{title}</h3>
        {n.chooses && can.length > 1 && (
          <button type="button" className="s-link h-all" onClick={() => ask.all(is, !all)}>
            {all ? 'Untick all' : 'Tick all'}
          </button>
        )}
      </div>
      {of.slice(0, few).map((h) => (
        <Row key={h.chatId} h={h} {...x} />
      ))}
      {rest.length > 0 && (
        <button type="button" className="s-link h-more" onClick={() => setOpen(true)}>
          {rest.length} more{n.chooses && `, ${rest.filter((h) => isTicked(n.ticks, h)).length || 'none'} ticked`}
        </button>
      )}
    </section>
  );
}

function Row({ h, s, n, ask }: Shows & { h: HeardChat }) {
  const { model } = s;
  const [c, open] = [model.named(h.chatId), model.chat(h.chatId)];
  const name = nameOf(model, h.chatId, h.name);
  const where = !open ? 'closed' : open.projectId !== s.project && s.project !== 'all' ? `in ${literal(model.project(open.projectId)?.name ?? 'another project')}` : s.heard.isOlder(h.chatId) ? 'among the older chats' : '';
  const told = toldOf(n.told, h);
  const go = () => s.onGo({ kind: 'chat', id: h.chatId, ...lineOf(h) });
  return (
    <div className="h-row" data-is={h.heard} onPointerEnter={() => s.heard.onPoint(h.chatId)} onPointerLeave={() => s.heard.onPoint(null)} onFocus={() => s.heard.onPoint(h.chatId)} onBlur={() => s.heard.onPoint(null)}>
      <Sign vendor={c ? vendorOf(model, c) : null} />
      <button type="button" className="h-name" disabled={!open} title={name} onClick={go}>
        <span>{name}</span>
        {where && <i>{where}</i>}
      </button>
      <End {...{ h, n, ask, name }} now={told?.now ? DID[told.did] : ''} />
      <p className="h-says">{n.chooses && planned(h, n, ask) ? planned(h, n, ask) : told?.did === 'not' ? whyWords(told) : heardBy(h, n, model)}</p>
      <Agents h={h} s={s} />
      {told && !told.now && <p className="h-agents">{told.did === 'next' ? 'Gets it with its next turn' : `Told ${on(told.at)}`}</p>}
    </div>
  );
}

// At the right of a row: since when; while he chooses, when it would get his words, and the box; then what came of it.
function End({ h, n, ask, name, now }: { h: HeardChat; n: Question; ask: HeardNow; name: string; now: string }) {
  if (n.chooses && !canTell(h)) return <span className="h-did">cannot be told</span>;
  if (n.chooses)
    return (
      <label className="h-tick">
        {isWoken(n.ticks, h) || h.tell.how === 'now' ? 'now' : 'next turn'}
        <input type="checkbox" checked={isTicked(n.ticks, h)} aria-label={`Tell ${name}`} onChange={(e) => ask.one(h.chatId, e.target.checked)} />
      </label>
    );
  if (now) return <span className="h-did">{now}</span>;
  return h.waits ? <span className="h-did">next turn</span> : <time dateTime={h.at}>{whenOf(h.at)}</time>;
}

// What the press would do with a chat that does not work, where that is not what he may think.
function planned(h: HeardChat, { ticks }: Question, ask: HeardNow): ReactNode {
  const why = whyWords(h.tell);
  if (why) return why;
  if (!h.tell.rests) return null;
  const wakes = isWoken(ticks, h);
  return (
    <>
      {wakes ? 'Starts a turn at once. ' : 'It rests, and goes on resting. '}
      <button type="button" className="s-link" onClick={() => ask.wake(h.chatId, !wakes)}>
        {wakes ? 'Let it rest' : 'Wake it'}
      </button>
    </>
  );
}

// How the app knows it: the words where they stand, or the message by which they may have come.
function heardBy(h: HeardChat, { of }: Question, model: Model): ReactNode {
  const { place: p, way } = h;
  if (!p) return way ? `From ${near(model, way.from, h.chatId)}: ${literal(way.text)}` : null;
  if (p.seq === of.seq && h.chatId === of.chatId) return p.from === 'user' ? 'You said it here' : 'It was said here';
  if (!p.text) return p.from === h.chatId ? 'It wrote it here' : 'It was said here'; // the app knows the line, not its words
  const [before, words, after] = around(p.text, p.marks);
  return (
    <>
      {p.file ? `In ${literal(p.file.split('/').at(-1)!)}: ` : p.from === h.chatId && !p.agent ? 'It wrote: ' : ''}
      {before}
      <b>{words}</b>
      {after}
    </>
  );
}

function Agents({ h, s }: { h: HeardChat; s: SideProps }) {
  const { n, more, list } = agentsOf(h, h.heard);
  if (!n || (h.heard === 'may' && !h.onlyAgents)) return null;
  // The app lists the agents of a chat by their own ids. One that is not listed any more: the line of the chat that called it.
  const ids = list.flatMap((a) => s.model.chat(h.chatId)?.agents?.find((x) => x.callId === a.callId)?.id ?? []);
  const go = () => s.onGo(ids.length > 1 ? { kind: 'team', chatId: h.chatId, name: `${ids.length} agents ${h.heard === 'has' ? 'have' : 'may have'} it`, agentIds: ids } : ids.length ? { kind: 'agent', chatId: h.chatId, agentId: ids[0]! } : { kind: 'chat', id: h.chatId, seq: list[0]!.seq });
  const one = n === 1 && !more;
  return (
    <p className="h-agents">
      {h.onlyAgents && 'Only '}
      <button type="button" className="s-link" disabled={!s.model.chat(h.chatId)} onClick={go}>
        {one ? `its agent ${literal(list[0]!.name)}` : `${more ? 'at least ' : ''}${n} of its agents`}
      </button>
      {` ${h.heard === 'may' ? 'may have' : one ? 'has' : 'have'} it${h.onlyAgents || h.place?.agent ? '' : ' too'}`}
    </p>
  );
}

function Work({ s, w }: Shows) {
  const is = (x: HeardWork) => (x.is === 'ready' ? (s.heard.ready.get(x.taskId)?.toLowerCase() ?? 'not merged') : x.is);
  return (
    <section className="h-work" aria-label="Finished work">
      <div className="t-h">
        <h3>Finished work</h3>
      </div>
      {w.work.map((x) => {
        const { how, files, more, after } = filesOf(x);
        const task = s.model.task(x.taskId);
        return (
          <div className="h-row" key={x.taskId}>
            <svg className="t-mark" width="13" height="13" viewBox="0 0 13 13" aria-hidden="true">
              <path d="M2.5 7l2.6 2.8L10.5 3.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <button type="button" className="h-name" disabled={!task} onClick={() => s.onGo({ kind: 'task', id: x.taskId })}>
              <span>{literal(task?.name ?? 'A branch that is not in the app any more')}</span>
            </button>
            <span className="h-did">{is(x)}</span>
            <p className="h-says">
              {!x.holds || !files.length
                ? 'May have been built with it'
                : files.map((f, i) => (
                    <Fragment key={f.path}>
                      {i ? ' and ' : `${how} `}
                      <button type="button" className="s-link" title={literal(f.path)} disabled={!s.model.chat(f.chatId)} onClick={() => s.onGo({ kind: 'chat', id: f.chatId, seq: f.seq })}>
                        {literal(f.path.split('/').at(-1)!)}
                      </button>
                    </Fragment>
                  ))}
              {x.holds && more > 0 && ` and ${more} more`}
              {x.holds && after}
            </p>
          </div>
        );
      })}
    </section>
  );
}

function Foot({ s, n, w, ask }: Shows) {
  const box = useRef<HTMLElement>(null);
  const done = useRef<HTMLParagraphElement>(null);
  const [again, setAgain] = useState(0);
  const { told } = n;
  useEffect(() => {
    if (told) done.current?.focus({ preventScroll: true }); // the field that had the keys is gone
  }, [told]);
  useEffect(() => {
    if (again) box.current!.querySelector('textarea')?.focus({ preventScroll: true });
  }, [again]);
  if (told)
    return (
      <footer className="h-foot" ref={box}>
        <p className="h-done" role="status" tabIndex={-1} ref={done}>
          {toldWords(told, w.chats)}
        </p>
        <p className="h-his">{literal(told.text)}</p>
        <button type="button" className="s-link" onClick={() => (ask.tellAgain(), setAgain(again + 1))}>
          Correct it again
        </button>
      </footer>
    );
  const plan = planOf(n.ticks, w.chats);
  const one = plan.to.length === 1 ? w.chats.find((h) => h.chatId === plan.to[0]!.chatId) : undefined;
  return (
    <footer className="h-foot" ref={box} data-open={n.chooses || undefined}>
      <div className="h-letter">
        {n.chooses && <p>{literal(correctionLine(n.of.text, w.said.from === 'user'))}</p>}
        <textarea
          rows={1}
          value={n.text}
          placeholder={n.chooses ? 'What is right now?' : 'Correct it, in your words'}
          aria-label="Your correction"
          disabled={n.sends}
          onFocus={() => ask.choose(true)}
          onChange={(e) => ask.write(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || !e.metaKey || e.repeat || e.nativeEvent.isComposing) return;
            e.preventDefault();
            box.current!.querySelector<HTMLButtonElement>('.h-do button')?.click(); // under its own rule
          }}
        />
      </div>
      {n.chooses && (
        <div className="h-do">
          <p>{leftOut(n.ticks, w.chats)}</p>
          {n.unsent && (
            <p className="h-unsent" role="status">
              {n.unsent === 'not' ? 'Not sent. Try it again' : 'No answer came, so it may have been sent. Try it again: nobody is told twice'}
            </p>
          )}
          <RequestButton kind="filled" requestKey={`${n.of.chatId} ${n.of.seq} ${plan.key}`} title="⌘↩" wait="It has just changed: look at it again" disabled={!n.text.trim() || !plan.to.length || n.sends || n.is !== 'there'} onPress={() => void ask.tell()}>
            {buttonWords(plan, one ? nameOf(s.model, one.chatId, one.name) : '')}
          </RequestButton>
        </div>
      )}
    </footer>
  );
}

// Several of one kind: the agents of a team, the silent or failed ones, what he asked for, older chats. Each line is a way to it.
import type { ReactNode } from 'react';
import type { Chat, ChatAgent } from '../../shared/protocol';
import { nameOf } from '../../shared/says';
import { Row, Sign, lasted } from '../calm/parts';
import type { Model } from '../model';
import { isSilent, lastSign } from './around';
import { Body, Foot, Frame, Go, Named, vendorOf, type SideProps } from './parts';
import { short } from './AgentSide';
import type { Thing } from './thing';

type One = { c: Chat; a: ChatAgent };
type ListOf<K> = Extract<Thing, { kind: K }>;
const MANY = 'agents';
const count = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;

export function TeamSide({ s, thing, c }: { s: SideProps; thing: ListOf<'team'>; c: Chat }) {
  const { model } = s;
  const ids = new Set(thing.agentIds);
  const all = (c.agents ?? []).filter((a) => ids.has(a.id)).map((a) => ({ c, a }));
  const of = (state: ChatAgent['state']) => all.filter((x) => x.a.state === state);
  const quiet = of('working').filter((x) => isSilent(x.a, model.now));
  const work = of('working').filter((x) => !quiet.includes(x));
  const said = [count(all.length, 'agent', MANY), of('working').length && `${of('working').length} at work`, of('done').length && `${of('done').length} finished`, of('failed').length && `${of('failed').length} failed`, of('stopped').length && `${of('stopped').length} stopped`];
  const one = new Set(all.map((x) => x.a.state)).size === 1; // the title says already which ones
  return (
    <Frame s={s} thing={thing} name={thing.name} who={<Of model={model} c={c} onGo={s.onGo} />} about={!one && <p className="s-words">{said.filter(Boolean).join(' · ')}</p>}>
      <Body thing={thing}>
        <Some title="Failed" of={newest(of('failed'))} s={s} />
        <Some title="No sign for more than 6 min" of={quiet} s={s} />
        <Some title={one ? '' : 'Came back'} of={newest(of('done'))} s={s} />
        <Some title={one ? '' : 'At work'} of={work} s={s} />
        <Some title={one ? '' : 'Stopped'} of={newest(of('stopped'))} s={s} />
        {!all.length && <p className="s-none">These agents left the list when their chat got its next order.</p>}
      </Body>
      <Foot to={<Go onClick={() => s.onGo({ kind: 'chat', id: c.id })}>Write to {short(nameOf(c))}</Go>}>Only {nameOf(c)} can write to them.</Foot>
    </Frame>
  );
}

export function AgentsSide({ s, thing }: { s: SideProps; thing: ListOf<'silent' | 'failed'> }) {
  const { model } = s;
  const chats = thing.chatId ? [model.chat(thing.chatId)!] : model.chats.filter((c) => s.project === 'all' || c.projectId === s.project);
  const all = chats.flatMap((c) => (c.agents ?? []).filter((a) => (thing.kind === 'failed' ? a.state === 'failed' : isSilent(a, model.now))).map((a) => ({ c, a })));
  const name = thing.kind === 'failed' ? `${count(all.length, 'agent', MANY)} failed` : `${count(all.length, 'agent', MANY)} silent for more than 6 min`;
  return (
    <Frame s={s} thing={thing} name={all.length ? name : thing.kind === 'failed' ? 'No agent failed' : 'No agent is silent'} who={thing.chatId ? <Of model={model} c={chats[0]!} onGo={s.onGo} /> : undefined}>
      <Body thing={thing}>
        <Some title="" of={thing.kind === 'failed' ? newest(all) : [...all].sort((x, y) => lastSign(x.a).localeCompare(lastSign(y.a)))} s={s} whose={!thing.chatId} />
        {!all.length && <p className="s-none">{thing.kind === 'failed' ? 'All that ended gave something back or were stopped.' : 'All that work gave a sign in the last 6 minutes.'}</p>}
      </Body>
    </Frame>
  );
}

const newest = (of: One[]) => [...of].sort((x, y) => (y.a.endedAt ?? '').localeCompare(x.a.endedAt ?? ''));
const Of = ({ model, c, onGo }: { model: Model; c: Chat; onGo(t: Thing): void }) => (
  <span className="c-who">
    <Sign vendor={vendorOf(model, c)} />
    Agents of
    <button className="s-to" onClick={() => onGo({ kind: 'chat', id: c.id })}>
      {nameOf(c)}
    </button>
  </span>
);

function Some({ title, of, s, whose }: { title: string; of: One[]; s: SideProps; whose?: boolean }) {
  if (!of.length) return null;
  const { now } = s.model;
  const more = ({ a }: One): ReactNode => {
    if (a.state !== 'working') return a.result ?? (a.state === 'failed' ? 'It did not finish.' : undefined);
    return isSilent(a, now) ? `No sign for ${lasted(now - Date.parse(lastSign(a)))}${a.step ? `. Last: ${a.step}` : ''}` : a.step;
  };
  return (
    <section>
      {title && <h3>{title}</h3>}
      {of.map((x) => (
        <Row key={x.a.id} at={x.a.endedAt ?? lastSign(x.a)} by={whose && <span className="s-by">Agent of {nameOf(x.c)}</span>} more={more(x)} onOpen={() => s.onGo({ kind: 'agent', chatId: x.c.id, agentId: x.a.id })}>
          {x.a.name}
        </Row>
      ))}
    </section>
  );
}

// His last order to each chat, of this project or of all.
export function YouSide({ s, thing }: { s: SideProps; thing: ListOf<'you'> }) {
  const { model } = s;
  const all = model.chats
    .filter((c) => s.project === 'all' || c.projectId === s.project)
    .flatMap((c) => (c.words?.asked && !c.words.asked.byChat ? [{ c, asked: c.words.asked }] : []))
    .sort((x, y) => y.asked.at.localeCompare(x.asked.at));
  return (
    <Frame s={s} thing={thing} name="You" about={<p className="s-words">What you asked for last, in each chat</p>}>
      <Body thing={thing}>
        {all.map(({ c, asked }) => (
          <Row key={c.id} at={asked.at} by={<Named model={model} c={c} />} onOpen={() => s.onGo({ kind: 'chat', id: c.id })}>
            {asked.text}
          </Row>
        ))}
        {!all.length && <p className="s-none">You have not asked for anything here yet.</p>}
      </Body>
    </Frame>
  );
}

export function OlderSide({ s, thing }: { s: SideProps; thing: ListOf<'older'> }) {
  const { model } = s;
  const all = thing.chatIds.flatMap((id) => model.chat(id) ?? []).sort((a, b) => (b.lastTurnAt ?? '').localeCompare(a.lastTurnAt ?? ''));
  return (
    <Frame s={s} thing={thing} name={count(all.length, 'older chat', 'older chats')}>
      <Body thing={thing}>
        {all.map((c) => (
          <Row key={c.id} at={c.lastTurnAt ?? c.createdAt} by={<Named model={model} c={c} />} onOpen={() => s.onGo({ kind: 'chat', id: c.id })}>
            {c.words?.said?.text ?? c.words?.asked?.text ?? 'Nothing was said in it.'}
          </Row>
        ))}
      </Body>
    </Frame>
  );
}

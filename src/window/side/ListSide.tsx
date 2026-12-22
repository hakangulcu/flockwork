// Several of one kind: the agents of a team, the silent or failed ones, what he asked for, older chats. Each line is a way to it.
import type { ReactNode } from 'react';
import { wordsOf } from '../../shared/map-data';
import type { Chat, ChatAgent, Message } from '../../shared/protocol';
import { isPresent, nameOf } from '../../shared/says';
import { Row, Sign, lasted } from '../calm/parts';
import type { Model } from '../model';
import { isSilent, lastSign } from './around';
import { Body, Foot, Frame, Go, Named, vendorOf, type SideProps } from './parts';
import { goTo } from './AgentSide';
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
  const quiet = of('working').filter((x) => isSilent(x.a, model.now, c.agents));
  const work = of('working').filter((x) => !quiet.includes(x));
  const more = all.length === c.agents?.length ? (c.agentsMore ?? 0) : 0; // of the whole chat: those the list has no room for
  const said = [!/^\d/.test(thing.name) && count(all.length, 'agent', MANY), of('working').length && `${of('working').length} at work`, of('done').length && `${of('done').length} finished`, of('failed').length && `${of('failed').length} failed`, of('stopped').length && `${of('stopped').length} stopped`, more && `${more} more ended today`];
  const title = thing.name.split(', ');
  const news = said.filter((x) => x && !title.some((t) => x === t || x === `${t} today`)).length > 0; // else the title says all of it
  const one = new Set(all.map((x) => x.a.state)).size === 1; // the line above says already which ones
  return (
    <Frame s={s} thing={thing} name={thing.name} who={<Of model={model} c={c} onGo={s.onGo} />} about={news && <p className="s-words">{said.filter(Boolean).join(' · ')}</p>}>
      <Body thing={thing}>
        <Some title="Failed" of={newest(of('failed'))} s={s} />
        <Some title="Silent for more than 6 min" of={quiet} s={s} />
        <Some title={one ? '' : 'Finished'} of={newest(of('done'))} s={s} />
        <Some title={one ? '' : 'At work'} of={work} s={s} />
        <Some title={one ? '' : 'Stopped'} of={newest(of('stopped'))} s={s} />
        {more > 0 && <p className="s-none">{more} more ended in the last 24 hours. What they brought is in the chat.</p>}
        {!all.length && <p className="s-none">These agents are no longer listed. What they brought is in the chat.</p>}
      </Body>
      <Foot to={<Go onClick={() => s.onGo({ kind: 'chat', id: c.id })}>{goTo(c)}</Go>}>Only {nameOf(c)} can write to them.</Foot>
    </Frame>
  );
}

export function AgentsSide({ s, thing }: { s: SideProps; thing: ListOf<'silent' | 'failed'> }) {
  const { model } = s;
  const chats = thing.chatId ? [model.chat(thing.chatId)!] : model.chats.filter((c) => s.project === 'all' || c.projectId === s.project);
  const all = chats.flatMap((c) => (c.agents ?? []).filter((a) => (thing.kind === 'failed' ? a.state === 'failed' && (!!thing.chatId || isPresent(c, a)) : isSilent(a, model.now, c.agents))).map((a) => ({ c, a })));
  const crashed = thing.kind === 'failed' && !thing.chatId ? chats.filter((c) => c.state === 'crashed') : []; // of itself, its own side says it
  const name = thing.kind === 'failed' ? (crashed.length ? `${all.length + crashed.length} failed` : `${count(all.length, 'agent', MANY)} failed`) : `${count(all.length, 'agent', MANY)} silent for more than 6 min`;
  return (
    <Frame s={s} thing={thing} name={all.length + crashed.length ? name : thing.kind === 'failed' ? 'Nothing failed' : 'No agent is silent'} who={thing.chatId ? <Of model={model} c={chats[0]!} onGo={s.onGo} /> : undefined}>
      <Body thing={thing}>
        {crashed.map((c) => (
          <Row key={c.id} at={c.lastTurnAt ?? c.createdAt} by={<Named model={model} c={c} />} more="Open it to start it again." onOpen={() => s.onGo({ kind: 'chat', id: c.id })}>
            This chat failed
          </Row>
        ))}
        <Some title="" of={thing.kind === 'failed' ? newest(all) : [...all].sort((x, y) => lastSign(x.a, x.c.agents).localeCompare(lastSign(y.a, y.c.agents)))} s={s} whose={!thing.chatId} />
        {!all.length && thing.kind === 'silent' && <p className="s-none">Every agent at work gave a sign in the last 6 minutes.</p>}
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
  const more = ({ c, a }: One): ReactNode => {
    if (a.state !== 'working') return a.result ?? (a.state === 'failed' ? 'It did not finish.' : undefined);
    return isSilent(a, now, c.agents) ? `Silent for ${lasted(now - Date.parse(lastSign(a, c.agents)))}${a.step ? `. Last: ${a.step}` : ''}` : a.step;
  };
  return (
    <section>
      {title && <h3>{title}</h3>}
      {of.map((x) => (
        <Row key={x.a.id} at={x.a.endedAt ?? lastSign(x.a, x.c.agents)} by={whose && <span className="s-by">Agent of {nameOf(x.c)}</span>} more={more(x)} onOpen={() => s.onGo({ kind: 'agent', chatId: x.c.id, agentId: x.a.id })}>
          {x.a.name}
        </Row>
      ))}
    </section>
  );
}

// His last order to each chat, of this project or of all.
export function YouSide({ s, thing }: { s: SideProps; thing: ListOf<'you'> }) {
  const { model } = s;
  // As the map says them: from what the chat was told, or from the message itself where that is newer.
  const sent = new Map<string, Message>();
  for (const m of model.app.messages) if (m.from === 'user' && m.kind === 'user' && !m.byApp && m.status !== 'dropped' && m.status !== 'failed') sent.set(m.to, m);
  const all = model.chats
    .filter((c) => s.project === 'all' || c.projectId === s.project)
    .flatMap((c) => {
      const [told, m] = [c.words?.asked, sent.get(c.id)];
      if (told && !told.byChat && !(m && m.at > told.at)) return [{ c, asked: { text: told.text, at: told.at } }];
      return m ? [{ c, asked: { text: wordsOf(m), at: m.at } }] : [];
    })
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

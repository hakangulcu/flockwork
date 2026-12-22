// What happened on the way, oldest first: one line for each thing that he would have wanted to know, each a way to its step.
import { useState, type ReactNode } from 'react';
import type { Id, TrailSummary } from '../../../shared/protocol';
import { Named, type SideProps } from '../../side/parts';
import { shortPath } from '../../model';
import { decisionText, inFolder, took, when } from '../../trail';
import { clockOf } from '../parts';
import { Mark } from './Mark';
import { More, type Read } from './Proof';
import { wayOf, type Is, type WayLine } from './words';

const FEW = 12;
type Problem = TrailSummary['problems'][number];

export function Way({ s, r }: { s: SideProps; r: Read }) {
  const { trail } = r;
  const { problems, counts, decisions } = trail.summary;
  const [all, setAll] = useState(false);
  const [settled, setSettled] = useState(false);
  const lines = wayOf(trail);
  const shown = all ? lines : lines.slice(-FEW); // the newest: the oldest stands above, as his order
  const listed = new Set(lines.map((l) => l.step.id));
  const open = problems.filter((p) => !p.settled && !listed.has(p.step));
  const done = problems.filter((p) => p.settled);
  const allowed = decisions.filter((d) => d.kind === 'allowed').length;
  return (
    <>
      <section>
        <div className="t-h">
          <h3>On the way</h3>
          <button className="s-link" title="Every chat and agent that worked on it, and each step in full" onClick={() => r.onStep('')}>
            Every step
          </button>
        </div>
        <More of={lines.length} few={FEW} all={all} onAll={setAll} />
        <ol className="t-way">
          {shown.map((l) => (
            <Line key={l.key} s={s} r={r} l={l} answer={decisions.find((d) => d.step === l.step.id)} />
          ))}
        </ol>
        {allowed > 0 && <p className="t-quiet">You allowed {allowed === 1 ? 'one command' : `${allowed} commands`} on the way.</p>}
      </section>
      <section>
        <h3>{counts.open + counts.maybe ? 'Not settled' : 'Went wrong'}</h3>
        {!open.length && !counts.open && <p className="t-quiet">{counts.settled ? 'Nothing is open.' : trail.summary.partial ? 'Nothing failed in what was read.' : 'Nothing failed.'}</p>}
        {open.map((p) => (
          <Trouble key={p.step + p.text} s={s} r={r} p={p} is={p.maybe ? 'open' : 'bad'} />
        ))}
        {counts.settled > 0 && (
          <button className="s-link t-more" aria-expanded={settled} onClick={() => setSettled(!settled)}>
            {counts.settled} settled on the way
          </button>
        )}
        {settled && done.map((p) => <Trouble key={p.step + p.text} s={s} r={r} p={p} is="good" />)}
      </section>
    </>
  );
}

function Trouble({ s, r, p, is }: { s: SideProps; r: Read; p: Problem; is: Is }) {
  const c = s.model.named(p.chatId);
  const code = p.kind === 'file' || p.kind === 'command';
  return (
    <button className="c-row" onClick={() => r.onStep(p.step)}>
      <time className="c-time" title={when(p.at)}>
        {clockOf(p.at)}
      </time>
      <div className="t-line">
        <Mark is={is} />
        <div>
          <p className={code ? 't-code' : undefined}>
            {p.kind === 'file' ? shortPath(inFolder(p.text, c?.cwd)) : p.text}
            {p.folder && ` in ${p.folder.startsWith('/') ? shortPath(p.folder) : p.folder}`}
          </p>
          <p className="c-more">{[p.maybe, c?.name, p.why].filter(Boolean).join(' · ')}</p>
        </div>
      </div>
    </button>
  );
}

function Line({ s, r, l, answer }: { s: SideProps; r: Read; l: WayLine; answer?: TrailSummary['decisions'][number] }) {
  const { step: x, agents } = l;
  const { model } = s;
  const who = (id: Id | 'user' | 'app') => {
    if (id === 'user') return <b>You</b>;
    const c = id === 'app' ? undefined : model.named(id);
    return c ? <Named model={model} c={c} /> : <b>{id === 'app' ? 'The app' : 'A closed chat'}</b>;
  };
  const time = took(x.ms);
  const [head, text, code]: [ReactNode, string, boolean?] = (() => {
    switch (x.kind) {
      case 'order':
      case 'ask':
      case 'tell':
      case 'started':
        return [
          <>
            {who(x.by)} {x.kind === 'tell' ? 'told' : 'asked'} {who(x.chatId)}
            {x.kind !== 'tell' && time && <i>, {x.state === 'done' ? `answered after ${time}` : time}</i>}
          </>,
          x.text,
        ];
      case 'agent':
        return [
          <>
            {who(x.chatId)} called {agents.length === 1 ? 'an agent' : `${agents.length} agents`}
          </>,
          agents.map((a) => a.name ?? a.text).join(', '),
        ];
      case 'question':
        return [<>{who(x.chatId)} asked you</>, x.text];
      case 'permission':
      case 'refused':
        return [<>{who(x.chatId)} {x.state === 'waiting' ? 'asks to' : 'wanted to'}</>, x.text, true];
      case 'said':
        return [<>{who(x.by)} added</>, x.text];
      case 'commit':
        return [<>{who(x.by)} ran</>, x.text, true];
      case 'interrupt':
        return [<>{who(x.by)} interrupted {who(x.chatId)}</>, x.text];
      case 'task':
        return [<>{who(x.by)} suggested a task</>, x.text];
      case 'command':
      case 'file':
      case 'tool':
        return [<>{who(x.chatId)}, failed</>, x.kind === 'file' ? shortPath(inFolder(x.text, model.named(x.chatId)?.cwd)) : x.text, true];
      default:
        return [who(x.chatId), x.text];
    }
  })();
  return (
    <li data-is={l.is}>
      <button onClick={() => r.onStep(x.id)}>
        <time className="c-time" title={when(x.at)}>
          {clockOf(x.at)}
        </time>
        <span className="t-dot" />
        <div>
          <p className="t-head">{head}</p>
          {text && <p className={code ? 't-code t-text' : 't-text'}>{text}</p>}
          {answer && answer.kind !== 'allowed' && <p className="t-his">{decisionText(answer)}</p>}
        </div>
      </button>
    </li>
  );
}

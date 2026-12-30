// What happened on the way, oldest first: one line for each thing that he would have wanted to know, each a way to its step.
import { useState, type ReactNode } from 'react';
import type { Id, Trail, TrailSummary } from '../../../shared/protocol';
import { Named, type SideProps } from '../../side/parts';
import { shortPath } from '../../model';
import { decisionText, inFolder, took, verbOf, when } from '../../trail';
import { whenOf } from '../parts';
import { Mark } from './Mark';
import { More, type Read } from './Proof';
import { wayOf, type Is, type WayLine } from './words';

const FEW = 12;
type Problem = TrailSummary['problems'][number];

// Without what he asked for first: it stands above, whole.
export function linesOf(trail: Trail) {
  const lines = wayOf(trail);
  return lines[0]?.step.kind === 'order' && lines[0].step.by === 'user' ? lines.slice(1) : lines;
}

export function Way({ s, r }: { s: SideProps; r: Read }) {
  const { decisions } = r.trail.summary;
  const [all, setAll] = useState(false);
  const lines = linesOf(r.trail);
  const shown = all ? lines : lines.slice(-FEW); // the newest
  const allowed = decisions.filter((d) => d.kind === 'allowed').length;
  return (
    <section>
      {!lines.length && <p className="t-quiet">Nobody else was asked, and nothing was committed.</p>}
      {lines.length > FEW && (
        <button className="s-link t-more t-before" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Only the last ones' : `${lines.length - FEW} earlier`}
        </button>
      )}
      <ol className="t-way">
        {shown.map((l) => (
          <Line key={l.key} s={s} r={r} l={l} answer={decisions.find((d) => d.step === l.step.id)} />
        ))}
      </ol>
      {allowed > 0 && <p className="t-quiet">You allowed {allowed} {allowed === 1 ? 'command' : 'commands'} on the way.</p>}
      <button className="s-link t-more" title="Every chat and agent that worked on it, and each step in full" onClick={() => r.onStep('')}>
        Every step
      </button>
    </section>
  );
}

const LISTED = 5;
// What failed and never worked after that, then what may have; what is settled stands behind its number.
export function Wrong({ s, r }: { s: SideProps; r: Read }) {
  const { checks, problems, counts, partial } = r.trail.summary;
  const [all, setAll] = useState(false);
  const [settled, setSettled] = useState(false);
  const above = new Set(checks.filter((c) => c.end === 'failed').map((c) => c.step));
  const unsettled = problems.filter((p) => !p.settled);
  const open = unsettled.filter((p) => !above.has(p.step)); // a failed check stands among all checks already
  const same = unsettled.length - open.length;
  const total = counts.open + counts.maybe - same;
  if (!total && !same && !counts.settled && !partial) return null;
  return (
    <section>
      <h3>{total + same ? 'What went wrong, not settled' : 'What went wrong'}</h3>
      {same > 0 && <p className="t-quiet">{same === 1 ? 'The failed check above.' : `The ${same} failed checks above.`}</p>}
      {!total && !same && <p className="t-quiet">{counts.settled ? 'Nothing is open.' : 'Nothing failed in what was read.'}</p>}
      {(all ? open : open.slice(0, LISTED)).map((p) => (
        <Trouble key={p.step + p.text} s={s} r={r} p={p} is={p.maybe ? 'open' : 'bad'} />
      ))}
      <More of={total} few={LISTED} all={all} onAll={setAll} />
      {all && total > open.length && <p className="t-quiet">Only {open.length} are listed. Every step has the others.</p>}
      {counts.settled > 0 && (
        <button className="s-link t-more" aria-expanded={settled} onClick={() => setSettled(!settled)}>
          {counts.settled} settled on the way
        </button>
      )}
      {settled && problems.filter((p) => p.settled).map((p) => <Trouble key={p.step + p.text} s={s} r={r} p={p} is="good" />)}
    </section>
  );
}

function Trouble({ s, r, p, is }: { s: SideProps; r: Read; p: Problem; is: Is }) {
  const c = s.model.named(p.chatId);
  const code = p.kind === 'file' || p.kind === 'command';
  return (
    <button className="c-row" onClick={() => r.onStep(p.step)}>
      <time className="c-time" title={when(p.at)}>
        {whenOf(p.at)}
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
        return [<>{who(x.by)} {verbOf(x)}</>, x.text, true];
      case 'interrupt':
        return [<>{who(x.by)} interrupted {who(x.chatId)}</>, x.text];
      case 'task':
        return [<>{who(x.by)} suggested a branch</>, x.text];
      case 'command':
      case 'file':
      case 'tool':
        return [<>{who(x.chatId)} {x.kind === 'file' ? 'could not change' : 'ran, and it failed'}</>, x.kind === 'file' ? shortPath(inFolder(x.text, model.named(x.chatId)?.cwd)) : x.text, true];
      default:
        return [who(x.chatId), x.text];
    }
  })();
  return (
    <li data-is={l.is}>
      <button onClick={() => r.onStep(x.id)}>
        <time className="c-time" title={when(x.at)}>
          {whenOf(x.at)}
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

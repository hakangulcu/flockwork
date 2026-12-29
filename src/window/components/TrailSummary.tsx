// What one wants to know first of finished work: did the tests pass, what changed, what went wrong, what was decided. Each
// line leads to its step in the tree of "What happened", which stays as the proof.
import { useState } from 'react';
import type { Trail, TrailSummary } from '../../shared/protocol';
import { shortPath, type Model, type Shape } from '../model';
import { checkRows, decisionText, inFolder, isPart, noTest, sumLines, when } from '../trail';
import { Area, Button, Sign } from './parts';

const FEW = 3; // lines of one part until the user asks for all

export const Lines = ({ added, removed }: { added: number; removed: number }) => (
  <span className="trail-m">
    <span className="add">+{added}</span> <span className="del">−{removed}</span>
  </span>
);

interface Shown {
  key: string;
  step: string;
  is?: Shape;
  text: React.ReactNode;
  code?: boolean;
  title: string;
  said?: string; // what the user answered, whole
  under?: string;
  warn?: string;
  end?: React.ReactNode;
}

function Lead({ r, onStep }: { r: Shown; onStep(id: string): void }) {
  return (
    <li>
      <button type="button" title={r.title} onClick={() => onStep(r.step)}>
        {r.is && <Sign is={r.is} />}
        <span>
          <span className={r.code ? 'code' : undefined}>{r.text}</span>
          {r.said && <small className="said">{r.said}</small>}
          {r.under && <small>{r.under}</small>}
          {r.warn && <small className="warn">{r.warn}</small>}
        </span>
        {r.end}
      </button>
    </li>
  );
}

// folded: what stands behind a word, such as "4 settled".
// total: all there are, where only the newest are in `rows`.
function Part({ title, none, rows, total = rows.length, folded, foldedAs, onStep, children }: { title: string; none: string; rows: Shown[]; total?: number; folded?: Shown[]; foldedAs?: string; onStep(id: string): void; children?: React.ReactNode }) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState(false);
  const rest = total - FEW;
  return (
    <section>
      <h3>{title}</h3>
      {children}
      {none && <p>{none}</p>}
      <ul>
        {(all ? rows : rows.slice(0, FEW)).map((r) => (
          <Lead key={r.key} r={r} onStep={onStep} />
        ))}
      </ul>
      {rest > 0 && (
        <Button small aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `${rest} more`}
        </Button>
      )}
      {all && total > rows.length && <p>Only {rows.length} are listed. The steps below have the others.</p>}
      {!!folded?.length && (
        <>
          <Button small aria-expanded={open} onClick={() => setOpen(!open)}>
            {foldedAs}
          </Button>
          {open && (
            <ul>
              {folded.map((r) => (
                <Lead key={r.key} r={r} onStep={onStep} />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

export function Summary({ model, trail: { summary: s, steps }, onStep }: { model: Model; trail: Trail; onStep(id: string): void }) {
  const name = (id: string) => model.named(id)?.name ?? 'A closed chat';
  const checks = checkRows(s);
  const problem = (p: TrailSummary['problems'][number]): Shown => {
    const file = p.kind === 'file';
    const code = file || p.kind === 'command';
    const who = `${name(p.chatId)}, ${when(p.at)}`;
    const chat = !code && p.kind !== 'tool' && p.kind !== 'error' && p.kind !== 'note' && p.kind !== 'agent';
    const text = file ? shortPath(inFolder(p.text, model.named(p.chatId)?.cwd)) : chat ? `${name(p.chatId)}: ${p.why ?? p.text}` : p.kind === 'agent' ? `Agent failed: ${p.text}` : p.text;
    return { key: p.step + p.text, step: p.step, is: p.settled ? 'done' : p.maybe ? 'paused' : 'crashed', code, text: p.folder ? <>{text} <span className="in">in {p.folder.startsWith('/') ? shortPath(p.folder) : p.folder}</span></> : text, title: [text, p.folder && `in ${p.folder}`, p.why].filter(Boolean).join('\n'), under: [p.maybe, who, chat ? p.text : p.why].filter(Boolean).join(' · ') };
  };
  const left = s.partial ? ' Not all of the work was read.' : '';
  const open = s.problems.filter((p) => !p.settled);
  const settled = s.problems.filter((p) => p.settled);
  const sentences = new Set(steps.filter(isPart).map((x) => x.id)); // what a chat asks where only its CLI has the request
  const decision = (d: TrailSummary['decisions'][number]): Shown => {
    const code = d.kind !== 'question' && !sentences.has(d.step) && !(d.kind === 'waiting' && !d.answer && /\?$/.test(d.text));
    return { key: d.step, step: d.step, ...(d.kind === 'waiting' ? { is: 'waiting' as const } : {}), code, text: d.text, title: `${d.text}\n${decisionText(d)}`, said: decisionText(d), under: `${name(d.chatId)}, ${when(d.at)}` };
  };
  const quiet = s.decisions.filter((d) => d.kind === 'allowed' || d.kind === 'unknown');
  const said = s.decisions.filter((d) => !quiet.includes(d)).sort((a, b) => Number(b.kind === 'waiting') - Number(a.kind === 'waiting'));
  const allowed = quiet.filter((d) => d.kind === 'allowed').length;
  const unknown = quiet.length - allowed;
  const total = s.changed;
  return (
    <Area className="trail-s" aria-label="In short">
      <Part
        title="Checks"
        none={s.checks.some((c) => c.kind === 'test') ? left : `${noTest(s)}.`}
        rows={checks.map((c, i) => ({ key: `${i} ${c.words}`, step: c.step, is: c.is, text: c.words, title: `${c.words}\n${c.text}`, under: `${c.covered ? `A later “${c.covered}” passed · ` : ''}${c.by === 'user' ? 'You' : name(c.chatId)}, ${when(c.at)} · ${c.text}`, warn: c.after }))}
        onStep={onStep}
      />
      <Part
        title="Changes"
        none={(s.files.length ? '' : 'No file was changed with an edit tool.') + left}
        rows={s.files.map((f) => ({ key: f.path, step: f.step, code: true, text: shortPath(inFolder(f.path, folderOf(model, f.step))), title: f.path, under: f.away ? 'Outside its folder' : undefined, end: <Lines {...f} /> }))}
        onStep={onStep}
      >
        {total.files > 0 && (
          <p title="Counted over all edits: a line that was changed twice counts twice. What a command changed is not in it.">
            {total.files} {total.files === 1 ? 'file' : 'files'} changed <Lines {...total} />
          </p>
        )}
      </Part>
      <Part title="Problems" none={(open.length ? '' : settled.length ? 'None is open.' : s.partial ? 'Nothing failed in what was read.' : 'Nothing failed.') + left} rows={open.map(problem)} total={s.counts.open + s.counts.maybe} folded={settled.map(problem)} foldedAs={`${s.counts.settled} settled`} onStep={onStep} />
      <Part
        title="Decisions"
        none={(s.decisions.length ? '' : s.partial ? 'No question to you was seen.' : 'You were not asked anything.') + left}
        rows={said.map(decision)}
        folded={quiet.map(decision)}
        foldedAs={[allowed && `You allowed ${allowed} ${allowed === 1 ? 'command' : 'commands'}`, unknown && `${unknown} without a known answer`].filter(Boolean).join(', ')}
        onStep={onStep}
      />
    </Area>
  );
}
// A step's id names its chat: "s:<chat>:<line>".
const folderOf = (model: Model, step: string) => model.named(step.slice(2, step.lastIndexOf(':')))?.cwd;

// The same in two to four lines, for the panel.
export function ShortSummary({ trail, onStep }: { trail: Trail; onStep(id: string): void }) {
  return (
    <ul className="trail-s short" aria-label="In short">
      {sumLines(trail.summary).map((l) => (l.step ? <Lead key={l.text} r={{ key: l.text, step: l.step, is: l.is, text: l.text, title: [l.text, l.title].filter(Boolean).join('\n') }} onStep={onStep} /> : <li key={l.text}>{l.text}</li>))}
    </ul>
  );
}

// The tool input on an ask-first card: for a Write, the file and the first lines it would write;
// for an Edit, the lines it takes out and puts in.
import { isTold } from '../../shared/request';
import { literal } from '../literal';
import { NOT_TOLD, asksToo, inputText, writePreview, type DiffRow } from '../model';

function Rows({ rows, edit }: { rows: DiffRow[]; edit: boolean }) {
  if (!edit) return <>{literal(rows.map((r) => r.t).join('\n'))}</>;
  return (
    <>
      {rows.map((r, i) => (
        <span key={i} className={r.k === '+' ? 'add' : r.k === '-' ? 'del' : undefined}>
          {r.k} {literal(r.t)}
          {'\n'}
        </span>
      ))}
    </>
  );
}

// all: every line is there, and nothing folds: Allow counts once the end of it was seen.
export function ToolInput({ tool, input, all }: { tool: string; input: unknown; all?: boolean }) {
  const p = writePreview(tool, input);
  const too = asksToo(tool, input).map((t) => (
    <p key={t} className="literal">
      {literal(t)}
    </p>
  ));
  if (!isTold(input)) return <p>{NOT_TOLD}</p>;
  if (!p) {
    return (
      <>
        {too}
        <code className="literal">{literal(inputText(tool, input))}</code>
      </>
    );
  }
  return (
    <>
      {too}
      <code className="literal">{literal(p.path)}</code>
      <pre className="writes literal" aria-label={p.edit ? 'What it will change' : 'What it will write'}>
        {p.head.length ? <Rows rows={all ? [...p.head, ...p.rest] : p.head} edit={p.edit} /> : '(empty)'}
      </pre>
      {!all && p.rest.length > 0 && (
        <details className="writes">
          <summary>
            {p.rest.length} more {p.rest.length === 1 ? 'line' : 'lines'}, {p.total} in all
          </summary>
          <pre className="literal">
            <Rows rows={p.rest} edit={p.edit} />
          </pre>
        </details>
      )}
    </>
  );
}

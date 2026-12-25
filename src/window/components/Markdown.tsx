// Draws parsed Markdown (markdown.ts) as React nodes. Text stays text: nothing here sets HTML, loads an image or opens
// a link. Clicking a link copies its address or path.
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { shortPath } from '../model';
import { fileRef, parseMarkdown, plain, saysNoMore, type Block, type Inline } from '../markdown';

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return <div className="md" data-said>{blocks.map(block)}</div>;
});

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// Copies on click and says so for a moment.
export function useCopy(text: string): { said: string; click(): void } {
  const [said, setSaid] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    said,
    click: () =>
      void copy(text).then((ok) => {
        clearTimeout(timer.current);
        setSaid(ok ? 'Copied' : 'Could not copy');
        timer.current = setTimeout(() => setSaid(''), 1600);
      }),
  };
}

function Link({ to, label, title, children }: { to: string; label: string; title?: string; children: ReactNode }) {
  const file = fileRef(to);
  const full = file ? file.path + file.at : to;
  const { said, click } = useCopy(full);
  // A file reads as "name.py:1-9". A label that says more stays, with the file after it unless it names the file.
  const named = file && saysNoMore(label, file);
  const ref = file && (
    <code>
      {file.name}
      {file.at && <span className="ln">{file.at}</span>}
    </code>
  );
  return (
    <button type="button" className={'ref' + (file ? ' file' : '')} title={`${title ? title + '\n' : ''}${file ? shortPath(full) : to}\nClick to copy the ${file ? 'path' : 'address'}`} onClick={click}>
      {named ? (
        ref
      ) : (
        <>
          {children}
          {ref && !label.includes(file.name) && <> {ref}</>}
        </>
      )}
      {said && (
        <span className="said" role="status">
          {said === 'Copied' ? (file ? 'Path copied' : 'Address copied') : said}
        </span>
      )}
    </button>
  );
}

function Code({ lang, text }: { lang: string; text: string }) {
  const { said, click } = useCopy(text);
  return (
    <div className="cb">
      <div className="cbh">
        <span>{lang || 'text'}</span>
        <button type="button" aria-label="Copy the code" onClick={click}>
          {said || 'Copy'}
        </button>
      </div>
      <pre tabIndex={0}>{text}</pre>
    </div>
  );
}

const inline = (c: Inline[]): ReactNode[] =>
  c.map((x, i) => {
    if (typeof x === 'string') return x;
    switch (x.t) {
      case 'b':
        return <strong key={i}>{inline(x.c)}</strong>;
      case 'i':
        return <em key={i}>{inline(x.c)}</em>;
      case 's':
        return <s key={i}>{inline(x.c)}</s>;
      case 'code':
        return <code key={i}>{x.s}</code>;
      case 'link':
        return (
          <Link key={i} to={x.to} title={x.title} label={plain(x.c)}>
            {inline(x.c)}
          </Link>
        );
    }
  });

function block(b: Block, key: number): ReactNode {
  switch (b.t) {
    case 'p':
      return <p key={key}>{inline(b.c)}</p>;
    case 'h':
      return (
        <div key={key} className={`h h${Math.min(b.level, 3)}`} role="heading" aria-level={b.level}>
          {inline(b.c)}
        </div>
      );
    case 'code':
      return <Code key={key} lang={b.lang} text={b.s} />;
    case 'hr':
      return <hr key={key} />;
    case 'quote':
      return <blockquote key={key}>{b.c.map(block)}</blockquote>;
    case 'list': {
      const items = b.items.map((it, i) => (
        <li key={i} value={it.n ?? undefined} className={it.task === null ? undefined : 'task'}>
          {it.task !== null && (
            <span className="box" role="img" aria-label={it.task ? 'Done' : 'Not done'}>
              {it.task ? '✓' : ''}
            </span>
          )}
          {it.c.map(block)}
        </li>
      ));
      const cls = b.loose ? 'loose' : undefined;
      return b.ordered ? (
        // Room for long numbers ("2026."): they stand left of the text.
        <ol key={key} className={cls} style={{ paddingLeft: Math.max(24, 14 + 8.5 * String(Math.max(...b.items.map((it) => it.n ?? 0))).length) }}>
          {items}
        </ol>
      ) : (
        <ul key={key} className={cls}>
          {items}
        </ul>
      );
    }
    case 'table':
      return (
        <div key={key} className="tbl" tabIndex={0}>
          <table>
            <thead>
              <tr>
                {b.head.map((c, i) => (
                  <th key={i} style={{ textAlign: b.align[i] ?? undefined }}>
                    {inline(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r, j) => (
                <tr key={j}>
                  {r.map((c, i) => (
                    <td key={i} style={{ textAlign: b.align[i] ?? undefined }}>
                      {inline(c)}
                    </td>
                  ))}
                  {r.length < b.head.length && <td colSpan={b.head.length - r.length} />}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

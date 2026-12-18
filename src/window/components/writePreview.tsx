// The tool input on an ask-first card: for a Write or Edit, the file and the first lines it would write.
import { inputText, writePreview } from '../model';

export function ToolInput({ tool, input }: { tool: string; input: unknown }) {
  const p = writePreview(tool, input);
  if (!p) return <code>{inputText(input)}</code>;
  return (
    <>
      {p.path && <code>{p.path}</code>}
      <pre className="writes" aria-label="What it will write">
        {p.head || '(empty)'}
      </pre>
      {p.rest && (
        <details className="writes">
          <summary>
            {p.rest.split('\n').length} more {p.rest.split('\n').length === 1 ? 'line' : 'lines'}, {p.lines} in all
          </summary>
          <pre>{p.rest}</pre>
        </details>
      )}
    </>
  );
}

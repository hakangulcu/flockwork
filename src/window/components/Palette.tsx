// Cmd+K command palette: jump to any project, task, chat across all projects, or run a window action.
// Never approves a permission: Enter on a waiting chat only opens it.
import { useEffect, useMemo, useRef, useState } from 'react';
import { buildPaletteItems, filterPalette, resolvePaletteSelection, stepPaletteSelection, type PaletteAction, type PaletteContext, type PaletteKind } from '../palette';
import { searchLine } from '../searchLine';
import { Icon } from './icons';
import { AccountIcon, Dialog, Input, Sign } from './parts';

const KIND_LABEL: Record<PaletteKind, string> = { chat: 'Chat', task: 'Task', project: 'Project', action: 'Action' };

export function Palette(props: PaletteContext & { onPick(action: PaletteAction): void; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => inputRef.current?.focus(), []);

  const all = useMemo(
    () =>
      buildPaletteItems({
        model: props.model,
        projects: props.projects,
        view: props.view,
        shut: props.shut,
        hasFolded: props.hasFolded,
        hasUnfolded: props.hasUnfolded,
        needingCount: props.needingCount,
      }),
    [props.model, props.projects, props.view, props.shut, props.hasFolded, props.hasUnfolded, props.needingCount],
  );
  const shown = useMemo(() => [...filterPalette(all, query).slice(0, 60), searchLine(query)], [all, query]);
  const at = resolvePaletteSelection(shown, selectedId);

  useEffect(() => {
    setSelectedId(null);
  }, [query]);

  useEffect(() => {
    ref.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [at, shown.length]);

  const choose = (action: PaletteAction) => {
    ref.current?.close();
    props.onPick(action);
  };

  return (
    <Dialog
      ref={ref}
      onClose={props.onClose}
      className="pal"
      aria-label="Command palette"
      onMouseDown={(e) => {
        if (e.target === ref.current) ref.current.close();
      }}
    >
      <div className="pal-in">
        <Input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls="pal-list"
          aria-activedescendant={shown[at] ? `pal-${at}` : undefined}
          aria-label="Jump to project, task, chat, or action"
          placeholder="Jump to a project, task, chat, or action…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.stopPropagation();
              ref.current?.close();
            } else if (e.key === 'ArrowDown' && shown.length) {
              e.preventDefault();
              setSelectedId(stepPaletteSelection(shown, selectedId, 1));
            } else if (e.key === 'ArrowUp' && shown.length) {
              e.preventDefault();
              setSelectedId(stepPaletteSelection(shown, selectedId, -1));
            } else if (e.key === 'Enter' && !e.nativeEvent.isComposing && at >= 0 && shown[at]) {
              e.preventDefault();
              choose(shown[at]!.action);
            }
          }}
        />
      </div>
      <div className="pal-list" id="pal-list" role="listbox" aria-label="Results">
        {shown.map((item, i) => (
          <button
            key={item.id}
            id={`pal-${i}`}
            type="button"
            tabIndex={-1}
            className="pal-row"
            role="option"
            aria-selected={i === at}
            onMouseMove={() => setSelectedId(item.id)}
            onClick={() => choose(item.action)}
          >
            <span className="pal-lead">
              {item.dot !== undefined ? (
                <Sign is={item.dot} />
              ) : item.kind === 'task' ? (
                <Icon name="branch" />
              ) : (
                <small>{KIND_LABEL[item.kind]}</small>
              )}
            </span>
            <span className="pal-main">
              <strong>{item.label}</strong>
              {item.sub && <small>{item.sub}</small>}
            </span>
            {item.account && <AccountIcon account={item.account} />}
            {item.shortcut && <kbd>{item.shortcut}</kbd>}
          </button>
        ))}
        {shown.length < 2 && <p className="note pal-empty">Nothing is called “{query.trim()}”.</p>}
      </div>
    </Dialog>
  );
}

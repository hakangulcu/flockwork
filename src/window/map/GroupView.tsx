// The frame of a group, with its name: it is dragged by it, and its tasks go along.
import { useLayoutEffect, useRef } from 'react';
import { IconButton, Input } from '../components/parts';
import type { MapActs } from './MapView';
import type { GroupBox } from './layout';

export function Group({ g, naming, act }: { g: GroupBox; naming: boolean; act: MapActs }) {
  return (
    <section className="frame" data-group={g.id} style={{ transform: `translate(${g.x}px,${g.y}px)`, width: g.w, height: g.h }} aria-label={g.name}>
      <header onContextMenu={(e) => act.groupMenu(e, g)}>
        <span className="same-size">
          {naming ? (
            <Name was={g.name} onDone={(name) => act.rename(g.id, name)} />
          ) : (
            <>
              <b title={`${g.name}\nDrag it to move the group with its tasks. Double-click to rename it.`} onDoubleClick={() => act.rename(g.id, null)}>
                {g.name}
              </b>
              <span>{g.tasks.length === 0 ? 'Drop a task here' : g.tasks.length === 1 ? '1 task' : `${g.tasks.length} tasks`}</span>
              <IconButton small icon="more" label={`More of ${g.name}`} title="More" aria-haspopup="menu" onClick={(e) => act.groupMenu(e, g)} />
            </>
          )}
        </span>
      </header>
    </section>
  );
}

// Empty or as before: the name stays.
function Name({ was, onDone }: { was: string; onDone(name: string): void }) {
  const field = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const end = (name: string) => {
    if (done.current) return;
    done.current = true;
    onDone(name.trim() === was ? '' : name.trim());
  };
  useLayoutEffect(() => field.current?.select(), []);
  return (
    <Input
      ref={field}
      aria-label="Name of the group"
      defaultValue={was}
      maxLength={80}
      onBlur={(e) => end(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== 'Escape') return;
        if (e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.stopPropagation(); // Escape closes nothing else
        end(e.key === 'Enter' ? e.currentTarget.value : '');
      }}
    />
  );
}

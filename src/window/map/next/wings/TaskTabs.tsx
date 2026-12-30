// The tasks of the project as a quiet row over the free map: a press shows one of them alone (focus.ts), and All brings the others back.
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Id } from '../../../../shared/protocol';
import { ENDED } from '../../../counts';
import { WorkSign } from '../../../calm/work';
import { Menu } from '../../../components/parts';
import type { Tab, TabSign } from './focus';

const BESIDE = 48; // px at both ends of the row
const CUT = 240; // px of one whose name is cut (values.css: .wt-name)
const RANK: readonly TabSign[] = ['asks', 'failed', 'ended', 'works', null];
const SAYS: Partial<Record<NonNullable<TabSign>, string>> = { asks: 'asks you', failed: 'failed', ended: ENDED };

// Which stand in the row, in their order as far as there is room. The one that is on always does. wide: px of each; more: of "2 more".
export function inRow(tabs: readonly Pick<Tab, 'id'>[], wide: readonly number[], more: number, on: Id | null, room: number): Id[] {
  const all = (n: number) => wide.slice(0, n).reduce((a, b) => a + b, 0);
  const ids = tabs.map((t) => t.id);
  if (all(tabs.length) <= room) return ids;
  const mine = ids.indexOf(on ?? '');
  let n = tabs.length - 1;
  while (n > 0 && all(n) + (mine >= n ? wide[mine]! : 0) + more > room) n--;
  return ids.filter((_, i) => i < n || i === mine);
}

// Each keeps the room of its sign: nothing in the row moves when a chat begins or ends.
const Inside = ({ sign, vendor, name }: Pick<Tab, 'sign' | 'name'> & Partial<Pick<Tab, 'vendor'>>) => (
  <>
    <span className="wt-sign">{sign && <WorkSign is={sign} vendor={sign === 'works' ? vendor : undefined} />}</span>
    <span className="wt-name">{name}</span>
  </>
);

// over: he holds a card over that one.
export function TaskTabs({ tabs, on, over, room, onPick }: { tabs: readonly Tab[]; on: Id | null; over: Id | null; room: number; onPick(id: Id | null): void }) {
  const measure = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState<number[]>([]);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const names = JSON.stringify(tabs.map((t) => [t.name, t.other]));
  useLayoutEffect(() => setWide([...measure.current!.children].map((c) => Math.ceil(c.getBoundingClientRect().width) + 2)), [names]);
  const [all = 0, more = 0, ...each] = wide;
  const seen = each.length === tabs.length ? inRow(tabs, each, more, on, room - BESIDE - all) : tabs.map((t) => t.id);
  const rest = tabs.filter((t) => !seen.includes(t.id)).sort((a, b) => RANK.indexOf(a.sign) - RANK.indexOf(b.sign));
  const worst = rest[0]?.sign === 'works' ? null : (rest[0]?.sign ?? null);
  return (
    <div className="wings-tabs" role="group" aria-label="Tasks on the map">
      <div className="wt-measure" ref={measure} aria-hidden="true" inert>
        <span className="wt">All</span>
        <span className="wt"><Inside sign={null} name={`${tabs.length} more`} /></span>
        {tabs.map((t) => <span key={t.id} className="wt" data-other={t.other || undefined}><Inside sign={null} name={t.name} /></span>)}
      </div>
      <button className="wt" aria-pressed={!on} onClick={() => onPick(null)}>All</button>
      {tabs.filter((t) => seen.includes(t.id)).map((t) => (
        <button key={t.id} className="wt" data-tab={t.id} data-other={t.other || undefined} data-over={over === t.id || undefined} aria-pressed={on === t.id} title={(wide[2 + tabs.indexOf(t)] ?? 0) >= CUT ? t.name : undefined} onClick={() => onPick(t.id)}>
          <Inside {...t} />
        </button>
      ))}
      {rest.length > 0 && (
        <button className="wt" aria-haspopup="menu" onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); setMenu({ x: b.left, y: b.bottom + 4 }); }}>
          <Inside sign={worst} name={`${rest.length} more`} />
        </button>
      )}
      {menu && createPortal(<Menu label="More tasks" at={menu} items={rest.map((t) => ({ label: [t.name, t.sign && SAYS[t.sign]].filter(Boolean).join(' · '), onPick: () => onPick(t.id) }))} onClose={() => setMenu(null)} />, document.body)}
    </div>
  );
}

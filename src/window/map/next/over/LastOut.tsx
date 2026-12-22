// Nobody is at work and nobody asks him: what came out last, on the line under the head of the map. A press opens it.
import { clockOf } from '../../../calm/parts';
import type { Model } from '../wings/model';
import { clean } from '../wings/text';
import './over.css';

interface Last {
  id: string; // the chat or the agent that said it
  at: number;
  text: string;
}
export function lastOut({ chats }: Pick<Model, 'chats'>): Last | null {
  const all = chats.flatMap((c): Last[] => {
    const [say, done] = [c.says.at(-1), c.done[0]];
    const result = done?.now.result && done.end !== null ? [{ id: done.id, at: done.end, text: clean(done.now.result) }] : [];
    return [...(say ? [{ id: c.id, at: say.at, text: say.text }] : []), ...result];
  });
  return all.reduce<Last | null>((last, x) => (last && last.at >= x.at ? last : x), null);
}

// Nothing for today: a result of Friday must not read as one of this morning.
function dayOf(at: number, now: number): string {
  const [then, today] = [new Date(at), new Date(now)];
  if (then.toDateString() === today.toDateString()) return '';
  return `${then.toLocaleDateString('en-GB', now - at < 6 * 86_400_000 ? { weekday: 'short' } : { day: 'numeric', month: 'short' })} `;
}

export function LastOut({ m, onOpen }: { m: Model; onOpen(id: string): void }) {
  const last = m.chats.some((c) => c.works || c.asks !== null) ? null : lastOut(m);
  return (
    last && (
      <button className="c-link ov-last" title={last.text} onClick={() => onOpen(last.id)}>
        <span>
          {dayOf(last.at, m.now)}
          {clockOf(last.at)}: {last.text}
        </span>
      </button>
    )
  );
}

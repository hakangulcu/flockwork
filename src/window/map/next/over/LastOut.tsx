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

export function LastOut({ m, onOpen }: { m: Model; onOpen(id: string): void }) {
  const last = m.chats.some((c) => c.works || c.asks !== null) || m.jobs.some((t) => t.now?.is === 'works') ? null : lastOut(m);
  return (
    last && (
      <button className="c-link ov-last" title={last.text} onClick={() => onOpen(last.id)}>
        <span>
          {clockOf(last.at)}: {last.text}
        </span>
      </button>
    )
  );
}

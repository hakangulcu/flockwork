// Under the head of the chat: what the app saw go wrong in its events (Chat.watched), each with the way to its place, until it is not true
// any more or he said "I know".
import type { Chat } from '../../shared/protocol';
import { literal } from '../../shared/literal';
import { watchedWords } from '../../shared/watched';
import { clock } from '../model';
import { watchedAt } from './around';
import type { SideProps } from './parts';

const MOST = 3;

export function WatchedLines({ s, c }: { s: SideProps; c: Chat }) {
  const all = c.watched ?? [];
  return all.slice(-MOST).map((w, i) => {
    const words = `${w.agent && w.kind !== 'lost' ? `Agent ${w.agent.name}: ` : ''}${watchedWords(w, (at) => clock(at, s.model.now))}`;
    return (
      <p key={w.id} className="s-words">
        <span>
          <button className="s-link literal" title={words} onClick={() => s.onGo(watchedAt(c, w))}>
            {literal(words)}
          </button>
        </span>
        <span>
          <button className="s-link" onClick={() => void s.run({ type: 'watched_known', chatId: c.id, finding: w.id }).catch(() => {})}>
            I know
          </button>
        </span>
        {!i && all.length > MOST && <span>{all.length - MOST} more before it</span>}
      </p>
    );
  });
}

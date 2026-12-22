// Why a chat asks for something and for whom, in quotes; where it runs and what it does stands with the request itself
// (requestAbout.ts). A chat can choose much of this text, so it shows with every sign that hides or turns the order written out.
import type { Id, RequestAbout } from '../../shared/protocol';
import { literal } from '../literal';

export function Why({ about: { why } }: { about: RequestAbout }) {
  return (
    why && (
      <div className="about quotes">
        <p className="quoted" title={literal(why.text)}>
          {why.from === 'call' ? 'Its reason' : 'It wrote before this'}: “<bdi>{literal(why.text)}</bdi>”
        </p>
      </div>
    )
  );
}

export function ForWhom({ about: { order, waits }, name }: { about: RequestAbout; name(id: Id): string }) {
  if (!order && !waits.length) return null;
  return (
    <div className="about quotes">
      {order && (
        <p className="quoted" title={literal(order.text)}>
          {order.from === 'user' ? 'You asked' : `${name(order.from)} asked`}: “<bdi>{literal(order.text)}</bdi>”
        </p>
      )}
      {waits.length > 0 && (
        <p className="quoted">
          {waits.map(name).join(', ')} {waits.length > 1 ? 'wait' : 'waits'} for its answer
        </p>
      )}
    </div>
  );
}

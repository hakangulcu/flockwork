// What the user needs to answer a permission request where they read it: above the command where it runs and why, below it
// what the app knows that it does, and for whom. A chat can choose much of this text, so it shows with every sign
// that hides or turns the order written out.
import type { Id, RequestAbout } from '../../shared/protocol';
import { literal } from '../literal';

export function WhereAndWhy({ about: { place, folder, branch, why } }: { about: RequestAbout }) {
  return (
    <div className="about">
      <p className="literal" title={literal(folder)}>
        {literal(place)}
        {branch && `, on ${literal(branch)}`}
      </p>
      {why && (
        <p className="one said" title={literal(why.text)}>
          {why.from === 'call' ? 'Its reason' : 'It wrote before this'}: “<bdi>{literal(why.text)}</bdi>”
        </p>
      )}
    </div>
  );
}

export function DoesAndFor({ about: { facts, order, waits }, name }: { about: RequestAbout; name(id: Id): string }) {
  if (!facts.length && !order && !waits.length) return null;
  return (
    <div className="about">
      {facts.map((f) => (
        <p key={f} className="does literal">
          {literal(f)}
        </p>
      ))}
      {order && (
        <p className="one said" title={literal(order.text)}>
          {order.from === 'user' ? 'You asked' : `${name(order.from)} asked`}: “<bdi>{literal(order.text)}</bdi>”
        </p>
      )}
      {waits.length > 0 && (
        <p className="one said">
          {waits.map(name).join(', ')} {waits.length > 1 ? 'wait' : 'waits'} for its answer
        </p>
      )}
    </div>
  );
}

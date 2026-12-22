// What the user needs to answer a permission request where they read it: where it runs and what the app knows that it does,
// and in quotes why and for whom. A chat can choose much of this text, so it shows with every sign that hides or turns the
// order written out.
import { NOT_ALL, type Id, type RequestAbout } from '../../shared/protocol';
import { literal } from '../literal';
import type { ReadWith } from './WholeRequest';

export const factsOf = ({ facts, tellsAll }: RequestAbout): string[] => [...facts, ...(tellsAll ? [] : [NOT_ALL])];

// The same for a box that must be read to its end before Allow.
export const readWith = (about: RequestAbout | undefined): ReadWith | undefined => about && { place: about.place + (about.branch ? `, on ${about.branch}` : ''), facts: factsOf(about) };

// By this an Allow knows that something else stands beside it now: git may answer while it is open.
export const knownOf = (about: RequestAbout | undefined): string => (about ? [about.place, ...factsOf(about)].join(' ') : '');

// Where it runs and what it does: with its command, all that one must have seen before Allow.
export const Known = ({ about }: { about: RequestAbout | undefined }) =>
  about && (
    <div className="about">
      <Place about={about} />
      <Facts about={about} />
    </div>
  );

export function Place({ about: { place, folder, branch } }: { about: RequestAbout }) {
  return (
    <p className="literal" title={literal(folder)}>
      {literal(place)}
      {branch && `, on ${literal(branch)}`}
    </p>
  );
}

export function Facts({ about }: { about: RequestAbout }) {
  return factsOf(about).map((f) => (
    <p key={f} className={f === NOT_ALL ? undefined : 'fact literal'}>
      {literal(f)}
    </p>
  ));
}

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

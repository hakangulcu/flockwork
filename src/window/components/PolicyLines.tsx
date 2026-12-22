// The company's rules in Settings, above the user's own: read from a file that only an administrator writes, so nothing here
// can be changed.
import type { PolicyState } from '../../shared/protocol';
import { Line } from './line';
import { MessageBar } from './parts';

export function PolicyLines({ policy }: { policy: PolicyState | null | undefined }) {
  if (!policy) return null;
  const from = (
    <>
      Fixed by your company in <code>{policy.file}</code>. {policy.note}
      {policy.weak && ' This file can be changed without an administrator, so its rules can be changed too.'}
    </>
  );
  return (
    <>
      {policy.problem && <MessageBar tone="stuck">{policy.problem[0]!.toUpperCase() + policy.problem.slice(1)}.</MessageBar>}
      {policy.lines.map((l) => (
        <Line key={l.words} words={l.words} hint="Fixed by your company." about={from}>
          {l.value} (fixed)
        </Line>
      ))}
    </>
  );
}

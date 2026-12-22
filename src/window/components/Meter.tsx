// How full a chat's context is, how many jobs it had, and whether its prompt cache still holds.
import { LOCAL_CONTEXT_BLOCK_PCT, LOCAL_CONTEXT_WARN_PCT } from '../../shared/local';
import type { Chat } from '../../shared/protocol';
import { Model, jobsText, tok } from '../model';

export function Meter({ model, c, jobs }: { model: Model; c: Chat; jobs: number }) {
  const pct = model.ctxPct(c);
  const heat = model.heat(c);
  const isLocal = model.account(c.accountId).provider === 'local';
  const warn = pct != null && (isLocal ? pct >= LOCAL_CONTEXT_WARN_PCT : pct > 80);
  const ctxTitle =
    isLocal && pct != null && pct >= LOCAL_CONTEXT_BLOCK_PCT
      ? `Context is at ${pct}%: other chats will not send new work here. You can keep writing, or start fresh with a summary.`
      : isLocal && pct != null && pct >= LOCAL_CONTEXT_WARN_PCT
        ? `Context is at ${pct}%: consider starting fresh with a summary soon.`
        : undefined;
  return (
    <div className={'ctx' + (warn ? ' full' : '')} title={ctxTitle}>
      <span>Context</span>
      {pct == null && c.contextTokens ? (
        <span className="tok">{tok(c.contextTokens)}</span>
      ) : (
        <>
          <u>
            <i style={{ width: `${pct ?? 0}%` }} />
          </u>
          <span>{pct == null ? '?' : `${pct}%`}</span>
        </>
      )}
      <span>{jobsText(jobs)}</span>
      {heat && (
        <span
          className={'heat ' + heat}
          title={
            heat === 'warm'
              ? 'Warm: the prompt cache is still fresh, so the next message is cheaper'
              : 'Cold: the prompt cache has expired, so the next message reads the whole chat again at full price'
          }
        >
          {heat}
        </span>
      )}
    </div>
  );
}

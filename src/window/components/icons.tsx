import type { Account } from '../../shared/protocol';
import { COLORS } from '../model';

export type IconName = Account['look']['icon'] | 'branch' | 'chevron';

const PATHS: Record<IconName, React.ReactNode> = {
  briefcase: (
    <>
      <rect x="2" y="5" width="12" height="8.5" rx="1.5" />
      <path d="M6 5V3.2h4V5M2 9h12" />
    </>
  ),
  person: (
    <>
      <circle cx="8" cy="5.2" r="2.6" />
      <path d="M2.8 13.8c.5-3.2 2.6-4.4 5.2-4.4s4.7 1.2 5.2 4.4" />
    </>
  ),
  star: <path d="M8 1.5c.6 4.1 2.4 5.9 6.5 6.5-4.1.6-5.9 2.4-6.5 6.5-.6-4.1-2.4-5.9-6.5-6.5 4.1-.6 5.9-2.4 6.5-6.5Z" />,
  circle: <circle cx="8" cy="8" r="5.5" />,
  branch: (
    <>
      <circle cx="4.5" cy="3.5" r="1.5" />
      <circle cx="4.5" cy="12.5" r="1.5" />
      <circle cx="11.5" cy="5.5" r="1.5" />
      <path d="M4.5 5v6M11.5 7c0 2.5-3 2.5-6.5 4" />
    </>
  ),
  chevron: <path d="M5.5 3.5 10.5 8l-5 4.5" />,
};

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="ic" viewBox="0 0 16 16" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}

// "Claude Work" reads as "Work" where space is short; other names stay whole.
export const shortName = (a: Account) => (a.name.startsWith('Claude ') ? a.name.slice(7) : a.name);

export const accColor = (a: Account) => COLORS[a.look.color];

// The account in words, with its icon and colour.
export function Own({ account, full }: { account: Account; full?: boolean }) {
  return (
    <span className="own" style={{ '--c': accColor(account) } as React.CSSProperties}>
      <Icon name={account.look.icon} />
      {full ? account.name : shortName(account)}
    </span>
  );
}

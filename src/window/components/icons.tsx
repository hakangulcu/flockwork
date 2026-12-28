import type { Account } from '../../shared/protocol';
import { Sign } from '../calm/parts';
import { COLORS } from '../model';
import { NEXT } from '../state/pages';

export type IconName = Account['look']['icon'] | 'branch' | 'chevron' | 'down' | 'up' | 'close' | 'more' | 'plus' | 'minus' | 'back' | 'trail' | 'info' | 'full' | 'stop' | 'small' | 'side' | 'list';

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
  diamond: <path d="M8 1.8 14.2 8 8 14.2 1.8 8Z" />,
  circle: <circle cx="8" cy="8" r="5.5" />,
  server: (
    <>
      <rect x="2.5" y="2.5" width="11" height="4.5" rx="1.2" />
      <rect x="2.5" y="9" width="11" height="4.5" rx="1.2" />
      <circle cx="5" cy="4.75" r="0.7" />
      <circle cx="5" cy="11.25" r="0.7" />
    </>
  ),
  branch: (
    <>
      <circle cx="4.5" cy="3.5" r="1.5" />
      <circle cx="4.5" cy="12.5" r="1.5" />
      <circle cx="11.5" cy="5.5" r="1.5" />
      <path d="M4.5 5v6M11.5 7c0 2.5-3 2.5-6.5 4" />
    </>
  ),
  trail: (
    <>
      <circle cx="3.5" cy="3.5" r="1.5" />
      <path d="M3.5 5v7.5H8M3.5 8H8M10.5 3.5h3M10.5 8h3M10.5 12.5h3" />
    </>
  ),
  info: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 7.3v3.5M8 5.1v.01" />
    </>
  ),
  chevron: <path d="M5.5 3.5 10.5 8l-5 4.5" />,
  down: <path d="M3.5 6 8 10.5 12.5 6" />,
  up: <path d="M3.5 10 8 5.5 12.5 10" />,
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  more: <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth="2.2" />,
  plus: <path d="M8 3v10M3 8h10" />,
  minus: <path d="M3 8h10" />,
  full: <path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9" />,
  stop: <rect x="3.5" y="3.5" width="9" height="9" rx="1.5" fill="currentColor" stroke="none" />,
  small: (
    <>
      <rect x="1.8" y="3" width="12.4" height="10" rx="1.6" />
      <rect x="8.4" y="8" width="3.8" height="3" rx="0.6" fill="currentColor" />
    </>
  ),
  side: (
    <>
      <rect x="1.8" y="3" width="12.4" height="10" rx="1.6" />
      <path d="M9.8 3v10" />
    </>
  ),
  list: (
    <>
      <rect x="1.8" y="3" width="12.4" height="10" rx="1.6" />
      <path d="M6.2 3v10" />
    </>
  ),
  back: <path d="M7 3.5 2.5 8 7 12.5M2.5 8h11" />,
};

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className={`ic ic-${name}`} viewBox="0 0 16 16" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}

const stripProvider = (name: string): { prefix: 'Claude' | 'Gemini' | null; rest: string } => {
  if (name.startsWith('Claude ')) return { prefix: 'Claude', rest: name.slice(7).trim() };
  if (name.startsWith('Gemini ')) return { prefix: 'Gemini', rest: name.slice(7).trim() };
  return { prefix: null, rest: name };
};

// "Claude Work" -> "Work" and "Gemini Personal" -> "Personal" where space is short,
// unless the suffix has no letters (e.g. "Gemini 2" -> "Gem 2") or collides with another account.
export function shortName(a: Pick<Account, 'id' | 'name'>, all?: readonly Pick<Account, 'id' | 'name'>[]): string {
  const { prefix, rest } = stripProvider(a.name);
  if (!prefix || !rest) return a.name;
  if (!/\p{L}/u.test(rest)) return prefix === 'Gemini' ? `Gem ${rest}` : a.name;
  if (all && all.some((o) => o.id !== a.id && stripProvider(o.name).rest.toLowerCase() === rest.toLowerCase())) {
    return prefix === 'Gemini' ? `Gem ${rest}` : a.name;
  }
  return rest;
}

// On the new pages a colour says whose model it is, and only that.
const OF_VENDOR: Record<string, string> = { claude: 'var(--c-claude)', gemini: 'var(--c-gemini)', codex: 'var(--c-codex)' };
type Looks = Pick<Account, 'look'> & Partial<Pick<Account, 'provider'>>;
export const accColor = (a: Looks) => (NEXT ? (OF_VENDOR[a.provider ?? ''] ?? 'var(--c-ink2)') : COLORS[a.look.color]);
export const Mark = ({ account: a }: { account: Looks }) => (NEXT ? <Sign vendor={a.provider ?? null} size={12} /> : <Icon name={a.look.icon} />);

// The account in words, with its icon and colour.
export function Own({ account, full, all }: { account: Account; full?: boolean; all?: readonly Pick<Account, 'id' | 'name'>[] }) {
  return (
    <span className="own" style={{ '--c': accColor(account) } as React.CSSProperties}>
      <Mark account={account} />
      {full ? account.name : shortName(account, all)}
    </span>
  );
}

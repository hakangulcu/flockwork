// The one line below a setting: what the choice means. Given with the setting, else the start of its explanation.
import type { ReactNode } from 'react';

const ONE_LINE = 130;

export function hintOf(hint: string | undefined, about: ReactNode): string | null {
  if (hint) return hint;
  if (typeof about !== 'string') return null;
  if (about.length <= ONE_LINE) return about;
  const end = about.search(/[.!?] /);
  return end < 0 ? about : about.slice(0, end + 1);
}

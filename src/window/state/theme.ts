// Light or dark: like the Mac, or as the user chose it, also after a restart. look.css has both.
import { useSyncExternalStore } from 'react';
import { read, write } from './sizes';

export type Theme = 'mac' | 'light' | 'dark';

const KEY = 'look:theme';
const known = (raw: unknown): Theme => (raw === 'light' || raw === 'dark' ? raw : 'mac');

let theme = known(read(KEY));
const listeners = new Set<() => void>();

function show(): void {
  const root = globalThis.document?.documentElement;
  if (!root) return;
  if (theme === 'mac') delete root.dataset.theme;
  else root.dataset.theme = theme;
}
show(); // before the first picture

export const themeNow = (): Theme => theme;
export function setTheme(next: Theme): void {
  theme = known(next);
  write(KEY, theme === 'mac' ? null : theme);
  show();
  for (const l of listeners) l();
}
export const useTheme = (): Theme =>
  useSyncExternalStore((l) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  }, themeNow, themeNow);

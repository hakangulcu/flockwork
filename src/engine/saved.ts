// What the app keeps as JSON in its settings. A value that is damaged, or an entry of it, counts as missing: it must not keep
// the engine from starting.
import type { Store } from './store.js';

export function saved(store: Pick<Store, 'setting'>, key: string): unknown {
  try {
    return JSON.parse(store.setting(key) ?? 'null');
  } catch {
    return null;
  }
}

export const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const isText = (v: unknown): v is string => typeof v === 'string';
export const isNumber = (v: unknown): v is number => Number.isFinite(v);

export const listOf = <T>(v: unknown, fits: (x: unknown) => x is T): T[] => (Array.isArray(v) ? v.filter(fits) : []);
export const mapOf = <T>(v: unknown, fits: (x: unknown) => x is T): Record<string, T> =>
  Object.fromEntries(Object.entries(isMap(v) ? v : {}).filter((e): e is [string, T] => fits(e[1])));

import type { Body, Ground, Move, Places, Ties } from './types';

export const GROUND: Ground = { gap: 56, spare: 24, flow: 'down', aspect: 1.8 };

export function settle(bodies: readonly Body[], ties: Ties, before: Places = {}, ground: Partial<Ground> = {}): Places {
  throw new Error('not yet');
}
export function tidy(bodies: readonly Body[], ties: Ties, before: Places = {}, ground: Partial<Ground> = {}): { places: Places; moves: Move[] } {
  throw new Error('not yet');
}

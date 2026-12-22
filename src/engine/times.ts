// Times in the app's sentences, written as the window writes them: English words, the hours as this Mac is set. The app says how
// (main/times.ts); the engine's own environment can lack a language, or hold one that its sentences are not in.
import { zoneNow } from './zone.js';

function told(at: number, day: Intl.DateTimeFormatOptions): string {
  const as = process.env.ORCHESTRATOR_TIMES || 'en';
  const twelve = new Intl.DateTimeFormat(as, { hour: 'numeric' }).resolvedOptions().hour12;
  return new Date(at).toLocaleString(as, { ...day, hour: twelve ? 'numeric' : '2-digit', minute: '2-digit', timeZone: zoneNow() });
}

const dateOf = (at: number): number => Date.parse(new Date(at).toLocaleDateString('en-CA', { timeZone: zoneNow() }));

// The time today, with its weekday within 6 days, with its date beyond that.
export function clock(at: number, now: number): string {
  const days = Math.round((dateOf(at) - dateOf(now)) / 86_400_000);
  return told(at, !days ? {} : Math.abs(days) <= 6 ? { weekday: 'short' } : { month: 'short', day: 'numeric' });
}

export const dayClock = (at: number): string => told(at, { weekday: 'short' });

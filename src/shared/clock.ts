// How the pages write a time, one way for all of them.

const MIN = 60_000;
// The locale that times are written in: the Mac's own way, told at the start, else the browser's. 04:00 or 4:00 AM.
let times: string | undefined;
let time: Intl.DateTimeFormatOptions;
const written = new Map<string, string>(); // the pages say the same times again at each event, and writing one is slow
export function tellTimesAs(locale?: string): void {
  times = locale;
  written.clear();
  const twelve = new Intl.DateTimeFormat(times, { hour: 'numeric' }).resolvedOptions().hour12;
  time = { hour: twelve ? 'numeric' : '2-digit', minute: '2-digit' };
}
tellTimesAs();
// When something was: the time today, with its weekday within the last 6 days, with its date before that.
export function clock(iso: string, now = Date.now()): string {
  const [at, today] = [new Date(iso), new Date(now)];
  const days = Math.round((new Date(today).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000);
  const how = !days ? 'time' : days > 0 && days <= 6 ? 'weekday' : 'date'; // worked out anew each time: at midnight it changes
  const key = `${how} ${Math.floor(at.getTime() / MIN)} ${at.getTimezoneOffset()}`; // he may take the Mac to another time zone
  let says = written.get(key);
  if (says === undefined) {
    says = how === 'time' ? at.toLocaleTimeString(times, time) : at.toLocaleString(times, { ...(how === 'weekday' ? { weekday: 'short' } : { month: 'short', day: 'numeric' }), ...time });
    if (written.size >= 5000) written.clear();
    written.set(key, says);
  }
  return says;
}
// Formats a future limit reset time: "at 16:00" today, weekday + time within 6 days, month + day + time beyond that.
export function resetTime(iso: string, now = Date.now(), timeZone?: string): string {
  const tz = timeZone ? { timeZone } : {};
  const dayOf = (ms: number) => {
    const parts = new Intl.DateTimeFormat('en-CA', { ...tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms));
    const n = (k: string) => Number(parts.find((p) => p.type === k)?.value ?? 0);
    return Date.UTC(n('year'), n('month') - 1, n('day'));
  };
  const targetMs = Date.parse(iso);
  const diffDays = Math.round((dayOf(targetMs) - dayOf(now)) / 86_400_000);
  const date = new Date(targetMs);
  if (diffDays === 0) return `at ${date.toLocaleTimeString(times, { ...tz, ...time })}`;
  if (diffDays > 0 && diffDays <= 6) return date.toLocaleString(times, { ...tz, weekday: 'short', ...time });
  return date.toLocaleString(times, { ...tz, month: 'short', day: 'numeric', ...time });
}

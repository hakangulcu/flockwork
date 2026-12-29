import { describe, expect, it } from 'vitest';
import type { ProjectDay } from '../../shared/protocol';
import { askedSince, axisOf, barsOf, roomOf, type Worker } from './day';

const DAY = new Date(2026, 4, 6).getTime();
const at = (hour: string) => DAY + (Number(hour.slice(0, 2)) * 60 + Number(hour.slice(3))) * 60_000;
const hm = (t: number) => `${String(new Date(t).getHours()).padStart(2, '0')}:${String(new Date(t).getMinutes()).padStart(2, '0')}`;
// "a 09:00-09:30 10:00-now"
const NOW = at('14:00');
const day = (...chats: string[]): ProjectDay => ({
  projectId: 'p',
  from: '',
  to: new Date(NOW).toISOString(),
  chats: chats.map((c) => {
    const [chatId, ...spans] = c.split(' ');
    return { chatId: chatId!, spans: spans.map((s) => ({ from: new Date(at(s.slice(0, 5))).toISOString(), to: new Date(s.endsWith('now') ? NOW : at(s.slice(6))).toISOString(), ...(s.endsWith('now') ? { open: true as const } : {}) })) };
  }),
});
const piece = (key: string, is: Worker['is'] = 'over', more: Partial<Worker> = {}): Worker => ({ key, name: key.toUpperCase(), chats: [key], is, at: null, failed: null, ...more });
const drawn = (d: ProjectDay, workers: Worker[], now = NOW) =>
  barsOf(d, workers, { from: at('08:00'), to: now, hours: [] }, (id) => (id === 'gone' ? 'An old one' : undefined)).map((b) => `${b.lane} ${b.name} ${hm(b.from)}-${hm(b.to)} ${b.is}`);
const said = (d: ProjectDay, workers: Worker[]) => barsOf(d, workers, { from: at('08:00'), to: NOW, hours: [] }, () => undefined).map((b) => `${b.is} ${hm(b.since)}-${hm(b.until)}`);

describe('the strip of the day', () => {
  it('is one line for a piece with all its chats, and has as many on top of each other as went on at once', () => {
    expect(drawn(day('a 09:00-09:30 11:00-11:30', 'a2 09:20-10:00 10:02-10:30', 'b 09:10-09:40', 'c 10:32-11:20'), [piece('a', 'over', { chats: ['a', 'a2'] }), piece('b'), piece('c')])).toEqual([
      '0 A 09:00-10:30 over',
      '1 B 09:10-09:40 over',
      '1 C 10:32-11:20 over', // less than three minutes behind A
      '0 A 11:00-11:30 over',
    ]);
  });

  it('says how each stands now: at work until now, yellow from when it asks him, red where it failed', () => {
    const all = drawn(day('a 13:00-now', 'b 12:00-13:40', 'c 11:00-12:20', 'd 13:30-now'), [piece('a', 'works'), piece('b', 'asks', { at: at('13:30') }), piece('c', 'over', { failed: at('12:20') }), piece('d')], at('14:10'));
    expect(all.filter((x) => !x.endsWith('over')).map((x) => x.slice(2))).toEqual(['C 12:20-12:22 failed', 'A 13:00-14:10 works', 'B 13:30-14:10 asks']);
    expect(all.filter((x) => x.endsWith('over')).map((x) => x.slice(2))).toEqual(['C 11:00-12:20 over', 'B 12:00-13:30 over', 'D 13:30-14:00 over']); // D ended since: no line for what nobody read
  });

  it('marks a failure and cuts nothing off: what went on after it is there, also beside a question', () => {
    const chats = { chats: ['coder', 'reviewer'], failed: at('10:00') };
    const all = day('coder 09:00-10:00', 'reviewer 10:40-now');
    expect(said(all, [piece('t', 'works', chats)])).toEqual(['over 09:00-10:00', 'failed 10:00-10:00', 'works 10:40-14:00']);
    expect(said(all, [piece('t', 'asks', { ...chats, at: at('13:00') })])).toEqual(['over 09:00-10:00', 'failed 10:00-10:00', 'over 10:40-13:00', 'asks 13:00-14:00']);
  });

  it('goes on until now only as long as it was read lately: the Mac may have slept', () => {
    const until = (now: string) => barsOf(day('a 13:00-now'), [piece('a', 'works')], { from: at('08:00'), to: at(now), hours: [] }, () => undefined).map((b) => `${b.is} ${hm(b.until)}`);
    expect([until('14:05'), until('22:00')]).toEqual([['works 14:05'], ['over 14:00']]);
  });

  it('knows the true times beside those that it draws', () => {
    const d = day('a 09:00-09:01');
    expect([drawn(d, [piece('a')]), said(d, [piece('a')])]).toEqual([['0 A 09:00-09:02 over'], ['over 09:00-09:01']]);
  });

  it('keeps the name of a chat that is gone, and draws none that nobody knows', () => {
    expect(drawn(day('gone 09:00-10:00', 'x 09:00-10:00'), [])).toEqual(['0 An old one 09:00-10:00 over']);
  });

  it('leaves out the shortest when more than eight went on at once, never one that asks', () => {
    const many = Array.from({ length: 10 }, (_, i) => `k${i} 12:00-13:${10 + i}`);
    const all = drawn(day(...many, 'q 12:00-12:05'), [...many.map((_, i) => piece(`k${i}`)), piece('q', 'asks', { at: at('12:05') })]);
    expect(new Set(all.map((x) => x[0])).size).toBe(8);
    expect(all.filter((x) => x.endsWith('asks'))).toHaveLength(1);
    expect(all.some((x) => x.includes('K0 '))).toBe(false);
    expect(all.some((x) => x.includes('K9 '))).toBe(true);
    // Who works comes before who asks.
    const full = drawn(day(...many.map((x) => x.replace(/-.*/, '-now'))), [...many.slice(0, 8).map((_, i) => piece(`k${i}`, 'works')), piece('k8', 'asks', { at: at('12:00') }), piece('k9', 'asks', { at: at('12:00') })]);
    expect([full.length, full.filter((x) => x.endsWith('works')).length]).toEqual([8, 8]);
  });

  it('begins for all projects with the first work of the day, and has the day before until an hour has passed', () => {
    const days = [day('a 08:20-09:00'), day('b 07:40-08:00 13:00-now')];
    expect(askedSince(days, NOW)).toBe(DAY);
    expect([askedSince(days, at('08:10')), askedSince([], NOW)]).toEqual([new Date(2026, 4, 5).getTime(), new Date(2026, 4, 5).getTime()]);
    const axis = axisOf(days, DAY, NOW)!;
    expect([hm(axis.from), ...axis.hours.map((h) => hm(h.at))]).toEqual(['07:40', '08:00', '09:00', '10:00', '11:00', '12:00', '13:00']);
    expect(axisOf(days, DAY, new Date(2026, 4, 7, 9).getTime())!.hours.length).toBeLessThan(10); // a long one names fewer hours
    expect(axisOf([day()], DAY, NOW)).toBeNull();
  });

  it('has its room before the engine answers, and never needs more of it then', () => {
    const axis = { from: at('08:00'), to: NOW, hours: [] };
    const workers = [piece('a'), piece('b'), piece('c', 'works'), piece('old')];
    const room = (read: ProjectDay | null, known: ProjectDay) => roomOf(read, known, workers, axis, () => undefined);
    const known = day('a 09:00-09:30', 'b 11:00-11:20', 'c 13:00-now');
    expect([room(null, known), roomOf(null, day(), [piece('old')], axis, () => undefined)]).toEqual([3, 0]);
    // What was read before says it better, with what the window knows of since then.
    expect([room(day('a 09:00-09:30', 'b 09:10-11:20', 'c 13:00-now'), known), room(day('a 09:00-09:30'), day('a 13:10-13:20', 'c 13:00-now'))]).toEqual([2, 2]);
    const lines = barsOf(day('a 09:00-13:10', 'b 11:00-11:20', 'c 13:00-now', 'old 09:00-10:00'), workers, axis, () => undefined, 1);
    expect(lines.map((b) => [b.lane, b.name])).toEqual([[0, 'OLD'], [0, 'B'], [0, 'C']]);
  });

  it('has a line for each job, by the times of its agents, and the one who leads it goes on while a job works', () => {
    const iso = (hour: string) => new Date(at(hour)).toISOString();
    const ran = (from: string, to?: string) => ({ startedAt: iso(from), endedAt: to ? iso(to) : null, lastAt: iso(to ?? '13:59'), state: to ? ('done' as const) : ('working' as const) });
    const first = ran('10:07', '11:21');
    const second = ran('12:40');
    const tax = piece('tax', 'over', { chats: [], job: true, agents: [first] });
    const bank = piece('bank', 'works', { chats: [], job: true, agents: [{ ...second, startedAt: iso('09:00'), wokenAt: iso('12:40') }] });
    // Its own turn was over at 10:30.
    const all = drawn(day('lead 10:00-10:30'), [piece('lead', 'works', { agents: [first, second] }), tax, bank], at('14:01'));
    expect(all.map((x) => x.slice(2)).sort()).toEqual(['BANK 12:40-14:01 works', 'LEAD 10:00-11:21 over', 'LEAD 12:40-14:01 works', 'TAX 10:07-11:21 over']);
  });

  it('leaves out jobs before pieces, also those at work', () => {
    const jobs = Array.from({ length: 9 }, (_, i) => piece(`j${i}`, 'works', { chats: [], job: true, agents: [{ startedAt: new Date(at('12:00')).toISOString(), endedAt: null, state: 'working' }] }));
    const all = drawn(day('a 12:00-12:30', 'b 12:00-12:20'), [...jobs, piece('a'), piece('b')]);
    expect([all.length, all.filter((x) => / [AB] /.test(x)).length]).toEqual([8, 2]);
  });
});

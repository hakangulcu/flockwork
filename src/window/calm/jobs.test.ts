// The jobs of agents on Home, in All projects and in the list: the same ones below the same chat, and nothing else changes for them. What
// a job is and how it stands: shared/jobs.test.ts.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { jobsLine, jobsOf, type JobNow } from '../../shared/jobs';
import type { AppState, Chat } from '../../shared/protocol';
import { countOf } from '../counts';
import { withAfarDay } from '../demo/afar-day';
import { makeDemo } from '../demo/data';
import { homeNow, piecesOf } from '../home-new/brought';
import { HomeNew } from '../home-new/HomeNew';
import { Model } from '../model';
import { columnsOf, goesOf } from '../projects/columns';
import { initialState, reduce, type ClientState } from '../state/reducer';
import { shownOf } from './jobs';
import { hold, listOf, opensItself } from './list/pieces';

const NOW = new Date(2026, 11, 17, 15, 0).getTime();
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const dayOf = (which: string): ClientState => withAfarDay(makeDemo(NOW), which, NOW).events.reduce(reduce, initialState);
const modelOf = (s: ClientState, app: AppState = s.app!) => new Model(app, s.transcripts, new Set(), NOW, s.answered);
const leadOf = (app: AppState, x: Partial<Chat>): AppState => ({ ...app, chats: app.chats.map((c) => (c.name === 'Faults before the sale' ? { ...c, ...x } : c)) });
const withJobs = (app: AppState, to: (jobs: NonNullable<AppState['projects'][number]['jobs']>) => typeof jobs | undefined): AppState => ({ ...app, projects: app.projects.map((p) => (p.jobs ? { ...p, jobs: to(p.jobs) } : p)) });
const listed = (m: Model) => listOf(m).groups.flatMap((g) => g.pieces).find((p) => p.name === 'Faults before the sale')!;
const drawn = (m: Model) => {
  const none = () => {};
  return renderToStaticMarkup(createElement(HomeNew, { model: m, conn: {} as never, since: ago(600), noAccount: null, opened: null, side: 700, covered: 0, onOpen: none, onMap: none, onAll: none, onAct: none, onMerges: none }));
};
const wordsOf = (html: string) => html.replace(/<[^>]+>/g, '|').split('|').filter(Boolean);
const rowOf = (html: string, name: string) => wordsOf(html.split(/(?=<li)/).find((x) => x.includes('data-job') && x.includes(`>${name}<`)) ?? '');

it('stands below the same chat on all three pages, in one order, and says it in the words of the map', () => {
  const s = dayOf('jobsmany');
  const m = modelOf(s);
  const lead = m.chats.find((c) => c.name === 'Faults before the sale')!;
  const there = jobsOf(m.app, lead.id, NOW).stand;
  const home = piecesOf(m).find((p) => p.jobs)!;
  const column = columnsOf(m).find((c) => c.id === 'p-shop')!;
  const kids = listed(m).kids.filter((k) => k.kind === 'job');
  const names = (jobs: readonly JobNow[]) => jobs.map((j) => j.key).sort();
  expect([home.chatId, names(home.jobs!), names(column.works[0]!.jobs!), kids.map((k) => k.key.slice(2)).sort()]).toEqual([lead.id, names(there), names(there), names(there)]);
  const html = drawn(m);
  expect(wordsOf(html).join('')).toContain(jobsLine(there));
  // Who fails first, then at work, without a report, and three of the finished ones; one line has the others.
  const [names3, more] = [kids.filter((k) => !k.behind).map((k) => k.name), listed(m).kids.find((k) => k.kind === 'more')!];
  expect(names3).toEqual(['Mails go out twice', 'Order number on the bill', 'Coupons with an end', 'Bank answers late', 'Gift card counts only once', 'Empty basket after a week', 'Tax is rounded once', 'Empty search', 'Back from the bank']);
  expect([...html.matchAll(/data-job="true"[^]*?class="cw-name"[^>]*>([^<]+)</g)].map((x) => x[1])).toEqual(names3);
  expect([more.name, more.title()]).toEqual(['7 more jobs finished', '7 more jobs finished · 3 pull requests open']);
  expect(html).toContain('7 more jobs finished · 3 pull requests open');
  expect([rowOf(html, 'Coupons with an end').slice(1), rowOf(html, 'Tax is rounded once').slice(1, 2)]).toEqual([[expect.stringMatching(/^Since /), 'Reading coupon.ts'], ['Pull request 231 open']]);
});

it('keeps a chat at work while a job of it goes on, and is no result, no chat and no failure of its own', () => {
  const s = dayOf('jobs');
  const rests = leadOf(s.app!, { state: 'finished_unread', step: null, lastTurnAt: ago(7) });
  const m = modelOf(s, rests);
  const of = (x: Model) => piecesOf(x).find((p) => p.name === 'Faults before the sale')!;
  expect([of(m).is, listed(m).is, listed(m).end, columnsOf(m)[0]!.works.some((p) => p.name === 'Faults before the sale')]).toEqual(['works', 'works', '5 jobs', true]);
  // In the list it keeps the place of its order when its own turn ends.
  expect(listed(m).last).toBe(listed(modelOf(s)).last);
  // With the last job it comes to its result, and that is one.
  const ended = modelOf(s, withJobs({ ...rests, chats: rests.chats.map((c) => (c.name === 'Faults before the sale' ? { ...c, agents: c.agents!.map((a) => ({ ...a, state: 'done' as const, endedAt: a.endedAt ?? ago(3) })) } : c)) }, (jobs) => jobs.map((j) => (j.state === 'working' ? { ...j, state: 'finished' as const, since: ago(3) } : j))));
  expect(listed(ended).end).not.toBe('5 jobs');
  expect([of(ended).is, homeNow(ended, piecesOf(ended), ago(600)).pieces.filter((p) => p.out?.isNew && p.name === 'Faults before the sale').length]).toEqual(['rests', 1]);
  // The numbers of the chats, the tabs and the head of the project are those without jobs.
  const without = modelOf(s, withJobs(s.app!, () => undefined));
  const all = modelOf(s);
  expect(countOf(all)).toEqual(countOf(without));
  expect(goesOf(columnsOf(all)[0]!, NOW)).toEqual({ ...goesOf(columnsOf(without)[0]!, NOW), jobs: '3 jobs at work' });
});

it('leaves a request with the chat as it was, says which job asks, and has no button of its own', () => {
  const s = dayOf('jobsask');
  const m = modelOf(s);
  // All of the command, and the same answers in the same place; Allow comes when it was seen to fit. The jobs are shut, so the next lane stays where it is.
  const laneOf = (x: Model) => wordsOf(drawn(x)).slice(4, 9);
  const without = laneOf(modelOf(s, withJobs(s.app!, () => undefined)));
  expect(without).toEqual(['Wants to run a command', expect.any(String), 'npm run try-bank -- --slow', 'Read all of it', 'Do not allow']);
  expect(laneOf(m)).toEqual(['Its job Bank answers late wants to run a command', ...without.slice(1)]);
  expect(wordsOf(drawn(m)).slice(9, 13)).toEqual(['3 agents at work', '5 jobs: 1 asks you, 2 at work, 1 finished, ', '1 failed', 'At work']);
  const asks = listed(m).kids.find((k) => k.name === 'Bank answers late')!;
  expect([asks.says!(), asks.job!.opens]).toEqual([{ end: '4 min', tone: 'asks' }, { kind: 'chat', id: listed(m).chats[0] }]);
  // Two requests at once: nobody knows which one is of the job.
  const two = leadOf(s.app!, { openRequests: ['r2', 'r3'].map((requestId) => ({ requestId, question: 'x' })) });
  expect(piecesOf(modelOf(s, two)).flatMap((p) => p.waits.map((w) => w.job))).toEqual([undefined]);
});

it('changes no place while he looks, and says what is so now', () => {
  const s = dayOf('jobsmany');
  const jobs = jobsOf(s.app!, modelOf(s).chats.find((c) => c.name === 'Faults before the sale')!.id, NOW).stand;
  const was = shownOf(jobs, null, false);
  const [first, ...others] = jobs.filter((j) => j.is === 'works');
  const now = [...jobs.filter((j) => j !== first), { ...first!, is: 'finished' as const, at: ago(0) }, { ...others[0]!, key: 'comes in' }];
  const held = shownOf(now, was, true);
  expect(held.rows.map((r) => [r.job.key, r.tall])).toEqual(was.rows.map((r) => [r.job.key, r.tall]));
  expect(held.rows.find((r) => r.job.key === first!.key)!.job.is).toBe('finished');
  expect(shownOf(now, was, false).rows.map((r) => r.job.key)).toContain('comes in');
  // The same in the list: one that finishes does not go behind the line.
  const list = listOf(modelOf(s));
  const next = listOf(modelOf(s, withJobs(s.app!, (all) => all.map((j) => (j.name === 'Bank answers late' ? { ...j, state: 'finished' as const, since: ago(300) } : j)))));
  const rows = (l: typeof list) => l.groups[0]!.pieces[0]!.kids.map((k) => [k.key, !!k.behind]);
  expect(rows(hold(next, list))).toEqual(rows(list));
  expect(rows(next)).not.toEqual(rows(list));
});

it('opens a chat in the list by itself once, never one that he shut', () => {
  const s = dayOf('jobsday');
  const list = listOf(modelOf(s));
  const { key } = listed(modelOf(s));
  expect(opensItself(list, {})).toEqual([key]); // not the one whose jobs all ended
  expect([opensItself(list, { [key]: false }), opensItself(list, { [key]: true })]).toEqual([[], []]);
});

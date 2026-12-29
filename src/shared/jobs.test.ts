import { expect, it } from 'vitest';
import { clock } from './clock.js';
import { agentsBeside, jobsLine, jobsOf, moreFinished, moreLine, type JobNow } from './jobs.js';
import type { MapState } from './map-data.js';
import type { AgentJob, Chat, ChatAgent, JobPull } from './protocol.js';

const NOON = new Date().setHours(12, 0, 0, 0);
const at = (min: number) => new Date(NOON - min * 60_000).toISOString(); // so many minutes before noon today
const agent = (id: string, x: Partial<ChatAgent> = {}): ChatAgent => ({ id, parentId: null, callId: `c-${id}`, name: id, kind: '', state: 'done', step: null, startedAt: at(100), endedAt: at(30), ...x });
const works = (step: string, startedAt = at(100)): Partial<ChatAgent> => ({ state: 'working', step, endedAt: null, startedAt });
const pull = (number: number, state: JobPull['state'] = 'open'): JobPull => ({ repo: 'mira-k/shop', number, url: `https://github.com/mira-k/shop/pull/${number}`, title: null, state });
const job = (branch: string, state: AgentJob['state'], x: Partial<AgentJob> = {}): AgentJob => ({ branch, name: branch, leadId: 'lead', agents: [{ chatId: 'lead', id: branch }], doer: branch, state, since: at(30), went: { started: at(100) }, pull: null, ...x });
const chat = (id: string, agents: ChatAgent[], words: object = { orderAt: at(60), orderBy: 'user' }) => ({ id, projectId: 'shop', agents, words }) as Chat;
const state = (jobs: AgentJob[] | undefined, ...chats: Chat[]) => ({ chats, projects: [{ id: 'shop', ...(jobs ? { jobs } : {}) }], tasks: [], messages: [], removedChats: [], pairs: [] }) as unknown as MapState;
const names = (jobs: JobNow[]) => jobs.map((j) => j.name);

it('says of a job how it stands, what it does and what is known of its branch', () => {
  const s = state(
    [
      job('late-answer', 'working', { doer: 'late-answer', agents: ['reader', 'late-answer', 'try'].map((id) => ({ chatId: 'lead', id })), pushed: true }),
      job('gift', 'working', { agents: ['gift', 'older', 'newer'].map((id) => ({ chatId: 'lead', id })), pull: pull(230, 'merged') }), // a new round after the merge
      job('asking', 'asks', { asks: 'It wants to run: npm run try-bank' }),
      job('mails', 'failed', { unnamed: true }),
      job('week', 'no_report', { gone: true }),
      job('cut', 'stopped'),
      job('tax', 'pull_open', { pull: pull(231), pushed: true }),
      job('bill', 'merged', { pull: pull(226, 'merged') }),
      job('untold', 'finished', { pull: pull(7, null) }), // GitHub was not asked
    ],
    chat('lead', [
      ...[agent('reader', works('Reading')), agent('late-answer', works('Editing wait.ts')), agent('try')],
      ...[agent('gift'), agent('older', works('Older')), agent('newer', works('Newer', at(20)))],
      ...[agent('asking', works('Running')), agent('mails', { state: 'failed', result: 'The test mail server did not start.' }), agent('week'), agent('cut', { state: 'stopped' })],
      ...[agent('tax', { result: '1,200 old bills come out to the cent.' }), agent('bill'), agent('untold')],
    ]),
  );
  const { stand, more } = jobsOf(s, 'lead', NOON);
  expect(more).toEqual([]);
  expect(stand.map((j) => [j.key, j.is, j.word, j.does, j.pull?.text ?? null, j.branch, j.agents.map((a) => a.id).join(' '), j.atWork])).toEqual([
    ['shop/reader', 'works', 'At work', 'Editing wait.ts', 'Pushed', 'late-answer', 'late-answer reader try', 2],
    ['shop/gift', 'works', 'At work', 'Newer', 'Pull request 230 merged', 'gift', 'gift older newer', 2],
    ['shop/asking', 'asks', 'Asks you', 'Wants to run a command: npm run try-bank', null, 'asking', 'asking', 1],
    ['shop/mails', 'failed', `Failed ${clock(at(30))}`, 'The test mail server did not start.', null, null, 'mails', 0],
    ['shop/week', 'silent', `Ended ${clock(at(30))}`, 'It ended without a report.', null, null, 'week', 0],
    ['shop/cut', 'silent', `Ended ${clock(at(30))}`, 'It ended without a report.', null, 'cut', 'cut', 0],
    ['shop/tax', 'finished', `Finished ${clock(at(30))}`, '1,200 old bills come out to the cent.', 'Pull request 231 open', 'tax', 'tax', 0],
    ['shop/bill', 'merged', `Merged ${clock(at(30))}`, null, 'Pull request 226', 'bill', 'bill', 0],
    ['shop/untold', 'finished', `Finished ${clock(at(30))}`, null, 'Pull request 7', 'untold', 'untold', 0],
  ]);
});

it('keeps with the lead what works, what ended since his last order, and what ended today with an open pull request', () => {
  const early = { since: at(90) }; // before the order
  const jobs = [
    job('works', 'working', early),
    job('failed-before', 'failed', { ...early, pull: pull(1) }),
    job('open', 'pull_open', { ...early, pull: pull(2) }),
    job('open-yesterday', 'pull_open', { since: at(24 * 60), pull: pull(3) }),
    job('merged-before', 'merged', { ...early, pull: pull(4, 'merged') }),
    job('failed', 'failed'),
    job('of-another', 'working', { leadId: 'other' }),
  ];
  const { stand, more } = jobsOf(state(jobs, chat('lead', []), chat('other', [])), 'lead', NOON);
  expect(names(stand)).toEqual(['works', 'open', 'failed']);
  expect(names(more)).toEqual(['failed-before', 'open-yesterday', 'merged-before']);
  // What another chat wrote to the lead is no order of his.
  const told = chat('lead', [], { orderAt: at(10), orderBy: 'chat', userAt: at(60) });
  expect(names(jobsOf(state(jobs, told), 'lead', NOON).stand)).toEqual(['works', 'open', 'failed']);
});

it('leaves an agent with its chat unless a job that is shown has it', () => {
  const lead = chat('lead', [agent('reads'), agent('tax'), agent('lost')]);
  const s = state([job('tax', 'finished'), job('lost', 'finished', { leadId: 'gone' })], lead);
  expect(agentsBeside(s, lead).map((a) => a.id)).toEqual(['reads', 'lost']);
  const without = state(undefined, lead);
  expect(agentsBeside(without, lead)).toBe(lead.agents);
  expect([jobsOf(without, 'lead'), jobsLine([])]).toEqual([{ stand: [], more: [] }, '']);
});

it('says several jobs in one line', () => {
  const of = (...jobs: AgentJob[]) => jobsOf(state(jobs, chat('lead', [])), 'lead', NOON).stand;
  const [a, b, c] = ['a', 'b', 'c'] as const;
  expect(jobsLine(of(job(a, 'working'), job(b, 'failed'), job(c, 'pushed'), job('d', 'working'), job('e', 'asks')))).toBe('5 jobs: 1 asks you, 2 at work, 1 finished, 1 failed');
  expect(jobsLine(of(job(a, 'merged'), job(b, 'pull_open', { pull: pull(1) }), job(c, 'pull_open', { pull: pull(2) })))).toBe('3 jobs finished · 2 pull requests open');
  expect(jobsLine(of(job(a, 'failed')))).toBe('1 job failed');
  expect(jobsLine(of(job(a, 'stopped'), job(b, 'no_report')))).toBe('2 jobs ended without a report');
  expect(jobsLine(of(job(a, 'stopped'), job(b, 'finished')))).toBe('2 jobs: 1 finished, 1 without a report');
  expect(moreFinished(of(job(a, 'merged', { pull: pull(3, 'merged') }), job(b, 'pull_open', { pull: pull(1) })))).toBe('2 more jobs finished · 1 pull request open');
  expect(moreLine(of(job(a, 'merged', { pull: pull(3, 'merged') }), job(b, 'pull_open', { pull: pull(1) }), job(c, 'failed'), job('d', 'no_report')))).toEqual({ text: '4 more jobs ended', failed: '1 failed', rest: '1 without a report · 1 pull request open · 1 merged' });
});

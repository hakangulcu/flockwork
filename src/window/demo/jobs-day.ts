// Jobs of agents, each in a worktree and on a branch of its own, for the days of afar-day.ts: ?afar=jobs, jobsday (a full day), jobsask
// (an agent of one asks) and jobsmany. Every name and word here is made up.
import type { AgentJob, AgentJobState, ChatAgent, Id, TranscriptItem } from '../../shared/protocol';

export const JOB_DAYS = ['jobs', 'jobsday', 'jobsask', 'jobsmany'];

type Of = [name: string, is: ChatAgent['state'], does?: string, at?: number]; // at: when it ended, else when it last gave a sign
export interface JobSpec {
  branch: string | null; // null: it still has the name that its CLI gave it
  state: AgentJobState;
  at: number; // minutes since it stands so
  went: [started: number, changed?: number | undefined, pushed?: number | undefined, opened?: number | undefined, merged?: number | undefined];
  pull?: number;
  asks?: string;
  agents: [Of, ...Of[]]; // the first one does the job
  said?: string; // the rest of its report. Of one at work the app knows no words
  asked?: string;
}

const done = (branch: string, name: string, at: number, x: Partial<JobSpec> = {}, does = 'The page has the new words, and its tests pass.'): JobSpec => ({
  branch,
  state: x.pull ? 'pull_open' : 'finished',
  at,
  went: x.pull ? [at + 13, at + 11, at + 1, at, x.state === 'merged' ? at : undefined] : [at + 13, at + 11],
  agents: [[name, 'done', does, at]],
  ...x,
});

export const WORDS: JobSpec[] = [
  done('words-basket', 'Words of the basket', 44, { pull: 226 }),
  done('words-bill', 'Words of the bill', 41, { pull: 227 }),
  done('words-mails', 'Words of the mails', 38, { pull: 228 }),
  done('words-help', 'Words of the help page', 35),
];

export function faults(day: string): JobSpec[] {
  const bank: JobSpec = {
    ...{ branch: 'late-answer', state: 'working', at: 49, went: [49, 41] },
    agents: [
      ['Bank answers late', 'working', 'Editing wait.ts', 1],
      ['Read how the bank answers', 'done', 'It answers in 2 seconds, and in 40 when it is late.', 38],
      ['Find all calls to the bank', 'done', 'Seven places call it. Two of them never stop waiting.', 35],
      ['Try a slow bank', 'working', 'Running the tests of the bank', 2],
      ['Try a bank that never answers', 'working', 'Reading bank.test.ts', 1],
      ['Read the change', 'working', 'Reading wait.ts', 1],
    ],
    asked: 'When the bank answers late, the page waits without an end. Give it an end, and tell the buyer what happens with the order.',
  };
  const five: JobSpec[] = [
    {
      ...{ branch: 'gift-card-once', state: 'working', at: 50, went: [50, 43] },
      agents: [['Gift card counts only once', 'working', 'Running the tests of the checkout', 1], ['Find all places that take a gift card', 'done', 'Four places take one. Only the checkout counts it.', 44], ['Try it with two pages open', 'working', 'Opening the second page', 2], ['Read the change', 'working', 'Reading gift.ts', 1]],
      asked: 'A gift card can be used twice when two pages are open. It may count only once.',
    },
    {
      ...{ branch: 'tax-rounding', state: 'pull_open', at: 8, went: [51, 44, 9, 8], pull: 231 },
      agents: [['Tax is rounded once', 'done', '1,200 old bills come out to the cent.', 8], ['Count old bills again', 'done', '1,200 of 1,200 bills are the same as on paper.', 14], ['Read the change', 'done', 'Nothing to change.', 11]],
      said: 'Tax is rounded once now, at the end of the bill, and no longer for each line. The tests pass.',
      asked: 'Tax is rounded for each line and then once more for the bill. Round it once, at the end. Count old bills again to show that they come out right.',
    },
    day === 'jobsask' ? { ...bank, state: 'asks', at: 4, asks: 'It wants to run: npm run try-bank -- --slow' } : bank,
    { branch: 'mails-once', state: 'failed', at: 21, went: [48, 30], agents: [['Mails go out twice', 'failed', 'The test mail server did not start.', 21]], asked: 'Some buyers get the mail of their order twice. Find out why, and mend it.' },
    { branch: null, state: 'working', at: 4, went: [4], agents: [['Order number on the bill', 'working', 'Reading bill.ts', 1], ['Find all bills', 'working', 'Searching for bills', 1]], asked: 'The bill has no order number. Put it under the date.' },
  ];
  if (day !== 'jobsmany') return five;
  const small = ['Basket keeps its order', 'Address on two lines', 'Sum in the mail', 'Free delivery from 50', 'Names with accents', 'Print in black', 'Sizes in the list', 'Back from the bank', 'Empty search'];
  const early = ['Old coupons', 'Photos too large', 'Dead links', 'Sort by date', 'Time zones', 'Help texts', 'Login on two devices', 'Late parcels', 'Return label', 'Unused styles', 'Stock on the page', 'Slow search', 'Address book', 'Colours of the bill', 'Two footers'];
  const slug = (name: string) => name.toLowerCase().replace(/ /g, '-');
  return [
    ...early.map((name, i) => done(slug(name), name, 400 - 9 * i, { pull: 190 + i, state: 'merged' }, 'It is mended, and the tests pass.')), // before his last order
    ...small.map((name, i) => done(slug(name), name, 43 - i, { pull: 210 + i, state: i % 2 ? 'pull_open' : 'merged' }, 'It is mended, and the tests pass.')),
    ...five,
    { branch: 'coupon-end', state: 'working', at: 12, went: [12, 9], agents: [['Coupons with an end', 'working', 'Reading coupon.ts', 1]] },
    { branch: 'basket-week', state: 'no_report', at: 16, went: [30, 27], agents: [['Empty basket after a week', 'done', undefined, 16], ['Read the change', 'done', 'One line can go.', 18]] },
  ];
}

// What the engine says of them: its agents in the chat, the jobs of the project, and the lines of those agents.
export function jobsOn(leadId: Id, specs: readonly JobSpec[], ago: (min: number) => string): { agents: ChatAgent[]; jobs: AgentJob[]; lines: [number, TranscriptItem][] } {
  const [agents, lines]: [ChatAgent[], [number, TranscriptItem][]] = [[], []];
  const jobs = specs.map((spec, i): AgentJob => {
    const { state, at, went, pull, said, asked = spec.agents[0][0], agents: [[title]] } = spec;
    const [started, changed, pushed, opened, merged] = went;
    const ids = spec.agents.map((_, k) => `${leadId}-j${i}a${k}`);
    const path = `/Users/demo/code/web-shop/.claude/worktrees/agent-${i}`;
    spec.agents.forEach(([name, is, does, last = at], k) => {
      const works = is === 'working';
      const callId = `c-${ids[k]}`;
      const began = Math.max(started - 2 * k, last);
      agents.push({
        ...{ id: ids[k]!, callId, parentId: k ? ids[0]! : null, name, kind: 'general-purpose', state: is, step: works ? (does ?? null) : null },
        ...{ startedAt: ago(began), endedAt: works ? null : ago(last), lastAt: ago(last) },
        ...(!works && does ? { result: does } : {}),
        ...(k ? { within: path } : { worktree: { path, branch: `worktree-agent-${i}`, depth: 1, ...(changed ? { changedAt: ago(changed) } : {}) } }),
      });
      const text = [does, k ? '' : said].filter(Boolean).join(' ');
      lines.push([began, { type: 'tool_call', callId, name: 'Agent', input: { description: name, prompt: k ? `${name}.` : asked }, subagentOf: k ? `c-${ids[0]}` : null }]);
      if (!works) lines.push([last, { type: 'subagent', callId, status: is === 'failed' ? 'failed' : 'done', description: name, ...(text ? { text } : {}) }]);
    });
    return {
      ...{ branch: spec.branch ?? `worktree-agent-${i}`, name: title, leadId, agents: ids.map((id) => ({ chatId: leadId, id })), doer: ids[0]!, state, since: ago(at) },
      ...(spec.asks ? { asks: spec.asks, asksIn: leadId } : {}),
      went: { started: ago(started), ...(changed ? { changed: ago(changed) } : {}), ...(pushed ? { pushed: ago(pushed) } : {}), ...(opened ? { opened: ago(opened) } : {}), ...(merged ? { merged: ago(merged) } : {}) },
      ...(spec.branch ? {} : { unnamed: true as const }),
      ...(pushed ? { pushed: true as const } : {}),
      pull: pull ? { repo: 'demo/app', number: pull, url: `https://github.com/demo/app/pull/${pull}`, title, state: merged ? 'merged' : 'open' } : null,
    };
  });
  return { agents, jobs, lines };
}

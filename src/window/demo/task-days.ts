// Tasks to look at one by one (?task=work, waits, ready, conflict, finished, review, answers, passed, many or bare opens that one at the right): every
// name and word here is made up.
import type { Chat, EngineEvent, Id, MergeState, Message, Project, SameWork, Task, TranscriptItem } from '../../shared/protocol';
import { heard } from '../../shared/says';
import type { DemoData } from './data';
import { answersPull, passedNews, passedPull } from './pull-day';
import { alone, clashed, early, MEANWHILE, noGh, silent, together } from './meanwhile-day';
import { finishedStory, type Finished } from './trail';
import { UNHEARD, unheardDay } from './unheard-day';

const MIN = 60_000;
export const TASK_DAYS = ['work', 'waits', 'ready', 'conflict', 'finished', 'review', 'answers', 'passed', 'many', 'bare'] as const;

const SPLIT: Finished = { order: 'Refunds fail for orders that were paid with two cards. Find out why, mend it, and tell me when it is ready.', question: 'Which card gets its money back first?', said: 'The one that was charged first', files: ['src/refunds/split.ts', 'test/split.test.ts', 'docs/refunds.md'], tests: 'npm test -- split', last: 'A refund now goes back over all cards of an order, the one charged first at the beginning. The last card gets what is left, so the cents add up. Three cases have a test that failed before.\n\n**Not tried for real:** all of it ran against the test mode of the payment provider. No real card was charged.\n\nI did not look at orders that are older than the second card provider.' };
const LIMIT: Finished = { order: 'Let one shop send at most so many requests a minute, and say so in the docs.', question: 'How many requests a minute may one shop send?', said: '300', files: ['src/api/limit.ts', 'test/limit.test.ts', 'docs/api.md'], tests: 'npm test -- limit', last: 'One shop can send 300 requests a minute. The next one gets a clear answer with the time to wait.' };
const CARGO: Finished = { order: 'Kargo sayfasını dört ekran boyutunda da düzgün göster. Uzun adresler taşmasın.', question: 'Uzun adresler iki satıra mı bölünsün, kısalsın mı?', said: 'İki satıra bölünsün', files: ['src/pages/kargo.tsx', 'test/kargo.test.ts', 'docs/ekranlar.md'], tests: 'npm test -- kargo', last: 'Kargo sayfası dört boyutta da düzgün görünüyor. Uzun adresler iki satıra bölünüyor.' };

export function withTaskDay(data: DemoData, now = Date.now()): DemoData {
  const snap = data.events[0];
  if (snap?.type !== 'snapshot') return data;
  const ago = (min: number) => new Date(now - min * MIN).toISOString();
  const project = (id: Id, name: string): Project => ({ id, name, repoPath: `/Users/demo/code/${name}`, baseBranch: 'main', setupCommand: null, copyFiles: [] });
  const base = snap.state.chats[0]!;
  const [events, messages, chats, tasks]: [EngineEvent[], Message[], Chat[], Task[]] = [[], [], [], []];
  const merges: Record<Id, Partial<MergeState>> = {};
  const make = (id: (typeof TASK_DAYS)[number], name: string, x: { of?: Finished; ended?: number; upTo?: number; coder?: Partial<Chat>; more?: TranscriptItem[]; task?: Partial<Task>; merge?: Partial<MergeState> }) => {
    const cwd = `/Users/demo/.orchestrator/worktrees/${id}`;
    const chat = (who: string, accountId: Id, more: Partial<Chat>): Chat => ({
      ...base, id: `td-${id}-${who.toLowerCase().replace(' ', '-')}`, name: who, accountId, projectId: 'p-shop', taskId: `td-${id}`, parentId: null, isCoder: false, cwd, sessionId: `demo-${id}-${who}`, model: snap.state.accounts.find((a) => a.id === accountId)!.models[0]!.id,
      state: 'idle', waitingFor: null, step: null, agents: undefined, unread: false, openRequests: undefined, needs: undefined, limitResetsAt: null, quietSince: null, words: undefined, found: null, closedAt: null, openElsewhere: false, createdAt: ago(240), lastTurnAt: ago(x.ended ?? 1), ...more,
    });
    const lead = chat('Lead', 'acc-work', {});
    const coder = chat('Backend engineer', 'acc-gemini', { parentId: lead.id, isCoder: true, ...x.coder });
    const story = x.of ? finishedStory(x.of, lead, coder, now, x.ended ?? 1) : { messages: [], events: [] };
    const cut = now - (x.upTo ?? 0) * MIN;
    const told = story.events.filter((e) => e.type === 'transcript' && Date.parse(e.event.at) <= cut);
    const seq = told.filter((e) => e.type === 'transcript' && e.event.chatId === coder.id).length;
    told.push(...(x.more ?? []).map((item, i): EngineEvent => ({ type: 'transcript', event: { chatId: coder.id, seq: seq + i + 1, at: ago(1), item } })));
    for (const c of [lead, coder]) for (const e of told) if (e.type === 'transcript' && e.event.chatId === c.id) c.words = heard(c.words, e.event.item, e.event.at, e.event.seq);
    if (x.upTo) lead.state = 'waiting_for_chat';
    if (x.upTo) lead.waitingFor = coder.id;
    chats.push(lead, coder);
    messages.push(...story.messages.filter((m) => Date.parse(m.at) <= cut).map((m): Message => (x.upTo && m.kind === 'ask' ? { ...m, status: 'delivered' } : m)));
    events.push(...told);
    tasks.push({ id: `td-${id}`, projectId: 'p-shop', name, status: 'open', baseBranch: 'main', worktreePath: cwd, branch: `task/${id}`, codeBranch: `task/${id}`, codeWorktreePath: cwd, coderChatId: coder.id, suggestedBy: null, reason: null, log: [{ at: ago(240), level: 'info', text: `Made the worktree at ${cwd} on task/${id}.` }], createdAt: ago(240), ...x.task });
    merges[`td-${id}`] = x.merge ?? { step: 'ready' };
  };
  const busy = { state: 'working', step: { text: 'Running npm test -- limit', since: ago(1) } } as const;
  make('work', 'Rate limits', { of: LIMIT, ended: -18, upTo: 0.01, coder: busy, task: { meanwhile: early(ago) }, merge: { step: 'blocked', blocker: { text: '"Backend engineer" is still at work', items: [], fix: 'It can be merged once it is done.', ask: null } } });
  make('waits', 'Clean up old orders', { of: { ...SPLIT, order: 'Take the orders from before 2019 out of the copy of the shop, and tell me how many there were.' }, ended: -14, upTo: 0.01, coder: { state: 'needs_permission', accountId: 'acc-personal' }, more: [{ type: 'permission_request', requestId: 'td-p', tool: 'Bash', input: { command: 'psql "$SHOP_COPY" -f scripts/remove-orders-before-2019.sql' } }], merge: { step: 'empty' } });
  make('ready', 'Refunds over two cards', { of: SPLIT, ended: 12, task: { meanwhile: alone(ago) }, merge: { step: 'ready', behind: true } });
  make('conflict', 'Kargo sayfası dört boyutta', { of: CARGO, ended: 34, task: { meanwhile: clashed(ago, 'src/pages/adres-satırı.tsx', 'src/pages/kargo.tsx') }, merge: { step: 'conflict', behind: true, conflicts: ['src/pages/kargo.tsx', 'src/pages/adres-satırı.tsx'] } });
  make('review', 'Short answers', { of: LIMIT, ended: 70, task: { meanwhile: noGh(ago) }, merge: { way: 'push', base: 'origin/main', step: 'pushed', link: 'https://github.com/demo/app/compare/main...task/review?expand=1' } });
  const pushed = (id: string) => ({ way: 'push', base: 'origin/main', step: 'pushed', link: `https://github.com/demo/app/compare/main...task/${id}?expand=1` }) as const;
  const answers = answersPull(ago(6));
  const pulls = { 'td-answers': answers.said, 'td-passed': passedPull(ago(3)) };
  make('answers', 'Refunds in two parts', { of: SPLIT, ended: 45, task: { pull: { repo: 'demo/app', number: 212 }, pullNews: answers.news, meanwhile: together(ago, 'td-answers-backend-engineer') }, merge: pushed('answers') });
  make('passed', 'Limits for each shop', { of: LIMIT, ended: 50, task: { pull: { repo: 'demo/app', number: 208 }, pullNews: passedNews(ago(3)), meanwhile: silent(ago) }, merge: pushed('passed') });
  make('finished', 'Price rounding', { of: { ...LIMIT, order: 'Round prices only once, at the end.', question: 'Half up, or half to even?', said: 'Half up', last: 'Prices are rounded once, half up, when the bill is written.' }, ended: 190, task: { status: 'done', worktreePath: null, codeWorktreePath: null, log: [{ at: ago(180), level: 'info', text: 'Removed the worktree; nothing in it was unsaved. The branch task/finished stays.' }] }, merge: { step: 'landed' } });
  make('many', 'Upgrade the payment library to version 5 and move every shop that still uses the old way to pay', { of: { ...SPLIT, order: `${SPLIT.order} `.repeat(9) }, ended: 20, more: [{ type: 'user_text', text: 'Now run the tests of every shop on its own.', from: 'user' } as TranscriptItem, ...Array.from({ length: 40 }, (_, i): TranscriptItem[] => [{ type: 'tool_call', callId: `m${i}`, name: 'Bash', input: { command: `npm test -- src/shops/shop-${i + 1}-with-a-rather-long-name.test.ts` }, subagentOf: null }, { type: 'tool_result', callId: `m${i}`, ok: i % 9 !== 4, text: i % 9 === 4 ? 'FAIL  expected 501 to equal 500' : '      Tests  9 passed (9)' }]).flat()], merge: { step: 'ready' } });
  make('bare', 'Gift cards', { merge: { step: 'empty' } });
  const which = new URLSearchParams(globalThis.location?.search).get('meanwhile'); // here: another task alone
  if (which) for (const t of tasks) if (t.status === 'open') t.meanwhile = MEANWHILE[which]?.(ago, t.coderChatId!);
  const quiet = new URLSearchParams(globalThis.location?.search).get('unheard') ?? '';
  for (const t of tasks) if (t.status === 'open') t.unheard = UNHEARD[quiet]?.(ago, t) ?? unheardDay(ago, t);
  const pair: SameWork = { id: 'tasks td-many td-ready', kind: 'tasks', sides: [{ chatId: 'td-ready-backend-engineer', taskId: 'td-ready' }, { chatId: 'td-many-backend-engineer', taskId: 'td-many' }], files: ['src/refunds/split.ts'], fileCount: 1, since: ago(25) };
  const state = { ...snap.state, projects: [project('p-shop', 'web-shop'), project('p-bot', 'help-bot')], tasks, chats, messages, messagesHidden: 0, pairs: [], removedChats: [], rules: snap.state.rules.filter((r) => r.scope.level === 'app'), ...(which === 'here' || which === 'many' ? { sameWork: [pair] } : {}) };
  return { ...data, events: [{ type: 'snapshot', state }, ...events], live: [[]], older: [], tick: undefined, merges, pulls };
}

// Before the window draws: the side has that task open, on whatever page shows first.
export function openTaskDay(which: string): void {
  const path = [{ kind: 'task', id: `td-${TASK_DAYS.find((d) => d === which) ?? 'ready'}` }];
  sessionStorage.setItem('side:paths', JSON.stringify({ home: path, all: path, 'p-shop': path }));
}

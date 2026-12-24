// Invented days for the small window (?small=usual and the other names below): nobody's real work. The demo is always connected: 'offline' is for the tests.
import type { Account, AppState, Chat, ChatWords, EngineEvent, Id, Task, TranscriptItem } from '../../shared/protocol';
import { heard } from '../../shared/says';
import type { DemoData } from './data';

export const SMALL_DAYS = ['usual', 'none', 'quiet', 'one', 'many', 'crowd', 'broken', 'project', 'long', 'turkish', 'night', 'offline', 'first'] as const;
export type SmallDay = (typeof SMALL_DAYS)[number];

type Kind = 'question' | 'permission' | 'failed' | 'silent' | 'suggested' | 'works' | 'limit' | 'new' | 'left' | 'seen' | 'seen-failed' | 'seen-stopped';
interface Item {
  p: string; // the project
  name: string;
  is: Kind;
  min: number; // since when, or how long ago it ended
  text?: string; // the question or the command
  end?: 'merge' | 'asks'; // what is left to do
}
const MIN = 60_000;
const HOUR = 60;
const DAY = 24 * HOUR;
const P = ['Parcel rates', 'Phone app', 'Shop search', 'Docs site', 'Invoices', 'Photo import'];
const of = (p: number, name: string, is: Kind, min: number, text?: string, end?: Item['end']): Item => ({ p: P[p]!, name, is, min, text, end });

const ASKS = [
  of(0, 'Fix the parcel price at weight boundaries', 'question', 12, 'Which rounding should half cents use: up, or to the even number?'),
  of(1, 'Move orders to the new API', 'permission', 3, 'npm run migrate -- --only orders --dry-run'),
  of(4, 'Import of the bank file', 'failed', 26, 'The CLI ended with code 137'),
  of(3, 'Add a page about refunds', 'suggested', 41, 'Three customers asked for it this week.'),
  of(2, 'Filters in the address', 'question', 55, 'Should an old link without filters still open the first page?'),
  of(5, 'Read the place from the picture', 'silent', 18, 'Reading 212 files'),
  of(0, 'Labels for Norway', 'question', 64, 'May I use the short address?'),
  of(1, 'Sign in with a code', 'permission', 71, 'npm run login-test'),
  of(4, 'Reminder after 14 days', 'question', 80, 'Who gets the reminder when there are two addresses?'),
  of(2, 'Typing errors in long words', 'permission', 95, 'npm run index -- --all'),
  of(3, 'New order of the chapters', 'question', 130, 'Keep the old addresses of the pages?'),
  of(5, 'Smaller previews', 'question', 190, 'Is 240 px enough for the list?'),
];
const WORKS = [
  of(0, 'Table of zones for 2027', 'works', 34),
  of(0, 'Second carrier for islands', 'works', 8),
  of(1, 'Push messages in the background', 'works', 125),
  of(2, 'Measure the first page', 'works', 17),
  of(0, 'Tests for the new prices', 'works', 52),
  of(1, 'Dark look for the order page', 'works', 21),
  of(1, 'Fewer requests at the start', 'works', 5),
  of(4, 'One layout for all invoices', 'works', 48),
  of(5, 'Read raw files', 'works', 66),
  of(3, 'Pictures for the first steps', 'works', 11),
];
const NEWS = [
  of(0, 'Weight limits per country', 'new', 15, undefined, 'merge'),
  of(1, 'Undo for deleted orders', 'new', 32),
  of(2, 'Search in the names of brands', 'new', 60, 'Shall small brands come last?', 'asks'),
  of(3, 'Shorter page about accounts', 'new', 83),
  of(4, 'Number of the next invoice', 'new', 109, undefined, 'merge'),
  of(5, 'Faster reading of large folders', 'new', 142),
];
const LEFT = of(2, 'Synonyms for colours', 'left', 27 * HOUR, undefined, 'merge'); // opened already, but not merged
const OLD = ['Sort the table of zones', 'Offline list of orders', 'Synonyms for sizes', 'Page about limits', 'Round the totals', 'Dates from old photos', 'Clean up the settings', 'Remove the old login', 'Faster first page', 'Check the links', 'Send reminders by mail', 'Find double pictures'];
const AGO = [3 * HOUR, 4.5 * HOUR, 5.2 * HOUR, DAY + 3 * HOUR, DAY + 5 * HOUR, 2 * DAY, 3 * DAY, 4 * DAY];
const seen = (n: number, project?: number): Item[] => Array.from({ length: n }, (_, i) => of(project ?? (i * 5 + 2) % 6, `${OLD[i % 12]}${i > 11 ? ` (${1 + Math.floor(i / 12)})` : ''}`, 'seen', AGO[Math.min(7, Math.floor(i / 2))]! + i));

const GEMINI = ['Move orders to the new API', 'Add a page about refunds', 'Second carrier for islands', 'Dark look for the order page', 'Undo for deleted orders', 'Number of the next invoice', 'Sort the table of zones', 'Dates from old photos', 'Check the links', 'Görüşme özetlerini müşteri kartına yaz', 'Dönem sonu notlarının içe aktarılması'];
const REVIEWED = ['Weight limits per country', 'Table of zones for 2027']; // by a chat on Gemini
const L = 'Fix the price of parcels at the boundaries between two weights for all carriers, countries and islands';
const LP = 'Parcel rates and delivery times for all carriers of the shop, with the old tables from 2019 to 2024';

const DAYS: Record<SmallDay, Item[]> = {
  usual: [...ASKS.slice(0, 2), ...WORKS.slice(0, 4), ...NEWS.slice(0, 3), LEFT, ...seen(12)],
  none: [...WORKS.slice(0, 4), ...NEWS.slice(0, 2), LEFT, ...seen(12)],
  quiet: seen(12),
  one: [ASKS[0]!, ...WORKS.slice(0, 3), NEWS[0]!, ...seen(8)],
  many: [...ASKS.slice(0, 4), ...WORKS, ...NEWS, ...seen(24)],
  crowd: [...ASKS, ...WORKS, ...NEWS, ...seen(24)],
  broken: [ASKS[2]!, ASKS[5]!, ...WORKS.slice(0, 3), NEWS[1]!, ...seen(8), of(1, 'Faster start of the app', 'seen-failed', 4 * HOUR, 'The CLI ended with code 1'), of(4, 'Second layout for invoices', 'seen-stopped', 5 * HOUR)],
  project: [...ASKS.slice(0, 2), ...WORKS.slice(0, 4), ...NEWS.slice(0, 3), ...seen(9, 0)].map((x) => ({ ...x, p: P[0]! })),
  long: [{ ...ASKS[0]!, p: LP, name: L }, { ...ASKS[1]!, name: L }, { ...WORKS[0]!, p: LP, name: L }, { ...WORKS[1]!, p: LP, name: L.slice(8) }, WORKS[2]!, { ...NEWS[0]!, p: LP, name: L }, NEWS[1]!, ...seen(5)],
  turkish: [
    { p: 'Kargo ücretleri', name: 'Ağırlık sınırında yanlış çıkan ücreti düzelt', is: 'question', min: 12, text: 'Yarım kuruşlar yukarı mı yuvarlansın?' },
    { p: 'Çağrı merkezi', name: 'Görüşme özetlerini müşteri kartına yaz', is: 'permission', min: 3, text: 'npm run ozet -- --dene' },
    { p: 'Kargo ücretleri', name: 'İkinci kargo şirketinin tabloları', is: 'works', min: 34 },
    { p: 'Öğrenci işleri', name: 'Dönem sonu notlarının içe aktarılması', is: 'works', min: 8 },
    { p: 'Çağrı merkezi', name: 'Şikâyetleri konularına göre ayır', is: 'works', min: 125 },
    { p: 'Öğrenci işleri', name: 'Güncel ders programını göster', is: 'new', min: 15, end: 'merge' },
    { p: 'Kargo ücretleri', name: 'Ülkelere göre ağırlık sınırı', is: 'new', min: 32 },
    ...seen(6),
  ],
  night: [ASKS[0]!, WORKS[0]!, { ...WORKS[2]!, is: 'limit' }, WORKS[3]!, ...NEWS.slice(0, 2), ...seen(12)],
  offline: [ASKS[0]!, ...WORKS.slice(0, 4), ...NEWS.slice(0, 2), ...seen(12)],
  first: [],
};

export function withSmallDay(data: DemoData, day: SmallDay, now = Date.now()): DemoData {
  const snap = data.events[0];
  if (snap?.type !== 'snapshot') return data;
  const ago = (min: number) => new Date(now - min * MIN).toISOString();
  const items = DAYS[day];
  const names = [...new Set([...items.map((x) => x.p)])].sort((a, b) => (P.indexOf(a) + 1 || 9) - (P.indexOf(b) + 1 || 9));
  const projects = names.map((name, i) => ({ id: `s-p${i}`, name, repoPath: `/Users/demo/code/s-p${i}`, baseBranch: 'main', setupCommand: null, copyFiles: [] }));
  const own = snap.state.accounts;
  const local: Account = { ...own[0]!, id: 'acc-local', name: 'qwen on this Mac', provider: 'local', plan: null, signedIn: null, local: { kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', defaultModel: 'qwen3.5:4b', contextWindow: 32_768, maxConcurrent: 1 } };
  const accounts = [...own, local];
  const chats: Chat[] = [];
  const tasks: Task[] = [];
  const ready: Id[] = [];
  const events: EngineEvent[] = [];
  const add = (id: Id, x: Partial<Chat>, lines: [min: number, item: TranscriptItem][]) => {
    let words: ChatWords | undefined;
    lines.forEach(([min, item], i) => {
      words = heard(words, item, ago(min), i + 1);
      events.push({ type: 'transcript', event: { chatId: id, seq: i + 1, at: ago(min), item } });
    });
    const account = accounts.find((a) => a.id === (x.accountId ?? 'acc-work'))!;
    chats.push({
      ...snap.state.chats[0]!, id, accountId: account.id, taskId: null, parentId: null, isCoder: false, sessionId: `demo-${id}`, model: account.models[0]?.id ?? 'qwen3.5:4b', state: 'idle', waitingFor: null, step: null, agents: undefined, warmUntil: null,
      unread: false, openRequests: undefined, needs: undefined, createdAt: ago((lines[0]?.[0] ?? 10) + 1), lastTurnAt: ago(lines.at(-1)?.[0] ?? 5), words, ...x,
    });
  };
  items.forEach((x, i) => {
    const id = `s-${i}`;
    const project = projects.find((p) => p.name === x.p)!;
    const task = (over: Partial<Task>): void => void tasks.push({ ...snap.state.tasks[0]!, id: `s-t${i}`, projectId: project.id, name: x.name, status: 'open', coderChatId: id, merged: undefined, waitsFor: undefined, log: [], createdAt: ago(x.min), worktreePath: `/Users/demo/.orchestrator/worktrees/s-t${i}`, branch: `task/s-t${i}`, codeBranch: `task/s-t${i}`, codeWorktreePath: null, ...over });
    const accountId = GEMINI.includes(x.name) ? 'acc-gemini' : x.name === 'Pictures for the first steps' ? 'acc-local' : 'acc-work';
    const over: Partial<Chat> = { name: x.name, projectId: project.id, cwd: project.repoPath, accountId };
    const order: [number, TranscriptItem] = [x.min + 20, { type: 'user_text', text: `${x.name}.`, from: 'user' }];
    const said = (text: string): [number, TranscriptItem][] => [order, [x.min, { type: 'assistant_text', text }], [x.min, { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null }]];
    const failed: [number, TranscriptItem][] = [order, [x.min, { type: 'error', text: x.text ?? '' }]];
    if (x.end === 'merge' || REVIEWED.includes(x.name)) {
      Object.assign(over, { taskId: `s-t${i}`, isCoder: true, name: 'Implementer' });
      task({});
      if (x.end === 'merge') ready.push(`s-t${i}`);
    }
    const looked = ago(Math.max(1, x.min - 2));
    switch (x.is) {
      case 'question':
        return add(id, { ...over, state: 'asked_you' }, [order, [x.min, { type: 'question', requestId: `q${i}`, questions: [{ question: x.text!, header: '', multiSelect: false, options: [{ label: 'Yes', description: '' }, { label: 'No', description: '' }] }] }]]);
      case 'permission':
        return add(id, { ...over, state: 'needs_permission' }, [order, [x.min, { type: 'permission_request', requestId: `q${i}`, tool: 'Bash', input: { command: x.text } }]]);
      case 'failed':
        return add(id, { ...over, state: 'crashed' }, failed);
      case 'silent':
        return add(id, { ...over, state: 'working', step: { text: x.text!, since: ago(x.min) }, quietSince: ago(x.min) }, [order]);
      case 'suggested':
        add(`${id}-by`, { ...over, name: 'Docs lead', lookedAt: ago(1), createdAt: ago(9 * DAY) }, [[8.5 * DAY, { type: 'user_text', text: 'Look after the pages.', from: 'user' }], [8 * DAY, { type: 'assistant_text', text: 'I do.' }]]);
        return task({ status: 'suggested', coderChatId: null, worktreePath: null, branch: null, codeBranch: null, suggestedBy: `${id}-by`, reason: x.text });
      case 'works':
      case 'limit':
        if (REVIEWED.includes(x.name)) add(`${id}-r`, { ...over, isCoder: false, parentId: id, name: 'Reviewer', accountId: 'acc-gemini' }, []);
        return add(id, { ...over, state: x.is === 'works' ? 'working' : 'account_limit', ...(x.is === 'works' ? { step: { text: 'Running npm test', since: ago(1) } } : { limitResetsAt: ago(-200) }) }, [[x.min, order[1]]]);
      case 'seen-failed':
        return add(id, { ...over, lookedAt: looked }, failed);
      case 'seen-stopped':
        return add(id, { ...over, state: 'stopped', stoppedAt: ago(x.min), lookedAt: looked }, [order]);
      default:
        if (REVIEWED.includes(x.name)) add(`${id}-r`, { ...over, isCoder: false, parentId: id, name: 'Reviewer', accountId: 'acc-gemini', createdAt: ago(x.min + 10) }, []);
        return add(id, { ...over, ...(x.is === 'new' ? { state: 'finished_unread', unread: true } : { lookedAt: looked }) }, said(x.end === 'asks' ? `It stands. ${x.text}` : 'It stands, and all tests pass.'));
    }
  });
  const low = day === 'night';
  const limits = snap.state.limits.map((l) => {
    const pct = !low ? 30 : l.accountId === 'acc-work' ? 100 : l.accountId === 'acc-gemini' ? 92 : 30;
    return { ...l, blockedUntil: undefined, models: undefined, fiveHour: l.fiveHour && { ...l.fiveHour, usedPct: pct, resetsAt: ago(l.accountId === 'acc-work' ? -200 : -125) }, weekly: l.weekly && { ...l.weekly, usedPct: 40 } };
  });
  const state: AppState = {
    ...snap.state, accounts, projects, tasks, chats, limits, messages: [], messagesHidden: 0, pairs: [], removedChats: [], progress: undefined, sameWork: undefined, rules: [],
    ...(low ? { night: { since: ago(9 * HOUR), asks: 0, let: [] } } : {}),
  };
  return { ...data, events: [{ type: 'snapshot', state }, ...events], live: [[]], older: [], tick: undefined, lookedAt: ago(5 * HOUR), ready };
}

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { WAITS_FOR_USER } from '../../shared/describe';
import type { AppState, BranchFinding, BranchLook, Chat, ChatAgent, Message, PartOf, Task, TranscriptEvent, TranscriptItem, Watched } from '../../shared/protocol';
import { ChatView, type ChatViewProps } from '../components/ChatView';
import type { Screen } from '../components/Screen';
import { Model } from '../model';
import { composerOf, setDraft } from '../state/drafts';
import { makeDemo } from '../demo/data';
import { withAfarDay } from '../demo/afar-day';
import { withHomeDay } from '../demo/home-days';
import { jobsOf } from '../../shared/jobs';
import { openedByHim } from '../state/opened';
import { aroundOf, isSilent, standsOf, watchedAt } from './around';
import { ChatSide } from './ChatSide';
import { opensJob } from '../calm/jobs';
import { JobSide, JobsSide } from './JobSide';
import { TeamSide } from './ListSide';
import { countOf, lettersOf, lineOf } from './letters';
import type { SideProps } from './parts';
import { TalkSide } from './TalkSide';
import { questionOf, ToldLine, ToldSide } from './ToldSide';
import { asked, back, begin, further, instead, nowIn, shownOf, still, unlit } from './path';
import { looksOf } from '../told';
import { isThere, nowOf, projectOf, type Thing } from './thing';
import { UNTURNED, turnOf } from './turn';
import { WatchedLines } from './WatchedLines';

// What an open chat hands to its terminal, which is not drawn here.
let given: Parameters<typeof Screen>[0];
vi.mock('../components/Screen', async (real) => ({ ...(await real<object>()), Screen: (props: typeof given) => ((given = props), null) }));

const NOW = Date.parse('2026-12-22T14:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const chat = (id: string, x: Partial<Chat> = {}): Chat => ({ id, name: id, projectId: 'p', taskId: null, parentId: null, state: 'idle', agents: undefined, ...x }) as Chat;
const agent = (id: string, x: Partial<ChatAgent> = {}): ChatAgent => ({ id, parentId: null, callId: id, name: id, kind: '', state: 'working', step: null, startedAt: ago(30), endedAt: null, lastAt: ago(1), ...x });
const letter = (id: string, from: string, to: string, min: number, x: Partial<Message> = {}): Message => ({ id, from, to, kind: 'tell', text: id, replyTo: null, status: 'delivered', reason: null, at: ago(min), ...x });
const modelOf = (x: Partial<AppState>) => new Model({ accounts: [], limits: [], projects: [], tasks: [], chats: [], removedChats: [], messages: [], messagesHidden: 0, pairs: [], rules: [], ...x } as unknown as AppState, {}, new Set(), NOW);

const [A, B]: Thing[] = [{ kind: 'chat', id: 'a' }, { kind: 'chat', id: 'b' }] as [Thing, Thing];
const TALK: Thing = { kind: 'talk', a: 'a', b: 'b' };

test('a press on the page begins the way anew, one inside goes further, and Esc goes back one step at a time', () => {
  let path = begin([], A);
  path = further(path, TALK);
  path = further(path, B);
  expect(shownOf(back(path))).toEqual(TALK);
  // The same two in the other order are the same talk, and nothing is opened twice.
  expect(further(path, { kind: 'talk', a: 'b', b: 'a' }).map((t) => t.kind)).toEqual(['chat', 'chat', 'talk']);
  expect(begin(path, A)).toEqual([A]);
  // What shows, pressed again at a line: the way back stays.
  expect(begin(path, { kind: 'chat', id: 'b', seq: 7 })).toEqual([A, TALK, { kind: 'chat', id: 'b', seq: 7 }]);
  // What is gone meanwhile is no step of the way.
  expect(still(path, (t) => t !== TALK)).toEqual([A, B]);
  expect(back(back(back(path)))).toEqual([]);
});

test('who heard a sentence stays behind what he opens on its map, and Esc leads back to the chat at that line', () => {
  const heard = { kind: 'heard', of: { chatId: 'a', seq: 4, text: 'x' } } as const;
  let path = begin(asked([TALK, A], heard), B);
  path = begin(path, { kind: 'chat', id: 'c' });
  const way = [];
  for (; path.length; path = back(path)) way.push(shownOf(path));
  expect(way).toEqual([{ kind: 'chat', id: 'c' }, heard, { ...A, seq: 4 }, TALK]);
  // While the side is hidden he sees no steps: one leads out of the lit map.
  expect(shownOf(unlit(begin(asked([TALK, A], heard), B)))).toEqual({ ...A, seq: 4 });
});

test('the words under a name say whom it leads, how its agents stand and with whom it writes, and lead there', () => {
  const lead = chat('lead', { agents: [agent('x'), agent('y', { lastAt: ago(9) }), agent('z', { state: 'done', endedAt: ago(3) }), agent('f', { state: 'failed', endedAt: ago(2) }), agent('s', { state: 'stopped', endedAt: ago(2) })] });
  const model = modelOf({ chats: [lead, chat('design', { startedBy: { chatId: 'lead', name: 'lead' } }), chat('other')], pairs: [{ a: 'design', b: 'lead', roundTrips: 0, sent: 2, got: 1, lastAt: ago(4) }, { a: 'lead', b: 'other', roundTrips: 0 }] });
  const words = aroundOf(model, lead);
  expect(words.map((w) => w.text)).toEqual(['Leads design', '2 agents at work', '1 silent', '1 failed', '1 finished', '1 stopped', '3 messages with design']);
  expect(words[1]!.to).toEqual({ kind: 'team', chatId: 'lead', name: '2 agents', agentIds: ['x', 'y'] });
  // What failed for an earlier order is no news any more, and the list has no room for all of the day.
  const later = aroundOf(model, { ...lead, agentsFrom: ago(1), agentsMore: 12 });
  expect([words, later].map((l) => l.find((w) => w.key === 'failed')!.is)).toEqual(['failed', undefined]);
  expect(later.find((w) => w.key === 'ended')).toMatchObject({ text: '12 more ended today', to: { agentIds: ['x', 'y', 'z', 'f', 's'] } });
});

test('an agent that waits for its own agents is as silent as they are, and a time of another day has its day', () => {
  const up = agent('up', { lastAt: ago(20) });
  const all = [up, agent('mid', { parentId: 'up', lastAt: ago(15) }), agent('low', { parentId: 'mid', lastAt: ago(1) })];
  expect(isSilent(up, NOW, all)).toBe(false);
  expect(isSilent(up, NOW, all.slice(0, 2))).toBe(true);
  expect(standsOf(agent('old', { state: 'done', startedAt: ago(24 * 60 + 12), endedAt: ago(24 * 60) }), NOW)).toMatch(/^Finished yesterday at .+, after 12 min$/);
});

test('a talk holds the letters of the two, the newest first, and counts also those that are not loaded', () => {
  const messages = [letter('1', 'a', 'b', 9), letter('2', 'b', 'a', 8), letter('3', 'a', 'c', 7), letter('4', 'a', 'b', 6, { status: 'dropped' }), letter('5', 'a', 'b', 5, { byApp: true }), letter('6', 'b', 'a', 4, { kind: 'answer' })];
  const model = modelOf({ chats: [chat('a'), chat('b'), chat('c')], messages, pairs: [{ a: 'a', b: 'b', roundTrips: 0, sent: 30, got: 9 }] });
  expect(lettersOf(model, 'b', 'a').map((m) => m.id)).toEqual(['6', '2', '1']);
  expect(countOf(model, 'b', 'a', 3)).toBe(39);
});

test('a letter has over it what it is about, not the rules that its sender puts before each of them, and below it how it begins', () => {
  const rules = 'Read files only. Do not run commands.\n\n';
  const messages = [letter('1', 'a', 'b', 9, { kind: 'ask', text: `${rules}What does the column mean?` }), letter('2', 'a', 'b', 8, { kind: 'ask', text: `${rules}Which table is newer?` })];
  const s = { model: modelOf({ accounts: makeDemo(NOW).events.flatMap((e) => (e.type === 'snapshot' ? e.state.accounts : [])), chats: ['a', 'b'].map((id) => chat(id, { accountId: 'acc-work' })), messages }), room: { min: 300, max: 900 }, width: 460 } as SideProps;
  const said = [...renderToStaticMarkup(createElement(TalkSide, { s, thing: { kind: 'talk', a: 'a', b: 'b' } })).matchAll(/data-said="true"[^>]*>(.*?)</g)].map((x) => x[1]);
  expect(said).toEqual(['Which table is newer?', 'Read files only. Do not run commands.', 'What does the column mean?', 'Read files only. Do not run commands.']);
});

test('a letter says which agent asked, as What happened says it, and nothing where the chat itself did or only claims it', () => {
  const by = 'Its agent "Read the tables" ran the command.';
  const doubt = 'Probably started by "a": a command of that chat names this one.';
  const letters = [letter('run-b-1', 'a', 'b', 9, { reason: by }), letter('run-b-2', 'a', 'b', 8, { reason: `${doubt} ${by}` }), letter('run-b-3', 'a', 'b', 7, { reason: doubt }), letter('m1', 'a', 'b', 6, { reason: by })];
  const accounts = makeDemo(NOW).events.flatMap((e) => (e.type === 'snapshot' ? e.state.accounts : []));
  const s = { model: modelOf({ accounts, chats: ['a', 'b'].map((id) => chat(id, { accountId: 'acc-work' })), messages: letters }), room: { min: 300, max: 900 }, width: 460 } as SideProps;
  const html = renderToStaticMarkup(createElement(TalkSide, { s, thing: { kind: 'talk', a: 'a', b: 'b' } })).replaceAll('&quot;', '"');
  const said = html.split('<article').slice(1).map((x) => [/data-key="(.*?)"/.exec(x)![1], /<\/b><span class="s-line">(.*?)<\/span>/.exec(x)?.[1]]);
  expect(said).toEqual([['m1', undefined], ['run-b-3', undefined], ['run-b-2', `${doubt} ${by}`], ['run-b-1', by]]);
});

test('a letter leads to its line in a chat of 19,000 lines without reading all of them', async () => {
  const PAGE = 120;
  const all = Array.from({ length: 19_000 }, (_, i): TranscriptEvent => ({ chatId: 'b', seq: i + 1, at: ago((19_000 - i) / 60), item: i === 4_211 ? { type: 'user_text', text: 'hi', from: 'a', messageId: 'm' } : i === 9_000 ? { type: 'user_text', text: 'ho', from: 'a' } : { type: 'assistant_text', text: '.' } }));
  let asked = 0;
  const read = async (of: PartOf) => {
    asked++;
    const end = 'at' in of ? Math.min(all.length, of.at + PAGE / 2) : all.length;
    return { events: all.slice(Math.max(0, end - PAGE), end) };
  };
  expect(await lineOf(letter('m', 'a', 'b', 0, { at: all[4_209]!.at }), [], read)).toBe(4_212);
  expect(asked).toBeLessThan(12);
  // One from outside the app has no id: the first line of its sender from then on.
  expect(await lineOf(letter('n', 'a', 'b', 0, { at: all[8_990]!.at }), [], read)).toBe(9_001);
  expect(await lineOf(letter('o', 'c', 'b', 0, { at: all[8_990]!.at }), [], read)).toBe(null);
});

test('everything that is open has a way to the map of its project, a task also before it has a chat', () => {
  const model = modelOf({ tasks: [{ id: 't', projectId: 'q', status: 'open' }] as AppState['tasks'], chats: [chat('a'), chat('b')] });
  expect([{ kind: 'task', id: 't' } as Thing, A, TALK, { kind: 'you' } as Thing].map((t) => projectOf(model, t))).toEqual(['q', 'p', 'p', undefined]);
});

test('the line under the title of a team says only what the title does not say', () => {
  const some = (n: number, state: ChatAgent['state']) => Array.from({ length: n }, (_, i) => agent(`${state}${i}`, { state, endedAt: state === 'working' ? null : ago(3) }));
  const under = (name: string, agents: ChatAgent[], agentsMore?: number) => {
    const c = chat('lead', { agents, agentsMore });
    const thing = { kind: 'team' as const, chatId: 'lead', name, agentIds: agents.map((a) => a.id) };
    const s = { model: modelOf({ chats: [c] }), room: [300, 900], width: 460 } as unknown as SideProps;
    return /<p class="s-words">(.*?)<\/p>/.exec(renderToStaticMarkup(createElement(TeamSide, { s, thing, c })))?.[1];
  };
  const over = [...some(8, 'done'), ...some(1, 'stopped')];
  expect(under('8 finished, 1 stopped', over)).toBeUndefined();
  expect(under('8 finished, 1 stopped, 40 more ended', over, 40)).toBeUndefined();
  expect(under('18 finished', over)).toBe('8 finished · 1 stopped');
  expect(under('2 agents', [...some(1, 'working'), ...some(1, 'done')])).toBe('1 at work · 1 finished');
  expect(under('Fault hunt, find', over)).toBe('9 agents · 8 finished · 1 stopped');
});

test('a side turns to the terminal while the chat waits there, not while he writes to it, and back only after the last of several questions', () => {
  const go = (steps: [number, waits: boolean, writes?: boolean][], from = UNTURNED) => {
    let t = from;
    return steps.map(([now, waits, writes = false]) => (t = turnOf(t, { waits, writes, now })).by);
  };
  // Four menus in a row, with half a second and more between them.
  expect(go([[0, false], [100, true], [900, false], [1_500, true], [3_000, false], [4_900, true], [5_000, false], [6_000, true], [6_100, false], [7_900, false], [8_000, false]])).toEqual([null, 'app', 'app', 'app', 'app', 'app', 'app', 'app', 'app', 'app', null]);
  // One comes while he types; with his Enter the words are gone, and the side turns only now.
  expect(go([[100, true, true], [5_000, true, true], [6_000, true]])).toEqual([null, null, 'app']);
  // He turned it himself: it stays so, also at the next question.
  expect(go([[100, true], [500, false], [1_000, true], [5_000, false]], { by: 'him', at: 0 })).toEqual(['him', 'him', 'him', null]);
});

test('a side shows the question of the app about his trust before the terminal, unless he turned it, and leaves at once when that is gone, but not from under his words', () => {
  const go = (steps: [now: number, trusts: boolean, x?: { waits?: boolean; writes?: boolean }][], from = UNTURNED) => {
    let t = from;
    return steps.map(([now, trusts, { waits = trusts, writes = false } = {}]) => (t = turnOf(t, { waits, trusts, writes, now })).by);
  };
  // After it his last choice counts again, without a look at the terminal; a menu of the CLI that comes then turns it there.
  expect(go([[0, true], [9_000, true], [9_100, false], [9_500, false, { waits: true }]])).toEqual(['trust', 'trust', null, 'app']);
  // It also comes first when the CLI said before only that something waits there.
  expect(go([[0, false, { waits: true }], [100, true]])).toEqual(['app', 'trust']);
  // He went to the terminal himself.
  expect(go([[0, true], [9_000, true]], { by: 'him', at: 0 })).toEqual(['him', 'him']);
  // He was writing to it when he pressed Trust.
  expect(go([[0, true], [100, false, { writes: true }], [9_000, false, { writes: true }], [9_100, false]])).toEqual(['trust', 'trust', 'trust', null]);
});

test('a chat that asks for his trust opens on the question of the app; where that cannot be answered, on its terminal', () => {
  vi.stubGlobal('document', { activeElement: null });
  vi.stubGlobal('ResizeObserver', class {});
  const accounts = [{ id: 'acc', name: 'Work', provider: 'claude', look: { color: 'blue', icon: 'person' }, models: [] }] as unknown as AppState['accounts'];
  const opens = (last: string | null, x: { chat?: Partial<Chat>; project?: object; offline?: true } = {}) => {
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => (k === 'side:face' ? last : null) });
    const c = chat('one', { state: 'starting', runs: 'screen', accountId: 'acc', cwd: '/x', asksTrust: { since: ago(1), first: false }, ...x.chat });
    const { app } = modelOf({ chats: [c], accounts, projects: [{ id: 'p', name: 'Shop', repoPath: '/x', ...x.project }] as unknown as AppState['projects'], ownScreen: { claude: true, gemini: true } as AppState['ownScreen'] });
    const s = { model: new Model(app, {}, new Set(), NOW, {}, x.offline), room: [300, 900], width: 520, draft: null, tasks: {}, goOn: {} } as unknown as SideProps;
    const html = renderToStaticMarkup(createElement(ChatSide, { s, thing: { kind: 'chat', id: c.id }, c }));
    return [/aria-pressed="true"[^>]*>(Chat|Terminal)/.exec(html)?.[1], html.includes('Trust the project Shop?')];
  };
  for (const last of [null, '"terminal"', '"chat"']) expect([last, opens(last)]).toEqual([last, ['Chat', true]]);
  expect(opens(null, { project: { tooWide: true } })[0]).toBe('Terminal');
  expect(opens(null, { offline: true })).toEqual(['Terminal', false]);
  expect(opens(null, { chat: { asksTrust: undefined, screenWaits: 'It asks first.' } })).toEqual(['Terminal', false]);
  vi.unstubAllGlobals();
});

test('a side that waits in its terminal says so once, and names the tab', () => {
  vi.stubGlobal('document', { activeElement: null });
  vi.stubGlobal('ResizeObserver', class {});
  const says = 'It has not started yet. It may ask something first; your message goes in after that.';
  const c = chat('waits', { state: 'starting', runs: 'screen', accountId: 'acc', cwd: '/x', screenWaits: says });
  const accounts = [{ id: 'acc', name: 'Work', provider: 'claude', look: { color: 'blue', icon: 'person' }, models: [] }] as unknown as AppState['accounts'];
  const drawn = (x: { field?: true } = {}) => {
    const s = { model: modelOf({ chats: [c], accounts, ownScreen: { claude: true, gemini: true } as AppState['ownScreen'] }), room: [300, 900], width: 460, draft: null, tasks: {} } as unknown as SideProps;
    const html = renderToStaticMarkup(createElement(ChatSide, { s, thing: { kind: 'chat', id: c.id, ...x }, c }));
    return { text: html.replace(/ (?:title|aria-label)="[^"]*"/g, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' '), face: /aria-pressed="true"[^>]*>(Chat|Terminal)/.exec(html)?.[1] };
  };
  const terminal = drawn();
  expect([terminal.face, terminal.text.split(says).length - 1]).toEqual(['Terminal', 1]);
  expect(terminal.text).toContain(`Waits for you here. Click the terminal to answer. ${says}`);
  setDraft(composerOf(c.id), 'half a sen');
  const written = drawn();
  // Opened for words that the app put into its field: that shows, but only while they stand there.
  openedByHim(c.id);
  const field = drawn({ field: true });
  setDraft(composerOf(c.id), null);
  expect([field.face, drawn({ field: true }).face]).toEqual(['Chat', 'Terminal']);
  expect([written.face, written.text.split(says).length - 1]).toEqual(['Chat', 1]);
  expect(written.text).toMatch(/Open its terminal .*Waits in its terminal /);
  vi.unstubAllGlobals();
});

test('a chat that asks in a terminal outside the app says for what, and does not tell that command as running', () => {
  vi.stubGlobal('document', { activeElement: null });
  vi.stubGlobal('ResizeObserver', class {});
  const says = (step: string, ...calls: string[]) => {
    const c = chat('there', { found: 'terminal', openElsewhere: true, state: 'working', accountId: 'acc', cwd: '/x', step: { text: step, since: ago(1) }, words: { seq: 9, calls: calls.map((x) => ({ id: x, text: `It wants to run: ${x}` })) } });
    const items: TranscriptItem[] = [{ type: 'user_text', text: 'Go', from: 'user' }, ...calls.map((x): TranscriptItem => ({ type: 'tool_call', callId: x, name: 'run_command', input: { CommandLine: x }, subagentOf: null }))];
    const accounts = [{ id: 'acc', name: 'Gemini', provider: 'gemini', look: { color: 'blue', icon: 'person' }, models: [] }] as unknown as AppState['accounts'];
    const { app } = modelOf({ chats: [c], accounts, ownScreen: { claude: true, gemini: true } as AppState['ownScreen'] });
    const model = new Model(app, { there: items.map((item, i) => ({ chatId: c.id, seq: i + 1, at: ago(2), item })) }, new Set(), NOW);
    const s = { model, room: [300, 900], width: 460, draft: null, tasks: {}, goOn: {} } as unknown as SideProps;
    const text = renderToStaticMarkup(createElement(ChatSide, { s, thing: { kind: 'chat', id: c.id }, c })).replace(/ (?:title|aria-label)="[^"]*"/g, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    return [/Running make|Waits for your answer: make|2 steps have not ended/.exec(text)?.[0], /Answer it there\. It wants to run: make|It asks you something: answer it there\./.exec(text)?.[0]];
  };
  expect(says(WAITS_FOR_USER, 'make')).toEqual(['Waits for your answer: make', 'Answer it there. It wants to run: make']);
  expect(says('Running make', 'make')).toEqual(['Running make', undefined]); // allowed there
  // Two are open, and nobody says which one waits.
  expect(says(WAITS_FOR_USER, 'make', 'npm test')).toEqual(['2 steps have not ended', 'It asks you something: answer it there.']);
  vi.unstubAllGlobals();
});

test('a chat that waits for him opens on its terminal without giving it the keys or a text of the app, and says how to answer; any other gives both', () => {
  vi.stubGlobal('document', { activeElement: null });
  vi.stubGlobal('ResizeObserver', class {});
  let last: string | null = null; // the face that he used last
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => (k === 'side:face' ? last : null) });
  const accounts = [{ id: 'acc', name: 'Work', provider: 'claude', look: { color: 'blue', icon: 'person' }, models: [] }] as unknown as AppState['accounts'];
  const opens = (x: Partial<Chat>) => {
    const c = chat('one', { runs: 'screen', accountId: 'acc', cwd: '/x', quietSince: null, ...x });
    const model = modelOf({ chats: [c], accounts, ownScreen: { claude: true, gemini: true } as AppState['ownScreen'] });
    const side = { model, room: [300, 900], width: 460, draft: { chatId: c.id, text: 'Use the open one.' }, tasks: {} } as unknown as SideProps;
    const looks = {
      side: createElement(ChatSide, { s: side, thing: { kind: 'chat', id: c.id }, c }),
      whole: createElement(ChatSide, { s: { ...side, whole: true }, thing: { kind: 'chat', id: c.id }, c }), // the field takes the text there, and the question has its card
      earlier: createElement(ChatView, { model, c, full: false, tab: 'terminal', draft: 'Use the open one.', goOn: {} } as unknown as ChatViewProps),
    };
    return Object.entries(looks).map(([look, el]) => {
      const html = renderToStaticMarkup(el);
      const keys = given.mayTakeKeys?.() ?? true;
      return look === 'whole' ? [look, keys] : [look, keys, !!given.draft, html.includes('Click the terminal to answer.')];
    });
  };
  for (last of [null, '"terminal"']) {
    for (const x of [{ state: 'asked_you' }, { state: 'needs_permission' }, { state: 'starting', screenWaits: 'It asks first.' }] as Partial<Chat>[])
      expect([last, x, opens(x)]).toEqual([last, x, [['side', false, false, true], ['whole', false], ['earlier', false, false, true]]]);
    for (const x of [{ state: 'idle' }, { state: 'working' }] as Partial<Chat>[]) expect([last, x, opens(x)]).toEqual([last, x, [['side', true, true, false], ['whole', true], ['earlier', true, true, false]]]);
  }
  vi.unstubAllGlobals();
});

test('a chat opens on its terminal, with its agents in the other view; one without a terminal opens on its messages, has no other view, and says why', () => {
  vi.stubGlobal('document', { activeElement: null });
  vi.stubGlobal('ResizeObserver', class {});
  const accounts = [{ id: 'acc', name: 'Work', provider: 'claude', look: { color: 'blue', icon: 'person' }, models: [] }] as unknown as AppState['accounts'];
  const opens = (x: Partial<Chat>, last: string | null = null) => {
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => (k === 'side:face' ? last : null) });
    const c = chat('one', { accountId: 'acc', cwd: '/x', state: 'working', step: { text: 'Thinking', since: ago(1) }, agents: [agent('a')], ...x });
    const model = modelOf({ chats: [c, chat('lead', { name: 'Lead' })], accounts, ownScreen: { claude: true, gemini: true } as AppState['ownScreen'] });
    const s = { model, room: [300, 900], width: 520, draft: null, tasks: {}, goOn: {} } as unknown as SideProps;
    const html = renderToStaticMarkup(createElement(ChatSide, { s, thing: { kind: 'chat', id: c.id }, c }));
    const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    return [/aria-pressed="true"[^>]*>(Chat|Terminal)/.exec(html)?.[1], text.includes('1 agent at work'), /(?:Open in|It runs)[^.]*\. (?:Write|This)[^.]*\./.exec(text)?.[0]];
  };
  expect(opens({ runs: 'screen' })).toEqual(['Terminal', false, undefined]);
  expect(opens({ runs: 'screen' }, '"chat"')).toEqual(['Chat', true, undefined]);
  expect(opens({ state: 'crashed' })[0]).toBe('Chat'); // no CLI runs that could show anything
  expect(opens({ found: 'claude_app' })).toEqual([undefined, true, 'It runs in the Claude app, which has no terminal. Write to it there and follow it here.']);
  expect(opens({ found: 'command', parentId: 'lead' })).toEqual([undefined, true, 'It runs now for Lead, as one command without a terminal. This follows it live.']);
  expect(opens({ found: 'terminal' })).toEqual([undefined, true, 'Open in your terminal. Write to it there; this follows it live.']);
  // The user's own terminal, as far as he lets the app see it: to look at, with nothing to start or to answer here.
  expect(opens({ found: 'terminal', terminal: 'live' })).toEqual(['Terminal', false, 'Open in your terminal. Write to it there; this follows it live.']);
  vi.unstubAllGlobals();
});

test('side by side becomes the page of the one that is left, and going to another face is no step of the way', () => {
  const pair = (other: string, made: boolean) => ({ other, here: 'Dialog', there: 'Side panel', question: '', about: { here: '', there: '' }, since: ago(9), made });
  const task = (id: string, x: object): Task => ({ id, projectId: 'p', name: id, status: 'open', ...x }) as Task;
  const both = modelOf({ tasks: [task('t1', { coderChatId: 'one', pair: pair('t2', false) }), task('t2', { coderChatId: 'two', pair: pair('t1', true) })], chats: [chat('one', { taskId: 't1' }), chat('two', { taskId: 't2' })] });
  const [pairOf, t1]: Thing[] = [{ kind: 'pair', id: 't1', other: 't2' }, { kind: 'task', id: 't1' }] as [Thing, Thing];
  const path = instead(further([A], pairOf!), t1!);
  expect(path).toEqual([A, t1]);
  // Between two events of the engine no one is a pair and both are open: it goes to neither before it knows which one stays.
  for (const m of [both, modelOf({ tasks: [task('t1', { pair: undefined }), task('t2', {})] })]) expect(nowIn([A, pairOf!], (t) => nowOf(m, t))).toEqual([A, pairOf]);
  for (const gone of [{ status: 'done' }, { merged: { at: ago(1) } }]) {
    const kept = modelOf({ tasks: [task('t1', gone), task('t2', {})] });
    expect(nowIn([A, pairOf!], (t) => nowOf(kept, t))).toEqual([A, { kind: 'task', id: 't2' }]);
  }
  expect(aroundOf(both, both.chat('two')!).map((w) => [w.text, w.to])).toEqual([['Builds “Dialog”', { kind: 'task', id: 't2' }], ['Side by side', pairOf]]);
});

test('a job of agents says only what the app saw of it, and nothing can be sent, allowed or merged there', () => {
  vi.stubGlobal('ResizeObserver', class {});
  const LEAD = 'faults-faults-before-the-sale';
  const day = (which: string) => {
    const first = withAfarDay(makeDemo(), which).events[0]!;
    return new Model(first.type === 'snapshot' ? first.state : null!, {}, new Set(), Date.now());
  };
  const text = (html: string) => html.replace(/<title>.*?<\/title>/g, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').replace(/\d+:\d\d(?:\s[AP]M)?/g, 'T').trim();
  const drawn = (model: Model, name: string) => {
    const j = jobsOf(model.app, LEAD).stand.find((x) => x.name === name)!;
    const s = { model, room: [300, 900], width: 460 } as unknown as SideProps;
    const html = renderToStaticMarkup(createElement(JobSide, { s, thing: { kind: 'job', key: j.key } }));
    expect(html).not.toMatch(/<(?:input|textarea|select)|disabled/);
    return { said: text(html), buttons: [...html.matchAll(/<button.*?<\/button>/g)].map(([b]) => text(b)).filter(Boolean) };
  };
  const model = day('jobs');
  const tax = drawn(model, 'Tax is rounded once');
  expect(tax.said).toContain('Job of Faults before the sale Tax is rounded once Finished T Pull request 231 open tax-rounding 1,200 old bills come out to the cent. How far it is T Pull request 231 opened T Pushed as tax-rounding T First change of a file T Started, with a folder of its own Its 3 agents');
  expect(tax.buttons.slice(0, 3)).toEqual(['Faults before the sale', 'Pull request 231 open', 'tax-rounding']);
  const bill = drawn(model, 'Order number on the bill').said;
  expect(bill).toContain('At work since T 2 agents at work Reading bill.ts How far it is T Started, with a folder of its own Its 2 agents');
  expect(drawn(model, 'Mails go out twice').said).toContain('Failed T mails-once The test mail server did not start.');
  const asks = drawn(day('jobsask'), 'Bank answers late');
  expect(asks.said).toContain('Asks you, 4 min 4 agents at work late-answer Wants to run a command: npm run try-bank -- --slow Open to allow');
  expect(asks.buttons.filter((b) => /allow|deny|merge|finish/i.test(b))).toEqual(['Open to allow']);

  // The one that asks is an agent of another chat, and the lead asks something else at the same time.
  const app = day('jobsask').app;
  const [first, ...rest] = app.projects;
  const jobs = first!.jobs!.map((x) => (x.state === 'asks' ? { ...x, asksIn: 'delivery-lead' } : x));
  const two = new Model({ ...app, projects: [{ ...first!, jobs }, ...rest] }, {}, new Set(), Date.now());
  expect(opensJob(two, jobsOf(two.app, LEAD).stand.find((x) => x.is === 'asks')!)).toEqual({ kind: 'chat', id: 'delivery-lead' });

  // All of them stand at the side of their lead, and the number of its other agents is that of the pages.
  const many = day('jobsmany');
  expect(aroundOf(many, many.chat(LEAD)!).map((w) => w.text)).toEqual(['All 31 jobs', '3 agents at work', '1 failed']);
  expect(aroundOf(many, many.chat(LEAD)!).find((w) => w.key === 'jobs')).toEqual({ key: 'jobs', text: 'All 31 jobs', to: { kind: 'jobs', chatId: LEAD } });
  const all = text(renderToStaticMarkup(createElement(JobsSide, { s: { model: many, room: [300, 900], width: 460 } as unknown as SideProps, thing: { kind: 'jobs', chatId: LEAD }, c: many.chat(LEAD)! })));
  expect(all).toMatch(/All 31 jobs .*Failed T .*Mails go out twice .*Ended without a report T .*Empty basket after a week It ended without a report\./);
  expect(all).toMatch(/Dead links It is mended, and the tests pass\. Pull request 192 merged/);

  // It stays open when its branch gets a name, and shuts when the engine no longer knows it.
  const thing: Thing = { kind: 'job', key: jobsOf(model.app, LEAD).stand.at(-1)!.key };
  const [shop, ...others] = model.app.projects;
  const now = (jobs: AppState['projects'][number]['jobs']) => new Model({ ...model.app, projects: [{ ...shop!, jobs }, ...others] } as AppState, {}, new Set(), Date.now());
  const { unnamed: _was, ...last } = shop!.jobs!.at(-1)!;
  expect([now([{ ...last, branch: 'bill-number' }]), now([])].map((m) => isThere(m, thing))).toEqual([true, false]);
  vi.unstubAllGlobals();
});

test('the page of a pushed branch says whose words each thing is, stands also when the chat is closed, and folds what he knows', () => {
  vi.stubGlobal('ResizeObserver', class {});
  const first = withHomeDay(makeDemo(NOW), 'told', NOW).events[0]!;
  const app = first.type === 'snapshot' ? first.state : null!;
  const [autumn, greet] = app.branchLooks as [BranchLook, BranchLook];
  const drawn = (l: BranchLook, x: Partial<AppState> = {}) => {
    const s = { model: modelOf({ ...app, branchLooks: [l], ...x }), room: [300, 900], width: 460, onMap: () => {} } as unknown as SideProps;
    const c = s.model.chat(l.chatId);
    const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
    return { page: text(renderToStaticMarkup(createElement(ToldSide, { s, thing: { kind: 'told', chatId: l.chatId, look: l.id } }))), line: c ? text(renderToStaticMarkup(createElement(ToldLine, { s, c }))) : '' };
  };
  const known = (l: BranchLook, ...ids: string[]): BranchLook => ({ ...l, findings: l.findings.map((f): BranchFinding => (ids.includes(f.id) ? { ...f, did: { what: 'known', at: ago(1) } } : f)) });

  const { points: _, ...alone } = autumn; // as an older version kept it
  const { page, line } = drawn(autumn);
  expect(page).toMatch(/Branch autumn-prices pull request #212 pushed [\d:]+( [AP]M)? merged [\d:]+/);
  // The model's sentence without quote marks and with its line; an agent's own words within them.
  expect(page).toMatch(/Left out Only the first 20 .* new list\. Sonnet read it in a command of Price checker \. Nobody told you, as far as it can see\. head -20 prices\.csv .* Copy a question I know See it in the chat/);
  expect(page).toMatch(/For you to decide Implementer wrote “ ?Your call: three articles .* old price\. ?” Nobody told you, as far as the app can see Copy a question I know The whole report/);
  expect(page).toMatch(/1 that can still go wrong What you were told .*“All 214 prices .* merge it\.” Sonnet compared 2 reports and the change with what Autumn prices told you, at [\d:]+( [AP]M)?\. It can miss things\./);
  expect(page).not.toContain('under 3 cents');
  expect(line).toContain('2 things that you may not have heard');
  expect(drawn(greet).page).toMatch(/You were told, [\d:]+( [AP]M)? “All six greetings/);
  // Not known to be merged is never said to be not merged.
  expect(drawn(greet).page).not.toContain('merged');

  // What he knows goes behind a fold, out of the open chat too, and what is quiet is named there last.
  expect(drawn(known(autumn, 'f-left')).line).toContain('1 thing that you may not have heard');
  expect(drawn(known(alone, 'f-left', 'f-call')).line).toContain('1 that can still go wrong');
  expect(drawn(known(alone, 'f-left', 'f-call', 'f-cent')).line).toBe('');
  // The points of the reports: one line on the page, and in the open chat only when nothing else is loud.
  expect(page).toMatch(/9 more that you may not have heard 1 that can still go wrong/);
  expect(page).toMatch(/Of the 17 points of the reports you were told 6, as far as Sonnet can see\. Sonnet gave no answer on 1 point of the reports\./);
  expect(page).not.toMatch(/load test|I know all/);
  expect(drawn(known(autumn, 'f-left', 'f-call')).line).toContain('10 smaller things that you may not have heard');
  const all9 = { ...autumn, points: { ...autumn.points!, list: autumn.points!.list.map((p) => ({ ...p, ...(p.whose === 'his' ? { did: { what: 'known' as const, at: ago(1) } } : {}) })) } };
  expect(drawn(all9).page).toMatch(/2 more, mended since or only about how the agents worked 1 that can still go wrong 9 that you know/);
  const over = drawn(known(autumn, 'f-left')).page;
  expect(over).toContain('1 that you know');
  expect(over).not.toContain('Only the first 20');

  // Several of one piece of work, each below its branch: that of what he was told stands on the page of that one.
  const both = createElement(ToldSide, { s: { model: modelOf(app), room: [300, 900], width: 460 } as unknown as SideProps, thing: { kind: 'told', chatId: autumn.chatId, look: autumn.id, with: [greet.id, 'gone'] } });
  const all = renderToStaticMarkup(both).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  expect(all).toMatch(/In 2 branches Autumn prices, branch autumn-prices .*Only the first 20 .*Your call: three .*Shorter greetings, branch \S+ .*Not tried on a phone/);
  expect(all).not.toContain('What you were told');

  // Work that ended without a push has his order in place of the branch, and says that only the reports were read.
  const mails = app.branchLooks!.find((l) => l.order)!;
  const ended = drawn(mails);
  expect(ended.page).toMatch(/For your order of [\d:]+( [AP]M)? last report [\d:]+( [AP]M)? .*I read 40 of the 310 old mails\..*3 more that you may not have heard/);
  expect(ended.page).toMatch(/Sonnet compared 1 report with what Which old mails can go told you, at [\d:]+( [AP]M)?\. It can miss things\. Nothing was pushed for it, so only the reports were read\./);
  expect(ended.page).not.toMatch(/Branch|pushed \d|the change/);
  const again = { ...mails, id: 'older', order: ago(200) };
  expect(looksOf(modelOf({ ...app, branchLooks: [mails, { ...mails, id: 'before' }, again] })).map((l) => l.id)).toEqual([mails.id, 'older']);

  // The chat told him since: of a small thing that nobody asked about again the page does not say that nobody did.
  const nobody = /under 3 cents.*Nobody told you, as far as the app can see/;
  const small: BranchLook = { ...autumn, findings: autumn.findings.map((f): BranchFinding => ({ ...f, loud: f.kind === 'open' })) };
  const told: BranchLook = { ...small, asked: { at: ago(2), got: ago(2), check: 'over' }, findings: small.findings.map((f): BranchFinding => (f.kind === 'left out' ? { ...f, quiet: { why: 'He was told.', told: 'only the first 20' } } : f)) };
  const since = (l: BranchLook): BranchLook => ({ ...l, findings: l.findings.map((f): BranchFinding => ({ ...f, loud: false })) });
  expect(drawn(told).page).toMatch(nobody); // a loud one was asked about: he was not told
  // Quiet ones stand behind a fold, which is shut here.
  const words = (l: BranchLook) => questionOf(modelOf(app), l, l.findings.find((f) => f.kind === 'open')!);
  expect([words(since(small)), words(since(told))].map((x) => x.includes('I did not read that from you.'))).toEqual([true, false]);

  // Into a chat of the app the question goes by itself, for him to send.
  expect(drawn(autumn, { chats: app.chats.map((c) => (c.id === 'o-autumn' ? { ...c, found: undefined } : c)) }).page).toMatch(/Ask Autumn prices ?… I know/);
  const closed = drawn(autumn, { chats: [], removedChats: [] });
  expect(closed.page).toMatch(/Autumn prices web-shop · closed .*Copy a question I know/);
  expect(closed.page).not.toMatch(/On the map|See it in the chat|The whole report/);
  const thing: Thing = { kind: 'told', chatId: autumn.chatId, look: autumn.id };
  expect([isThere(modelOf({ branchLooks: [autumn] }), thing), isThere(modelOf({ branchLooks: [] }), thing)]).toEqual([true, false]);
  vi.unstubAllGlobals();
});

test('the question about a pushed branch quotes the finding as words of others, and says once that it is merged', () => {
  const first = withHomeDay(makeDemo(NOW), 'told', NOW).events[0]!;
  const app = first.type === 'snapshot' ? first.state : null!;
  const [autumn, greet] = app.branchLooks as [BranchLook, BranchLook];
  const asks = (l: BranchLook, i = 0) => questionOf(modelOf(app), l, l.findings[i]!);
  expect(asks(autumn)).toMatch(/^Sonnet read the change and says: “Only the first 20 .*” .*I did not read that from you\. The branch is merged already\. Is it so, and what does it mean for me\?$/);
  expect(asks(greet)).toMatch(/^Your agent “Implementer” wrote: “Not tried on a phone: I only read the texts\.” Is it still so, /);
  const wish = { ...autumn, findings: autumn.findings.map((f): BranchFinding => ('what' in f ? { ...f, what: 'Is it @prices.csv?' } : f)) };
  expect(asks(wish)).toContain('\\@prices.csv?” ');
});

test('what the model read in a pushed branch and the warning of an agent about it are one row, counted once, with one question for both', () => {
  vi.stubGlobal('ResizeObserver', class {});
  const first = withHomeDay(makeDemo(NOW), 'told', NOW).events[0]!;
  const app = first.type === 'snapshot' ? first.state : null!;
  const l = app.branchLooks!.find((x) => x.id === 'l-person')!;
  const f = l.findings[0] as Extract<BranchFinding, { what: string }>;
  const drawn = (x: BranchLook) => {
    const s = { model: modelOf({ ...app, branchLooks: [x] }), room: [300, 900], width: 460 } as unknown as SideProps;
    const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    return [
      text(renderToStaticMarkup(createElement(ToldSide, { s, thing: { kind: 'told', chatId: x.chatId, look: x.id } }))),
      text(renderToStaticMarkup(createElement(ToldLine, { s, c: s.model.chat(x.chatId)! }))),
    ] as const;
  };
  const [page, line] = drawn(l);
  expect(page).toMatch(/Made-up value · For you to decide Nobody said how long .* 90 seconds\. Sonnet read it in src\/hand-over\.ts ?, line 12 ?\. Nobody told you, as far as it can see\. const WAIT_SECONDS = 90; Implementer wrote “ ?Decided alone: .* goes in\. ?” Copy a question I know The whole report What you were told/);
  expect(line).toContain('1 thing that you may not have heard');
  const { warned } = f;
  // Its kind is said only when he has to decide; a text from outside keeps its mark.
  const read = { ...l, findings: [{ ...f, warned: { ...warned!, kind: 'never real' as const, outside: { what: 'a page on the web' } as never, unplaced: true as const } }] };
  expect(drawn(read)[0]).toMatch(/Made-up value Nobody said .* Implementer wrote \(it can be about another branch\) “ ?Decided .*” Its sender had read text from outside before: a page on the web\. Copy a question/);
  // The same words stand at what the model read in a command that can be of another branch.
  const ran = { ...l, findings: [{ ...f, warned: undefined, place: { chatId: l.chatId, seq: 1, agent: 'Labels' }, unplaced: true as const }] };
  expect(drawn(ran)[0]).toContain('Sonnet read it in a command of Labels (it can be about another branch).');
  // Also when a third text says the same: the row with the warning never goes for it, as his words stand nowhere else.
  const third: BranchFinding = { ...warned!, id: 'third', text: `${f.what} It is in the code.`, loud: true };
  expect(drawn({ ...l, findings: [f, third] })[0]).toContain('Decided alone');
  expect(questionOf(modelOf(app), l, f)).toMatch(/^Sonnet read the change and says: “Nobody said how long .*“const WAIT_SECONDS = 90;” Your agent “Implementer” wrote: “Decided alone: .* goes in\.” I did not read that from you\. Is it so, and what does it mean for me\?$/);
  vi.unstubAllGlobals();
});

test('an open chat says what went wrong in it, each with its place, and only the last three', () => {
  const w = (id: string, x: Partial<Watched> = {}): Watched => ({ id, kind: 'again', what: 'npm test', times: 4, since: ago(10), seq: 7, ...x });
  const by = { callId: 'a1', name: 'Fix the cart' };
  const c = chat('one', { agents: [agent('a1')], watched: [w('1'), w('2'), w('3', { kind: 'taken', how: 'forced', what: 'git push -f', agent: by }), w('4', { kind: 'lost', times: undefined, what: 'Gone', agent: { callId: 'x', name: 'Gone' } })] });
  const s = { model: modelOf({ chats: [c] }) } as unknown as SideProps;
  const text = renderToStaticMarkup(createElement(WatchedLines, { s, c })).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  expect(text).toBe(' “npm test” failed 4 times in a row I know 1 more before it Agent Fix the cart: A push with force: git push -f I know Agent “Gone” ended without a report I know ');
  expect(c.watched!.slice(1).map((x) => watchedAt(c, x))).toEqual([{ kind: 'chat', id: 'one', seq: 7 }, { kind: 'agent', chatId: 'one', agentId: 'a1' }, { kind: 'chat', id: 'one', seq: 7 }]);
});

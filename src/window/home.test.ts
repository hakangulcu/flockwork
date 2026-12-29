import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { NO_PLACE_OF_AGENT } from '../shared/request';
import { NO_PLACE, type Account, type AccountLimits, type Chat, type ChatAgent, type ChatState, type RequestAbout, type TaskChecks, type TranscriptItem } from '../shared/protocol';
import { leftWords, limitWords, paceWords } from './accountWords';
import { warningOf } from './calm/dialogs/limits';
import { allOf } from './calm/find/found';
import { useWords } from './calm/settings/use';
import { alertsOf } from './chatNow';
import { StatusBar } from './components/chrome';
import { Home } from './components/Home';
import { makeDemo } from './demo/data';
import { withDay, type Day } from './demo/days';
import { withMapDay } from './demo/map-day';
import { withQuietDay } from './demo/quiet-day';
import { withSwarm } from './demo/swarm';
import { homeNow, piecesOf } from './home-new/brought';
import { counted, foldedText, holdRows, homeOf, mergeAsks, needCards, needYou, nextMerge, placeCards, readyTasks, share, type Merges, type NeedCard, type Slots } from './home';
import { areasOf, saysOf } from './map/scene';
import { Model, clock, resetTime, stepText, tellTimesAs, troubleOf } from './model';
import { beneath, whatShuts, type Spot } from './state/back';
import { lookedAt, notAhead } from './state/look-back';
import { initialState, reduce, type ClientState } from './state/reducer';
import { needsDetail } from './triage';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const day = (d: Day) => {
  const data = withDay(withSwarm(makeDemo(NOW), NOW), d, NOW);
  const s = data.events.reduce(reduce, initialState);
  const projects = s.app!.projects.map((p) => ({ ...p, trusted: { at: ago(9), folder: '/' } }));
  return { state: { ...s, app: { ...s.app!, projects, tasks: s.app!.tasks.map((t) => ({ ...t, checks: tested })) } }, since: data.lookedAt! };
};
const tested: TaskChecks = { failed: 0, kinds: [{ kind: 'test', is: 'passed', at: '', files: 0 }] };
const modelOf = (s: ClientState) => new Model(s.app!, s.transcripts, new Set(), NOW, s.answered);
const quietDay = () => {
  const data = withQuietDay(makeDemo(NOW), NOW);
  return { state: data.events.reduce(reduce, initialState), since: data.lookedAt! };
};
const none: Merges = new Map();
const git = vi.hoisted(() => ({ says: new Map() as Merges }));
vi.mock('./state/merges', () => ({ useMerges: () => git.says }));
// The page as it is drawn at first: its text, and each line of what needs the user with its buttons (* the filled ones).
const drawn = (s: ClientState, since: string, says = none) => {
  git.says = says;
  vi.stubGlobal('innerWidth', 1440);
  vi.stubGlobal('innerHeight', 900);
  const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const html = renderToStaticMarkup(createElement(Home, { model: modelOf(s), conn: {} as never, since, noAccount: null, onAct: () => {}, onMerges: () => {} }));
  const lines = [...html.matchAll(/<article[^>]*>(.*?)<\/article>/gs)].map(([, x]) => ({ text: text(x!), buttons: [...x!.matchAll(/<button[^>]*class="ui-button([^"]*)"[^>]*>(.*?)<\/button>/gs)].map((b) => text(b[2]!) + (b[1]!.includes('filled') ? '*' : '')), waits: [...x!.matchAll(/<button[^>]*class="ui-button[^"]*cooling"[^>]*>(.*?)<\/button>/gs)].map((b) => text(b[1]!)) }));
  return { text: text(html), lines };
};
const agent = (n: number, state: ChatAgent['state'], min = 1): ChatAgent => ({ id: `a${n}`, parentId: null, callId: `a${n}`, name: 'Read', kind: 'Explore', state, step: null, startedAt: ago(9), endedAt: state === 'working' ? null : ago(min) });
const change = (s: ClientState, id: string, x: Partial<Chat>) => reduce(s, { type: 'chat', chat: { ...s.app!.chats.find((c) => c.id === id)!, ...x } });
const say = (s: ClientState, chatId: string, at: string, item: TranscriptItem) => reduce(s, { type: 'transcript', event: { chatId, seq: 100 + (s.transcripts[chatId]?.length ?? 0), at, item } });

describe('needs you', () => {
  it('has a card for each chat that the badges count, whatever it waits for', () => {
    const model = modelOf(day('heavy').state);
    const cards = needCards(model);
    expect(cards.map((c) => c.id).sort()).toEqual(needYou(model).map((c) => c.id).sort());
    for (const c of cards) expect(c.text, c.name).not.toBe('');
  });

  it('puts a permission first, then a question, what is silent, a crash and a limit; of each what holds up more chats, then the oldest', () => {
    const { state } = day('calm');
    const ids = state.app!.chats.filter((c) => c.isCoder).map((c) => c.id);
    const set = (s: ClientState, i: number, to: ChatState, min: number, x: Partial<Chat> = {}) => change(s, ids[i]!, { state: to, step: null, lastTurnAt: ago(min), ...x });
    let s = set(state, 0, 'account_limit', 90);
    s = set(s, 1, 'crashed', 80);
    s = say(set(s, 2, 'needs_permission', 5), ids[2]!, ago(5), { type: 'permission_request', requestId: 'a', tool: 'Bash', input: { command: 'ls' } });
    s = say(set(s, 3, 'needs_permission', 50), ids[3]!, ago(50), { type: 'permission_request', requestId: 'b', tool: 'Bash', input: { command: 'ls' } });
    s = set(s, 4, 'asked_you', 60);
    s = set(s, 5, 'asked_you', 10); // two wait for it, one of them through the other
    s = change(change(s, 't-sw5-lead', { state: 'waiting_for_chat', waitingFor: ids[5]! }), 't-sw6-lead', { state: 'waiting_for_chat', waitingFor: 't-sw5-lead' });
    s = set(s, 7, 'working', 14, { quietSince: ago(14) });
    s = { ...s, app: { ...s.app!, limits: [] } }; // nobody knows when the limit ends
    const cards = needCards(modelOf(s));
    expect(cards.map((c) => c.id)).toEqual([3, 2, 5, 4, 7, 1, 0].map((i) => ids[i]));
    expect(cards[2]!.waits).toBe('Two chats wait for this.');
  });

  it('allows from a card only what the card can show, with every sign that hides or turns the order written out', () => {
    const heavy = day('heavy').state;
    const coder = 't-sw2-code';
    const card = (s: ClientState) => needCards(modelOf(s)).find((c) => c.id === coder)!;
    const asks = (tool: string, input: unknown, about?: RequestAbout) =>
      card(say(reduce(heavy, { type: 'permission_answered', chatId: coder, requestId: 'perm-t-sw2' }), coder, ago(1), { type: 'permission_request', requestId: 'r', tool, input, about }));
    expect(card(heavy)).toMatchObject({ word: 'Wants to run a command', text: 'npm run index:rebuild', pending: { short: true } });
    expect(asks('Bash', { command: 'x'.repeat(5000) }).pending).toMatchObject({ requestId: 'r', short: false });
    expect(asks('WebFetch', { url: 'https://a.example' }).pending).toMatchObject({ short: false });
    // What the app knows of it is no part of the line: it is read first, where all of it stands.
    const cwd = heavy.app!.chats.find((c) => c.id === coder)!.cwd;
    const about = { place: 'Shop · Search', folder: cwd, branch: null, why: null, order: null, waits: [], facts: [], tellsAll: false };
    const says = (more: Partial<RequestAbout>) => asks('Bash', { command: 'git push' }, { ...about, ...more }).pending!.short;
    expect([says({}), says({ facts: ['Pushes to origin'] }), says({ folder: '/elsewhere' }), says({ place: NO_PLACE }), says({ place: NO_PLACE_OF_AGENT })]).toEqual([true, false, false, false, false]);
    // agy's: its command is all of it only in the folder that the chat works in, and with no other field.
    const agy = (input: object) => asks('run_command', input);
    expect(agy({ CommandLine: 'git push', Cwd: cwd })).toMatchObject({ word: 'Wants to run a command', text: 'git push', pending: { short: true } });
    expect(agy({ CommandLine: 'git push', WaitMsBeforeAsync: 500, BypassSandbox: true })).toMatchObject({ word: 'Wants to run a command outside the sandbox', text: 'git push', pending: { short: false } });
    expect(agy({ CommandLine: 'npm start', IsDaemon: true })).toMatchObject({ word: 'Wants to run a command in the background', text: 'npm start', pending: { short: false } });
    expect(agy({ CommandLine: 'git push', Cwd: '/elsewhere' }).pending).toMatchObject({ short: false });
    expect(agy({ command: 'git status', CommandLine: 'git push' })).toMatchObject({ text: '{"command":"git status","CommandLine":"git push"}', pending: { short: false } });
    // Only a tool that the CLI has for its files changes a file; any other is called by its own name, and all that it gets can be read.
    expect(asks('Write', { file_path: `${heavy.app!.chats.find((c) => c.id === coder)!.cwd}/src/a.ts`, content: 'x' })).toMatchObject({ word: 'Wants to change a.ts', text: 'src/a.ts' });
    const merge = asks('mcp__github__create_or_update_file', { owner: 'acme', repo: 'prod', path: 'deploy.yml', content: 'replicas: 0' });
    expect(merge).toMatchObject({ word: 'Wants to use mcp__github__create_or_update_file', pending: { short: false } });
    for (const part of ['acme', 'prod', 'deploy.yml', 'replicas: 0']) expect(merge.text).toContain(part);
    // Lines and spaces stay; what is no plain space, or cannot be seen, does not pass for one.
    expect(asks('Bash', { command: 'ls   -a\n\trm \u202e~ fr-\u00a0\u200b' }).text).toBe('ls   -a\n\trm ⟨U+202E⟩~ fr-⟨U+00A0⟩⟨U+200B⟩');
  });

  it('shows the oldest of several things that a chat has for the user, and says how many more there are', () => {
    const { state } = day('calm');
    const id = 't-sw2-code';
    const ask = (requestId: string, question: string): TranscriptItem => ({ type: 'question', requestId, questions: [{ question, header: '', options: [], multiSelect: false }] });
    const need = (what: string, min: number) => ({ id: what, what, at: ago(min) });
    const one = (s: ClientState) => needCards(modelOf(s)).find((c) => c.id === id)!;
    expect(one(change(state, id, { state: 'idle', needs: [need('Set the key', 50), need('Renew the token', 5)] as Chat['needs'] }))).toMatchObject({ text: 'Set the key.', waits: 'And one more.' });
    let s = change(state, id, { state: 'asked_you' });
    s = say(say(s, id, ago(9), ask('q1', 'Which database?')), id, ago(8), ask('q2', 'Delete the backup?'));
    expect(one(s)).toMatchObject({ text: 'Which database?', waits: 'And one more.', ask: { requestId: 'q1' } });
  });

  it('sends the user to where a chat outside the app asks, found there or one the app had already, and says for how long it waits', () => {
    const quiet = quietDay();
    const model = modelOf(quiet.state);
    const h = homeOf(model, none, quiet.since);
    expect([h.title, model.dot(model.chat('q-returns')!)]).toEqual(['One chat needs you', 'waiting']);
    // "Its terminal" is the tab of a chat of the app: this one asks in a window of his own.
    expect(h.needs).toMatchObject([{ id: 'q-returns', word: 'Waits in your terminal', text: 'It asked you something 6 min ago. Answer it there.', ask: null, pending: null, can: null }]);
    const there = model.chat('q-returns')!;
    expect([stepText(there), model.infoOf(there).doing, needsDetail(model, there).body, saysOf(model, there), model.whereFound(there)]).toEqual(['Waiting for your answer in your terminal', 'Needs you: answer it in your terminal', 'Answer it in your terminal.', 'Asks you in your terminal', 'Open in your terminal']);
    const ours = modelOf(change(day('calm').state, 't-sw2-code', { state: 'starting', step: null, screenWaits: 'It has not started yet.' }));
    expect(needCards(ours).find((c) => c.id === 't-sw2-code')).toMatchObject({ word: 'Waits in its terminal', text: 'It has not started yet.' });
    expect(needCards(modelOf(day('first').state))[0]).toMatchObject({ id: 'f-1', text: 'It asked you something 4 min ago. Answer it there.' });
  });
});

it('has a line for each chat that needs the user, with its reason in words; Stop is never the button that stands out', () => {
  const heavy = day('heavy');
  const { lines } = drawn(heavy.state, heavy.since);
  expect(lines).toHaveLength(needYou(modelOf(heavy.state)).length);
  const line = (name: string) => lines.find((l) => l.text.startsWith(name));
  expect(line('Implementer in Search filters')).toMatchObject({ text: expect.stringContaining('Wants to run a command npm run index:rebuild') });
  expect(line('Implementer in Push alerts')).toMatchObject({ text: expect.stringContaining('Asks a question Keep the old token table for one more release?'), buttons: ['Answer'] });
  expect(line('Plan the week')).toMatchObject({ text: expect.stringContaining('Waits in the Claude app') });
  expect(line('Implementer in Schema checks')).toMatchObject({ text: expect.stringContaining('Failed The CLI ended with code 1.') });
  expect(line('Implementer in Checkout errors')).toMatchObject({ text: expect.stringContaining('Silent Nothing new for 14 min, last: npm run test:browser'), buttons: ['Look', 'Stop'] });
  expect(line('Implementer in Schema checks')!.buttons).toEqual(['Look', 'Restart*']); // what was "Look" is still that when a stuck chat crashes
  // What does something takes no press at once: another line or another button may just have come there.
  expect([...new Set(lines.flatMap((l) => l.waits))].sort()).toEqual(['Restart', 'Stop']);
});

it('folds what is more than about eight into one line that says what they want', () => {
  const cards = needCards(modelOf(day('heavy').state));
  const of = (...kinds: NeedCard['kind'][]) => kinds.map((kind) => ({ ...cards[0]!, kind }));
  expect(foldedText(of('question', 'question', 'question', 'crashed'))).toBe('4 more: 3 questions, 1 failed');
  expect(foldedText(of('permission', 'stuck', 'limit'))).toBe('3 more: 1 permission, 1 silent, 1 at its limit');
});

describe('work that ended with a problem', () => {
  const { state, since } = day('calm');
  const cost = state.app!.tasks.find((t) => t.name === 'Cost report')!;
  const ended = (x: Partial<Chat>, id = cost.coderChatId!) => modelOf(change(state, id, { state: 'idle', ...x }));
  const row = (m: Model, says = none) => homeOf(m, says, since).since.filter((r) => r.name === 'Cost report').map((r) => [r.sign, r.text, r.act]);

  it('says what failed: agents of the turn, and its last command; and it is not called done', () => {
    expect(row(ended({}))).toEqual([['done', 'Finished', 'Open']]);
    expect(row(ended({ agents: [agent(1, 'failed'), agent(2, 'failed', 200), agent(3, 'done')] }))).toEqual([['problem', 'Done, 2 agents failed', 'Look']]);
    expect(row(ended({ failedCommand: 'npm run docs' }))).toEqual([['done', 'Finished', 'Open']]); // in a task its checks count
    const broken = { ...state, app: { ...state.app!, tasks: state.app!.tasks.map((t) => (t.id === cost.id ? { ...t, checks: { failed: 2, kinds: [] } } : t)) } };
    const test = modelOf(change(broken, cost.coderChatId!, { state: 'idle' }));
    expect(row(test)).toEqual([['problem', 'Done, 2 checks failed', 'Look']]);
    expect(row(test, new Map([[mergeAsks(test).find((a) => a.taskId === cost.id)!.key, { step: 'ready', way: 'merge' }]]))).toEqual([['problem', 'Not ready: 2 checks failed', 'Review']]);
    expect(test.outcome(test.chat(cost.coderChatId)!)).toEqual({ is: 'problem', word: 'Problem', label: 'Done, 2 checks failed' });
  });

  it('is told of what is over only, and not of what the user does now', () => {
    const is = (x: Partial<Chat>) => {
      const m = ended(x);
      return m.outcome(m.chat(cost.coderChatId)!).is;
    };
    expect(is({ agents: [agent(1, 'failed')], state: 'finished_unread' })).toBe('problem');
    for (const x of [{ state: 'working' }, { state: 'crashed' }, { state: 'stopped' }] as const) expect(is({ agents: [agent(1, 'failed')], ...x })).toBe({ working: 'working', crashed: 'crashed', stopped: 'paused' }[x.state]);
  });

  it('shows in the line of a task at work, and in the line of the quiet chats', () => {
    const work = homeOf(modelOf(day('calm').state), none, since).work.find((r) => r.name === 'Move orders to Postgres')!;
    expect(work.does).toMatch(/^\d+ agents at work, 2 failed$/);
    const other = change(state, cost.coderChatId!, { state: 'working', step: { text: 'Editing cost.ts', since: ago(1) } });
    const lead = change(other, `${cost.id}-lead`, { agents: [agent(1, 'failed')] });
    expect(homeOf(modelOf(lead), none, since).work.find((r) => r.name === 'Cost report')!.does).toBe('Editing cost.ts, 1 agent failed');
    const quiet = quietDay();
    const h = homeOf(modelOf(change(quiet.state, 'q-costs', { agents: [agent(1, 'failed')] })), none, quiet.since);
    expect(h.quiet.text).toBe('Eight quiet chats, the last one 13 h ago, one with a problem');
    expect(h.quiet.rows.find((r) => r.name === 'Costs')).toMatchObject({ state: 'problem', does: 'Done, 1 agent failed' });
  });
});

it('counts every task that is ready to merge, also one that "Since you last looked" has', () => {
  const { state, since } = day('calm');
  const says: Merges = new Map(mergeAsks(modelOf(state)).map((a) => [a.key, { step: 'ready', way: 'merge' }]));
  const { text } = drawn(state, since, says);
  expect(text).toContain('Cost report Data platform: Ready to merge');
  expect(says.size).toBeGreaterThan(1);
  expect(text).toContain(`${counted(says.size, 'task')} are ready to merge`);
});

describe('the places of the cards', () => {
  const start: Slots = { slots: [], rest: [], folded: false, all: false };
  it('fold what is more into one line', () => {
    expect(placeCards(start, ['a', 'b', 'c', 'd'], 3, false, false)).toEqual({ slots: ['a', 'b', 'c', 'd'], rest: [], folded: false, all: false }); // a line for one saves no room
    expect(placeCards(start, ['a', 'b', 'c', 'd', 'e'], 3, false, false)).toEqual({ slots: ['a', 'b', 'c'], rest: ['d', 'e'], folded: true, all: false });
    expect(placeCards(start, ['a', 'b', 'c', 'd', 'e'], 3, true, false).slots).toHaveLength(5);
  });

  it('hold still under the pointer: an answered card leaves its place empty, a new one comes last', () => {
    const full = placeCards(start, ['a', 'b', 'c', 'd', 'e'], 3, false, false);
    const held = placeCards(full, ['e', 'c', 'x', 'a', 'd'], 3, false, true);
    expect(held).toEqual({ slots: ['a', null, 'c'], rest: ['d', 'e', 'x'], folded: true, all: false });
    expect(placeCards(held, ['c', 'x', 'a', 'e'], 3, false, true).rest).toEqual([null, 'e', 'x']);
    expect(placeCards(held, ['e', 'c', 'x', 'a', 'd'], 3, false, false).slots).toEqual(['e', 'c', 'x']);
    // Also when there is room for it, or none was there: a card more would push the list below.
    const three = placeCards(start, ['a', 'b', 'c'], 3, false, false);
    expect(placeCards(three, ['x', 'y', 'a', 'b', 'c'], 3, false, true)).toEqual({ slots: ['a', 'b', 'c'], rest: ['x', 'y'], folded: false, all: false });
    expect(placeCards(start, ['x'], 3, false, true)).toMatchObject({ slots: [], rest: ['x'] });
    expect(placeCards(held, ['a', 'c', 'd', 'e', 'x'], 3, true, true).slots).toHaveLength(5); // the user's own click on Show all
  });
});

it('the lines of a list hold still under the pointer: one that is over keeps its place, new ones wait', () => {
  const rows = (...keys: string[]) => keys.map((key) => ({ key, is: 'on' }));
  const over = (r: { key: string; is: string }) => ({ ...r, is: 'over' });
  const shown = holdRows(null, rows('a', 'b', 'c'), true, over); // the first look
  expect(shown).toEqual({ rows: rows('a', 'b', 'c'), more: 0 });
  const held = holdRows(shown.rows, [{ key: 'x', is: 'on' }, { key: 'c', is: 'new text' }, { key: 'a', is: 'on' }], true, over);
  expect(held).toEqual({ rows: [{ key: 'a', is: 'on' }, { key: 'b', is: 'over' }, { key: 'c', is: 'new text' }], more: 1 });
  expect(holdRows(held.rows, rows('x', 'c', 'a'), false, over).rows).toEqual(rows('x', 'c', 'a'));
});

describe('the line under the title', () => {
  const line = (s: ClientState) => homeOf(modelOf(s), none, ago(0)).line;
  const account = (s: ClientState, id: string, x: Partial<AccountLimits>, a: Partial<Account> = {}): ClientState => ({
    ...s,
    app: { ...s.app!, accounts: s.app!.accounts.map((y) => (y.id === id ? { ...y, ...a } : y)), limits: s.app!.limits.map((l) => (l.accountId === id ? { ...l, ...x } : l)) },
  });

  it('counts every chat that works, in tasks and in terminals, and names an account with little left', () => {
    const { state } = quietDay();
    expect(line(state)).toMatch(/^One chat is at work\. Claude Personal has 7% of its week left \(resets .+\)\.$/);
    const { state: busy } = day('calm');
    const works = busy.app!.chats.filter((c) => modelOf(busy).dot(c) === 'working');
    expect(works.some((c) => c.found) && works.some((c) => c.taskId)).toBe(true);
    expect(line(busy)).toContain(`${counted(works.length, 'chat')} are at work in 3 projects`);
  });

  it('counts the chats at work as the bottom line does, not one that also needs the user; the earlier page also one without a sign that they have looked at', () => {
    const { state } = quietDay();
    const chat: Chat = { ...state.app!.chats[0]!, state: 'working', step: null, agents: [], quietSince: null };
    const both = (x: Partial<Chat>, seen: string[] = []) => {
      const c = { ...chat, ...x };
      const m = new Model({ ...state.app!, chats: [c] }, {}, new Set(), NOW, {}, false, seen);
      const line = renderToStaticMarkup(createElement(StatusBar, { model: m, needs: 0, status: 'open', engineNote: '', onNeeds() {}, onNight() {}, onSetup() {}, children: null })).replace(/<[^>]*>/g, ' ');
      return [homeOf(m, none, ago(0)).line.split(' at work')[0], /(\S+)(?:\s+chats?)?\s+at work/.exec(line)![1]];
    };
    expect(both({})).toEqual(['One chat is', '1']);
    expect(both({ needs: [{ id: 'n1', what: 'Sign in to npm', mergeOf: null, at: ago(3) }] })).toEqual(['Nothing else is', 'Nobody']);
    const silent = { ...chat, quietSince: ago(9) };
    expect(both(silent, [troubleOf(silent)!])[0]).toBe('One chat is');
  });

  it('says in the bottom line that an account is used up while it is, and only then', () => {
    const { app } = quietDay().state;
    const a = app!.accounts.find((x) => x.id === 'acc-work')!;
    const line = (limits: Partial<AccountLimits>) => {
      const l: AccountLimits = { accountId: a.id, fiveHour: null, weekly: { usedPct: 10, resetsAt: ago(-3000) }, updatedAt: ago(3), reported: true, ...limits };
      const m = new Model({ ...app!, accounts: [a], limits: [l], chats: [] }, {}, new Set(), NOW);
      return renderToStaticMarkup(createElement(StatusBar, { model: m, needs: 0, status: 'open', engineNote: '', onNeeds() {}, onNight() {}, onSetup() {}, children: null })).replace(/<[^>]*>/g, ' ');
    };
    expect(line({ fiveHour: { usedPct: 100, resetsAt: ago(-50) } })).toMatch(/5h\s+used up/);
    expect(line({ fiveHour: { usedPct: 100, resetsAt: ago(1) } })).toMatch(/week\s+90%/); // it has reset since
    expect(line({ fiveHour: { usedPct: 10, resetsAt: ago(1) }, weekly: { usedPct: 40, resetsAt: ago(1) } })).toMatch(/not known now(?!.*%)/s);
    expect(line({ fiveHour: null, weekly: { usedPct: 40, resetsAt: ago(1) }, blockedUntil: ago(-50), blockedAt: ago(1) })).toMatch(/used up(?!.*%)/s);
    expect(line({ fiveHour: { usedPct: 40, resetsAt: ago(-50) }, blockedUntil: ago(-50), blockedAt: ago(1) })).toMatch(/used up(?!.*60%)/s);
  });

  it('says that every account has room only when each one is known to have some', () => {
    const room = { fiveHour: { usedPct: 85, resetsAt: ago(-60) }, weekly: { usedPct: 40, resetsAt: ago(-600) }, updatedAt: ago(1) };
    let s = quietDay().state;
    s = { ...s, app: { ...s.app!, accounts: s.app!.accounts.filter((a) => a.id !== 'acc-gemini-3') } };
    s = account(s, 'acc-personal', room);
    const all = 'One chat is at work, and every account has room.';
    expect(line(s)).toBe(all);
    expect(line(account(s, 'acc-personal', { fiveHour: { usedPct: 86, resetsAt: ago(-60) } }))).toMatch(/has 14% of its 5 hours left/);
    expect(line(account(s, 'acc-personal', { weekly: { usedPct: 93, resetsAt: ago(5) } }))).toBe(all); // that week is over
    expect(line(account(s, 'acc-personal', { weekly: { usedPct: 100, resetsAt: ago(-60) } }))).toMatch(/^One chat is at work\. Claude Personal is used up until .+\.$/);
    for (const unknown of [account(s, 'acc-personal', {}, { signedIn: false }), account(s, 'acc-personal', { reported: false }), account(s, 'acc-personal', { updatedAt: ago(24 * 60) })]) expect(line(unknown)).toBe('One chat is at work.');
  });
});

it('a chat stands in the same group here and on the map, whoever opened it there', () => {
  for (const data of [withQuietDay(makeDemo(NOW), NOW), withDay(withSwarm(makeDemo(NOW), NOW), 'heavy', NOW), withMapDay(makeDemo(NOW), NOW)]) {
    const model = modelOf(data.events.reduce(reduce, initialState));
    const h = homeOf(model, none, ago(0));
    const areas = model.projects.flatMap((p) => areasOf(model, p));
    const at = (id: string) => areas.find((a) => a.chats.some((c) => c.id === id))!;
    const rows = [...h.work, ...h.quiet.rows];
    const there = (r: (typeof rows)[number]) => / (in your terminal|in the Claude app|run by a command)$/.test(r.where);
    expect(rows.some(there)).toBe(true);
    for (const r of rows) expect(at(r.chatId).key, r.name).toBe(r.taskId ?? `${there(r) ? 'term' : 'lone'}:${r.projectId}`);
  }
});

describe('since you last looked', () => {
  it('tells what ended, failed, merged and moved after it, the newest first, and nothing older', () => {
    const { state, since } = day('calm');
    const model = modelOf(state);
    const asks = mergeAsks(model);
    const cost = state.app!.tasks.find((t) => t.name === 'Cost report')!.id;
    const merges: Merges = new Map([[asks.find((a) => a.taskId === cost)!.key, { step: 'ready', way: 'merge' }]]);
    const h = homeOf(model, merges, since);
    expect(h.title).toBe('Nothing needs you');
    expect(h.since.map((r) => [r.name, r.text, r.act, !!r.trail])).toEqual([
      ['Rate limits', 'Merged into main', null, false],
      ['Cost report', 'Ready to merge', 'Review', true],
      ['Rename the env vars', 'Finished', 'Open', true],
      ['Offline mode', 'Claude Personal was used up, it went on in Claude Work', null, false],
      ['Move orders to Postgres', '2 of 50 agents failed, the chat went on', 'Look', true],
    ]);
    expect(homeOf(model, merges, ago(0)).since).toEqual([]);
    // A chat that works again is no news.
    expect(homeOf(modelOf(change(state, `${cost}-code`, { state: 'working' })), none, since).since.map((r) => r.name)).not.toContain('Cost report');
  });

  it('counts from when the window went to the back, but a short look elsewhere is the same look', () => {
    const l = { since: ago(300), left: ago(60) };
    expect(lookedAt(l, NOW)).toBe(ago(60));
    expect(lookedAt({ ...l, left: ago(2) }, NOW)).toBe(ago(300));
    expect(lookedAt({ ...l, left: null }, NOW)).toBe(ago(300)); // in front
    expect(lookedAt({ since: ago(60), left: ago(300) }, NOW)).toBe(ago(60)); // the app died in front: never backwards
  });

  it('does not wait for a time that the clock of the Mac took back', () => {
    const ok = { since: ago(300), left: ago(60) };
    expect(notAhead(ok, NOW)).toBe(ok);
    expect(notAhead({ since: ago(-900), left: null }, NOW)).toEqual({ since: ago(0), left: null });
    expect(notAhead({ since: ago(300), left: ago(-900) }, NOW)).toEqual({ since: ago(300), left: ago(0) });
  });
});

describe('Escape', () => {
  const chat: Spot = { sel: 'c', panel: 'chat', full: false };
  const over: Spot = { sel: 'm#1', panel: 'message', full: false };
  const history: Spot = { sel: null, panel: 'history', full: false };
  const none: Spot = { sel: null, panel: '', full: false };
  it('shuts what was opened last, and shows what was under it', () => {
    const from = (x: Spot) => whatShuts({ trail: false, ...x, fromHome: true });
    let under = beneath(null, none, chat);
    expect([under, from(chat)]).toEqual([null, 'home']);
    under = beneath(under, chat, over);
    expect([under, from(over)]).toEqual([chat, 'over']);
    under = beneath(under, over, history); // one after the other over the same chat
    expect([under, from(history)]).toEqual([chat, 'over']);
    expect(beneath(under, history, chat)).toBeNull();
    expect(beneath(null, none, history)).toBeNull(); // over nothing
    expect(from({ ...chat, full: true })).toBe('full');
    expect(whatShuts({ trail: true, ...history, fromHome: true })).toBe('trail');
    expect(whatShuts({ settings: true, trail: true, ...history, fromHome: true })).toBe('settings'); // they lie over the trail too
    expect(whatShuts({ trail: false, tree: true, ...chat, fromHome: true })).toBe('tree'); // agents unfolded on the map after the chat was opened
    expect(whatShuts({ trail: false, ...chat, fromHome: false })).toBe('place');
    expect(whatShuts({ trail: false, ...none, fromHome: false })).toBeNull();
  });
});

describe('home', () => {
  it('asks git about a task once, and only while its chats rest', () => {
    const { state } = day('calm');
    const asks = mergeAsks(modelOf(state));
    expect(asks.length).toBeGreaterThan(0);
    const { taskId } = asks[0]!;
    // The engine's answer to that very question can bring the task or its chat again, unchanged: no new question.
    const task = state.app!.tasks.find((t) => t.id === taskId)!;
    const again = change(reduce(state, { type: 'task', task: { ...task } }), task.coderChatId!, {});
    expect(mergeAsks(modelOf(again))).toEqual(asks);
    expect(mergeAsks(modelOf(change(state, task.coderChatId!, { state: 'working' }))).some((a) => a.taskId === taskId)).toBe(false);
    // Another chat is still at its work: no page says that it is ready.
    expect(mergeAsks(modelOf(reduce(state, { type: 'task', task: { ...task, waitsFor: ['somebody'] } }))).some((a) => a.taskId === taskId)).toBe(false);
    expect(mergeAsks(modelOf(reduce(state, { type: 'task', task: { ...task, merged: { head: 'x', at: ago(1) } } }))).some((a) => a.taskId === taskId)).toBe(false);
  });

  it('asks git anew once another task of the project is merged, and says ready until git answers', () => {
    const { state } = day('calm');
    const [first] = mergeAsks(modelOf(state));
    const { projectId } = state.app!.tasks.find((t) => t.id === first!.taskId)!;
    const after = (of: string) => modelOf(reduce(state, { type: 'task', task: { ...state.app!.tasks[0]!, id: 'other', projectId: of, status: 'open', merged: { head: 'x', at: ago(0) } } }));
    const known: Merges = new Map(mergeAsks(modelOf(state)).map((a) => [a.key, { step: 'ready', way: 'merge' }]));
    const its = (m: Model) => [nextMerge(mergeAsks(m).filter((a) => a.taskId === first!.taskId), known, NOW).ask?.taskId, readyTasks(m, known).some((r) => r.taskId === first!.taskId)];
    expect([its(modelOf(state)), its(after(projectId)), its(after('elsewhere'))]).toEqual([[undefined, true], [first!.taskId, true], [undefined, true]]);
  });

  it('asks git again about a task only a while after a try that failed', () => {
    const asks = [{ taskId: 't1', key: 'k1' }, { taskId: 't2', key: 'k2' }];
    const bad: Merges = new Map([['k1', { step: 'blocked', way: 'merge', again: NOW + 60_000 }]]);
    expect(nextMerge(asks, null, NOW).ask).toBe(asks[0]);
    expect(nextMerge(asks, bad, NOW).ask).toBe(asks[1]);
    const all: Merges = new Map([['k1', bad.get('k1')!], ['k2', { step: 'ready', way: 'merge' }]]);
    expect(nextMerge(asks, all, NOW)).toEqual({ ask: undefined, at: NOW + 60_000 });
    expect(nextMerge(asks, all, NOW + 60_000).ask).toBe(asks[0]);
  });

  it('keeps every part that did not change, so that it is not drawn again', () => {
    const { state, since } = day('heavy');
    const was = homeOf(modelOf(state), none, since);
    const next = share(was, homeOf(modelOf(change(state, 'found-8', { step: { text: 'Reading other.log', since: ago(0) } })), none, since));
    expect(next.needs).toBe(was.needs);
    expect(next.work.filter((r, i) => r !== was.work[i]).map((r) => r.does)).toEqual(['Reading other.log']);
    expect(share(was, homeOf(modelOf(state), none, since))).toBe(was);
  });

  it('says that nothing is open only when nothing is', () => {
    const { state, since } = day('calm');
    const only = (x: Partial<Chat>[]) => ({ ...state, app: { ...state.app!, tasks: [], chats: x.map((c, i) => ({ ...state.app!.chats[0]!, taskId: null, parentId: null, step: null, agents: undefined, id: `c${i}`, ...c })) } });
    const open = (s: ClientState) => homeOf(modelOf(s), none, since).open;
    expect(open(only([]))).toBe(false);
    for (const st of ['idle', 'starting', 'waiting_for_chat'] as ChatState[]) expect(open(only([{ state: st }])), st).toBe(true);
  });

  it('has a line for all that works, and one folded line for the chats at rest', () => {
    const { state, since } = quietDay();
    const h = homeOf(modelOf(state), none, since);
    expect(h.work).toMatchObject([{ where: 'web-shop, in your terminal', does: '1 agent at work', time: '3 min', state: 'working' }]);
    expect([h.quiet.text, h.quiet.rows.length, h.quiet.rows[0]!.time]).toEqual(['Eight quiet chats, the last one 13 h ago', 8, '13 h']);
    const busy = day('calm');
    const work = homeOf(modelOf(busy.state), none, busy.since).work;
    expect(work[0]).toMatchObject({ name: 'Move orders to Postgres', where: 'Shop', taskId: 't-sw0' });
  });
});

it('names the day of what is not today: until when an account is used up, and when a chat ended', () => {
  const { state } = day('calm');
  const friday = ago(-(20 * 60)); // Friday 08:00 UTC, while NOW is a Thursday
  const limits: AccountLimits = { accountId: 'acc-work', fiveHour: { usedPct: 20, resetsAt: ago(-60) }, weekly: { usedPct: 97, resetsAt: friday }, updatedAt: ago(5), reported: true, blockedUntil: friday, blockedAt: ago(5) };
  const model = modelOf(reduce(state, { type: 'limits', limits }));
  expect(homeOf(model, none, ago(0)).left.find((x) => x.id === 'acc-work')!.note).toMatch(/^Used up until Fri /);
  tellTimesAs('en-BE-u-hc-h23');
  const at = (days: number) => new Date(2026, 11, 22 - days, 14, 5).toISOString();
  expect([0, 1, 6, 7].map((days) => clock(at(days), new Date(2026, 11, 22, 15).getTime()))).toEqual(['14:05', 'Mon 14:05', 'Wed 14:05', '15 Dec, 14:05']);
  // A time that was written before is not remembered over midnight, in another time zone or in the other way to write hours.
  const zone = process.env.TZ;
  const said = (now: string) => clock('2026-12-22T13:05:00Z', Date.parse(now));
  process.env.TZ = 'Europe/Brussels';
  const says = [said('2026-12-22T22:59:00Z'), said('2026-12-22T23:01:00Z')];
  process.env.TZ = 'Asia/Tokyo';
  says.push(said('2026-12-22T14:00:00Z'));
  tellTimesAs('en-US-u-hc-h12');
  says.push(said('2026-12-22T14:00:00Z'));
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
  expect(says).toEqual(['14:05', 'Tue 14:05', '22:05', '10:05 PM']);
  tellTimesAs();
});

it('no page names the next try of the app as the end of a limit, and each says when that try is where there is one', () => {
  const { state } = day('calm');
  const soon = ago(-5);
  const rule = (accounts: string[]) => ({ scope: { level: 'app' as const }, allowedAccounts: null, allowedProviders: null, mayPublish: null, maxChatAgeMinutes: null, text: '', defaults: { accountId: null, model: null, effort: null }, handover: { mode: 'order' as const, accounts } });
  const searched = (model: Model, c: Chat) => allOf({ model, projects: model.projects, view: 'all', shut: true, hasFolded: false, hasUnfolded: false, needingCount: 0 }).find((f) => f.id === `chat ${c.id}`)!.says();
  const says = (accounts: string[], key?: string, night = false) => {
    const block = { blockedUntil: soon, blockedAt: ago(0), blockedGuess: true as const };
    const limits: AccountLimits = { accountId: 'acc-work', fiveHour: { usedPct: 20, resetsAt: ago(-60) }, weekly: null, updatedAt: ago(5), reported: true, ...(key ? { models: { [key]: { resetsAt: null, ...block } } } : block) };
    const c = { ...state.app!.chats.find((x) => x.accountId === 'acc-work' && !x.removedAt && !x.found)!, state: 'account_limit' as const, limitModel: key ?? null, limitResetsAt: soon, limitGuess: true as const };
    const app = { ...state.app!, rules: [rule(accounts)], limits: [limits], chats: [c], ...(night ? { night: { since: ago(9), asks: 0, let: [] } } : {}) };
    const m = new Model(app, {}, new Set(), NOW);
    const [a, home] = [m.account('acc-work'), homeOf(m, none, ago(0))];
    const model = key && a.models.find((x) => x.label.toLowerCase().includes(key))?.id;
    return { search: searched(m, c), card: home.needs.map((n) => n.text).join() || alertsOf(m, c)[0]!.text, left: home.left.find((x) => x.id === a.id)!.note, warns: warningOf(m, a, model)!.text, ...(key ? {} : { line: home.line, brought: homeNow(m, piecesOf(m, none, new Set()), ago(0)).lines.join(' '), settings: useWords(m, a).join('. ') }) };
  };
  const tries = `The app tries again ${resetTime(soon, NOW)}`;
  for (const key of [undefined, 'sonnet']) {
    const [alone, not] = [says(['acc-work'], key), says([], key)];
    const night = says([], key, true);
    for (const text of [alone, not, night].flatMap((x) => Object.values(x))) expect(text).toMatch(/used up(?! until)/i);
    for (const x of [alone, night]) for (const [page, text] of Object.entries(x)) if (page !== 'line' && page !== 'search') expect(text, page).toContain(tries);
    for (const text of Object.values(night)) expect(text).not.toMatch(/another account|write to/i);
    for (const text of Object.values(not)) expect(text).not.toContain('tries again');
    // Without a rule the app still tries what he wrote; at its own next try (limitGuess) a chat that never ran there starts nothing.
    for (const text of [not.warns, not.brought, not.settings]) if (text) expect(text).toMatch(/tried .*every 5 minutes/);
    expect(not.card).toContain('It does not start by itself.');
    const c = { ...state.app!.chats[0]!, state: 'account_limit' as const, limitModel: key ?? null, limitResetsAt: null };
    expect(limitWords(new Model({ ...state.app!, limits: [], chats: [c] }, {}, new Set(), NOW), c).next).toMatch(/tried every 5 minutes; a turn that was cut off waits/);
  }
  const known = { ...state.app!.chats.find((x) => x.accountId === 'acc-work' && !x.removedAt && !x.found)!, state: 'account_limit' as const, limitModel: null, limitResetsAt: soon };
  expect(searched(new Model({ ...state.app!, chats: [known] }, {}, new Set(), NOW), known)).toBe(`Claude Work is used up until ${clock(soon, NOW)}.`);
});

it('says at an account when it will be used up at this pace, and nothing once that is old', () => {
  const { state } = day('calm');
  const later = (min: number) => ago(-min);
  const limits: AccountLimits = {
    accountId: 'acc-work',
    fiveHour: { usedPct: 40, resetsAt: later(150) },
    weekly: { usedPct: 30, resetsAt: later(4 * 1440) },
    updatedAt: ago(1),
    pace: [{ window: 'fiveHour', model: null, fullAt: later(100), resetsAt: later(150), goodUntil: later(19) }],
  };
  const model = modelOf(reduce(state, { type: 'limits', limits }));
  const [a, l] = [model.account('acc-work'), (m: Model) => homeOf(m, none, ago(0)).left.find((x) => x.id === 'acc-work')!.pace];
  const at = resetTime(later(100), NOW).replace('at ', 'by ');
  expect(l(model)).toEqual([expect.stringMatching(new RegExp(`^At this pace ${a.name} is used up ${at}, 50 minutes before it resets\\. \\w+ chats? works? on it\\.$`))]);
  expect(leftWords(model, a)).toContainEqual({ text: `used up ${at} at this pace`, tone: 'low' });
  const old = new Model({ ...model.app }, {}, new Set(), NOW + 20 * 60_000);
  expect([l(old), paceWords(old, a)]).toEqual([[], []]);
});

it('says that it still reads the chats on this Mac in place of how many work, until it has read them', () => {
  const { state, since } = day('calm');
  const reads: ClientState = { ...state, app: { ...state.app!, readsOpenChats: true } };
  expect(drawn(reads, since).text).toContain('Still reading the chats on this Mac.');
  expect(drawn(reads, since).text).not.toMatch(/(is|are) at work/);
  const read = drawn(reduce(reads, { type: 'open_chats_read' }), since).text;
  expect(read).toBe(drawn(state, since).text);
  expect(read).toMatch(/(is|are) at work/);
});

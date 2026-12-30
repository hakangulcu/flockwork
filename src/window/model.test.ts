import { describe, expect, it } from 'vitest';
import { GIVE_WORK, GO_ON, MORE_AGENTS, type AppState, type Chat, type ChatAgent, type ChatState, type Message, type ModelLimit, type Project, type RequestAbout, type RuleSet, type TranscriptItem } from '../shared/protocol';
import { agentTree } from './agents';
import { accountText } from './accountWords';
import { boxOf } from './allProjects';
import { makeDemo } from './demo/data';
import { withSwarm } from './demo/swarm';
import { needCards } from './home';
import { areasOf } from './map/scene';
import { sightOf } from './map/sight';
import { Model, accountBlocked, askedTo, accountIsFull, alternateModel, effectiveRules, freeMoveAccount, goesOnNow, handoverForMode, inputText, isRunning, isWorking, knowsParts, limitsText, matchModel, modelLabelOf, readNow, resetTime, tellTimesAs, seenNow, taskRun, troubleOf, writePreview, withoutProject, wantsTo } from './model';
import { span } from '../shared/describe';
import { sameWorkOf } from './sameWork';
import { needsDetail } from './triage';
import { WAITS_FOR_USER } from '../shared/describe';
import { shortName } from './components/icons';
import { hasScreen, whyNoScreen } from './components/Screen';
import { initialState, reduce, type ClientState } from './state/reducer';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const at = '2026-12-17T12:00:00Z';
const ask = (requestId: string): TranscriptItem => ({ type: 'permission_request', requestId, tool: 'Bash', input: { command: `run ${requestId}` } });

// The demo's coder chat 'c-tcode' waits on perm-1.
const start = () => makeDemo(NOW).events.reduce(reduce, initialState);
const add = (s: ClientState, ...items: TranscriptItem[]) =>
  items.reduce((x, item) => reduce(x, { type: 'transcript', event: { chatId: 'c-tcode', seq: x.transcripts['c-tcode']!.at(-1)!.seq + 1, at, item } }), s);
const setState = (s: ClientState, state: ChatState) => {
  const chat = s.app!.chats.find((c) => c.id === 'c-tcode')!;
  return reduce(s, { type: 'chat', chat: { ...chat, state, agents: state === 'working' ? chat.agents : undefined } });
};
const answer = (s: ClientState, requestId: string) => reduce(s, { type: 'permission_answered', chatId: 'c-tcode', requestId });
const info = (s: ClientState) => new Model(s.app!, s.transcripts, new Set(), NOW, s.answered).infoOf(s.app!.chats.find((c) => c.id === 'c-tcode')!);
const open = (s: ClientState) => info(s).open.map((p) => p.requestId);

describe('open permission requests', () => {
  it('lists every unanswered request while the chat needs permission', () => {
    const both = add(start(), ask('perm-2'));
    expect(open(both)).toEqual(['perm-1', 'perm-2']);
    expect(open(answer(both, 'perm-1'))).toEqual(['perm-2']);
    expect(open(add(both, { type: 'permission_closed', requestId: 'perm-1' }))).toEqual(['perm-2']); // answered on its own screen
  });

  it('carries what stands beside a request, and what git says of it later', () => {
    const about = (facts: string[]): RequestAbout => ({ place: 'Shop', folder: '/shop', branch: null, why: null, order: null, waits: [], facts, tellsAll: true });
    const facts = (s: ClientState) => info(s).open.at(-1)!.about!.facts;
    const s = add(start(), { ...ask('perm-9'), about: about(['Pushes to a remote']) } as TranscriptItem);
    expect(facts(s)).toEqual(['Pushes to a remote']);
    expect(facts(add(s, { type: 'permission_about', requestId: 'perm-9', about: about(['Pushes to origin']) }))).toEqual(['Pushes to origin']);
  });

  it('keeps a request when the user writes to the chat that waits for it', () => {
    expect(open(add(start(), { type: 'user_text', text: 'and keep it short', from: 'user' }))).toEqual(['perm-1']);
  });

  it('keeps after the end of a turn only what the engine says stays open: the requests of agents that work on', () => {
    const end: TranscriptItem = { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null, open: ['perm-2'] };
    expect(open(add(start(), ask('perm-2'), end, { type: 'user_text', text: 'go on', from: 'user' }))).toEqual(['perm-2']);
  });

  it('shows none on a chat that no longer needs permission, e.g. idle after an engine restart', () => {
    const idle = setState(start(), 'idle');
    expect(open(idle)).toEqual([]);
    expect(info(idle).doing).not.toMatch(/Needs you/);
  });

  it('shows a request again when a new turn reuses an answered id (a restarted Gemini process)', () => {
    let s = answer(start(), 'perm-1');
    s = add(s, { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null }, { type: 'user_text', text: 'go on', from: 'user' }, ask('perm-1'));
    s = setState(s, 'needs_permission');
    expect(open(s)).toEqual(['perm-1']);
  });

  it.each([
    [GIVE_WORK, 'give another chat work'],
    [GO_ON, 'go on writing to another chat'],
    [MORE_AGENTS, 'start more agents'],
  ])("keeps the app's own request %s over the turns until the engine says it is closed", (tool, wants) => {
    const pair: TranscriptItem = { type: 'permission_request', requestId: 'pair-1', tool, input: { question: 'Let X give Y work?' } };
    const openRequests = (s: ClientState, ids: string[]) => reduce(s, { type: 'chat', chat: { ...s.app!.chats.find((c) => c.id === 'c-tcode')!, openRequests: ids.map((requestId) => ({ requestId, question: 'Let X give Y work?' })) } });
    const s = add(openRequests(start(), ['pair-1']), pair, { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null }, { type: 'user_text', text: 'go on', from: 'user' });
    expect(open(s)).toEqual(['pair-1']);
    expect(info(s).doing).toBe(`Needs you: wants to ${wants}`);
    expect(open(openRequests(s, []))).toEqual([]);
  });
});

it('names a command by one name for both CLIs, and says before it that it leaves the sandbox or goes on in the background, when the app was told', () => {
  const free = { CommandLine: 'npm test', BypassSandbox: true };
  expect([wantsTo('run_command', { CommandLine: 'npm test' }), wantsTo('run_command', free), wantsTo('run_command', null)]).toEqual(['run a command', 'run a command outside the sandbox', 'run a command']);
  expect([askedTo('run_command', { CommandLine: 'npm test' }), askedTo('Bash', { command: 'npm test', dangerouslyDisableSandbox: true })]).toEqual(['Asked to run npm test', 'Asked to run outside the sandbox: npm test']);
  expect([wantsTo('Bash', { command: 'npm start', run_in_background: true }), askedTo('run_command', { ...free, IsDaemon: true })]).toEqual(['run a command in the background', 'Asked to run outside the sandbox and in the background: npm test']);
});

describe('messages that wait for the next turn', () => {
  it('show on the card of a chat that does not run; the app\'s own notes do not count', () => {
    const wait = (id: string, from: string) => (s: ClientState) =>
      reduce(s, { type: 'message', message: { id, from, to: 'c-tcode', kind: from === 'app' ? 'note' : 'tell', text: 'x', replyTo: null, status: 'queued', reason: null, at } });
    const one = wait('w1', 'user')(wait('w0', 'app')(start()));
    expect(info(setState(one, 'stopped')).doing).toMatch(/^1 message waits · Stopped/);
    expect(info(setState(wait('w2', 'user')(one), 'account_limit')).doing).toMatch(/^2 messages wait · Account limit/);
    expect(info(setState(one, 'working')).doing).not.toContain('wait');
  });
});

describe('open questions to the user', () => {
  const question = (requestId: string): TranscriptItem => ({ type: 'question', requestId, questions: [{ question: `Pick ${requestId}?`, header: '', options: [], multiSelect: false }] });
  const asks = (s: ClientState) => info(s).asks.map((q) => q.requestId);

  it('stay open across text the user writes, until the engine records their answer', () => {
    let s = setState(add(start(), question('q1'), { type: 'user_text', text: 'meanwhile', from: 'user' }), 'asked_you');
    expect(asks(s)).toEqual(['q1']);
    s = add(s, { type: 'question_answered', requestId: 'q1', text: 'meanwhile' });
    expect(asks(s)).toEqual([]);
  });
});

describe('what a working chat does', () => {
  const min = (n: number) => new Date(NOW - n * 60_000).toISOString();
  const working = (chat: Partial<Chat>, ...items: TranscriptItem[]) => {
    const s = add(setState(start(), 'working'), ...items);
    const c = { ...s.app!.chats.find((x) => x.id === 'c-tcode')!, ...chat };
    return info(reduce(s, { type: 'chat', chat: c })).doing;
  };
  const call: TranscriptItem = { type: 'tool_call', callId: 'n1', name: 'run_command', input: { CommandLine: 'node --test' }, subagentOf: null };

  it('says for how long once it passes a minute, and that a chat gives no sign', () => {
    expect(working({ step: { text: 'Running node --test', since: at } }, call)).toBe('Running node --test');
    expect(working({ step: { text: 'Running node --test', since: min(3) } }, call)).toBe('Running node --test · 3 min');
    expect(working({ step: { text: 'Running node --test test/engine/messaging.test.ts', since: min(3) } }, call)).toBe('Running node --test test/engine… · 3 min');
    expect(working({ step: { text: 'Running node --test', since: min(9) }, quietSince: min(6) }, call)).toBe('Silent for 6 min: Running node --test');
  });

  it('thinks after a tool result, and no longer uses that tool', () => {
    const done: TranscriptItem = { type: 'tool_result', callId: 'n1', ok: true, text: '' };
    expect(working({ step: { text: 'Thinking', since: at } }, call, done)).toBe('Thinking');
    // After its turn: its agents work on.
    const end: TranscriptItem = { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null };
    const after = [call, done, { type: 'assistant_text', text: 'All three run.' } as TranscriptItem, end, { ...call, callId: 'n2', subagentOf: 'a1' } as TranscriptItem];
    const agents = ['a1', 'a2', 'a3'].map((id): ChatAgent => ({ id, parentId: null, callId: id, name: id, kind: '', state: 'working', step: null, startedAt: at, endedAt: null }));
    expect(working({ agents, step: { text: '3 agents at work', since: at } }, ...after)).toBe('3 agents at work');
  });
});

it('the list of a chat\'s agents puts each under the one that started it', () => {
  const agent = (id: string, parentId: string | null): ChatAgent => ({ id, parentId, callId: id, name: id, kind: '', state: 'done', step: null, startedAt: at, endedAt: at });
  const agents = [agent('a', null), agent('b', null), agent('a1', 'a'), agent('a2', 'a1')];
  expect(agentTree(agents).map((l) => [l.agent.id, l.depth])).toEqual([['a', 0], ['a1', 1], ['a2', 2], ['b', 0]]);
});

describe('one-line previews', () => {
  const said = (text: string) => {
    const s = setState(add(start(), { type: 'assistant_text', text }), 'finished_unread');
    return info(s).doing;
  };

  it('show the first meaningful line, not the text up to the first "."', () => {
    expect(said('1. `number()` callers: three.\n2. Tests: none.')).toBe('Done: 1. number() callers: three.');
    expect(said('```python\nprint(1)\n```\nThe loop ends early.')).toBe('Done: The loop ends early.');
    expect(said('## Summary\n\n**Verdict: OK**')).toBe('Done: Summary');
  });
});

describe('what a chat already knows', () => {
  it('shows a short list as chips and keeps sentences whole', () => {
    expect(knowsParts('the parser, its tests, the CI logs')).toEqual(['the parser', 'its tests', 'the CI logs']);
    // Tester E's card: commas inside a sentence and in brackets never cut it.
    const card =
      'Master for task e2-draws-msg. Job: draw_count() says "not " with nothing after it when --draws is empty. ' +
      'Open its own coder (account Claude Personal, model haiku, effort low, coder: true) in this task.';
    expect(knowsParts(card)).toEqual([
      'Master for task e2-draws-msg.',
      'Job: draw_count() says "not " with nothing after it when --draws is empty.',
      'Open its own coder (account Claude Personal, model haiku, effort low, coder: true) in this task.',
    ]);
  });
});

describe('a chat card after a restart', () => {
  it('says a turn the quit cut off was cut off, not finished', () => {
    const cut = setState(add(start(), { type: 'note', text: 'Stopped when the app quit; your last message may not have been handled.' }), 'finished_unread');
    expect(info(cut).doing).toBe('Cut off when the app quit: your last message may not have been handled');
    // So it is when a command of the user ran in the chat, whose end is recorded after that.
    const ran = add(cut, { type: 'shell_end', id: 'sh1', exitCode: null, ended: 'The app closed', text: '' });
    expect(info(ran).doing).toBe(info(cut).doing);
    const needs = (s: ClientState) => new Model(s.app!, s.transcripts, new Set(), NOW).needsYou(s.app!.chats.find((c) => c.id === 'c-tcode')!);
    expect(needs(ran)).toBe(true);
    // And when it asked something: the engine closes that behind the note. Once he has read it, it no longer counts.
    const asked = add(cut, { type: 'permission_closed', requestId: 'perm-1' });
    expect([info(asked).doing, needs(asked), needs(setState(asked, 'idle'))]).toEqual([info(cut).doing, true, false]);
  });

  it('never says a cut call still runs once the chat is read (idle)', () => {
    const call: TranscriptItem = { type: 'tool_call', callId: 't1', name: 'Bash', input: { command: 'sleep 400' }, subagentOf: null };
    const s = add(start(), call);
    expect(info(setState(s, 'working')).doing).toBe('Running sleep 400');
    expect(info(setState(add(s, { type: 'note', text: 'The new model counts from the next message on.' }), 'working')).doing).toBe('Running sleep 400');
    const quit = add(s, { type: 'note', text: 'Stopped when the app quit; your last message may not have been handled.' });
    expect(info(setState(quit, 'idle')).doing).toBe('Cut off when the app quit: your last message may not have been handled');
    expect(info(setState(s, 'idle')).doing).toBe('Stopped');
    // The CLI gives a call it cut a result.
    const cut = add(s, { type: 'tool_result', callId: 't1', ok: false, text: 'Rejected' });
    expect(info(setState(cut, 'idle')).doing).toBe('Done');
    const note = 'You interrupted it on its screen.';
    for (const state of ['finished_unread', 'idle'] as const) expect(info(setState(add(cut, { type: 'note', text: note }), state)).doing).toBe(note);
  });
});

describe('the state a chat shows', () => {
  const coder = start().app!.chats.find((c) => c.id === 'c-tcode')!;
  const shown = (x: Partial<Chat>, seen: Partial<ReturnType<typeof start>['app'] & object> = {}) => {
    const c: Chat = { ...coder, agents: undefined, ...x };
    const app = { ...start().app!, ...seen };
    const m = new Model({ ...app, chats: app.chats.map((o) => (o.id === c.id ? c : o)) }, {}, new Set(), NOW);
    return { dot: m.dot(c), word: m.word(c), label: m.label(c), doing: m.infoOf(c).doing, needs: m.needsYou(c) };
  };
  const agent: ChatAgent = { id: 'a', parentId: null, callId: 'a', name: 'a', kind: '', state: 'working', step: null, startedAt: at, endedAt: null };

  it('is one of four groups, each with a sign and a word of its own, and names the chat it waits for', () => {
    const groups = [shown({ state: 'working' }), shown({ state: 'needs_permission' }), shown({ state: 'waiting_for_chat', waitingFor: 'c-tlead' }), shown({ state: 'idle' })];
    expect(groups.map((g) => g.word)).toEqual(['Working', 'Needs you', 'Waits', 'Done']);
    const others = [shown({ state: 'finished_unread' }), shown({ state: 'stopped' }), shown({ state: 'crashed' }), shown({ state: 'account_limit', limitResetsAt: at })];
    const all = [...groups, ...others];
    for (const k of ['dot', 'word'] as const) expect(new Set(all.map((g) => g[k])).size, k).toBe(all.length);
    expect(groups[2]!.label).toBe('Waits for Lead');
    expect(others[0]!.label).toBe('Done, not read yet');
  });

  it('is working while its agents are, though its own turn ended, and new until it had a message', () => {
    expect(shown({ state: 'finished_unread', agents: [agent] })).toMatchObject({ word: 'Working', doing: '1 agent at work' });
    expect(shown({ state: 'idle', agents: [{ ...agent, state: 'done' }] }).word).toBe('Done');
    expect(shown({ state: 'idle', lastTurnAt: null }, { messages: [] })).toMatchObject({ word: 'New', doing: 'New: no message yet' });
  });

  it('needs you at a limit only when nothing ends it: no reset time, no automatic move and no Night mode', () => {
    const limit = { state: 'account_limit' as const, limitResetsAt: null };
    const none = { limits: [], rules: [] };
    expect(shown(limit, none)).toMatchObject({ word: 'Needs you', needs: true });
    expect(shown({ ...limit, limitResetsAt: at }, none)).toMatchObject({ word: 'Limit', needs: false });
    const rule: RuleSet = { scope: { level: 'app' }, allowedAccounts: null, allowedProviders: null, defaults: { accountId: null, model: null, effort: null }, handover: { mode: 'most_weekly', accounts: ['acc-work'] }, mayPublish: null, maxChatAgeMinutes: null, text: '' };
    expect(shown(limit, { ...none, rules: [rule] }).needs).toBe(false);
    expect(shown(limit, { ...none, night: { since: at, asks: 0, let: [] } }).needs).toBe(false);
    // Automatic moves are on, but the last account to move to was taken out.
    expect(shown(limit, { ...none, rules: [{ ...rule, handover: { mode: 'most_weekly', accounts: [] } }] }).needs).toBe(true);
    // One model is full: the time of the app's next try is no reset time.
    const of = (sonnet: ModelLimit) => shown({ ...limit, limitModel: 'sonnet' }, { rules: [], limits: [{ accountId: coder.accountId, fiveHour: null, weekly: null, updatedAt: at, models: { sonnet } }] });
    const [soon, later] = [30, 90].map((min) => new Date(NOW + min * 60_000).toISOString()) as [string, string];
    expect(of({ resetsAt: null, blockedUntil: soon, blockedAt: at })).toMatchObject({ doing: 'Sonnet limit on Claude Work', needs: true });
    expect(of({ resetsAt: later, usedPct: 20, blockedUntil: soon, blockedAt: at }).needs).toBe(true); // its week ends then, not what refused the turn
    for (const known of [{ resetsAt: soon, blockedUntil: soon }, { resetsAt: later, usedPct: 100, blockedUntil: soon }]) expect(of(known)).toMatchObject({ doing: expect.stringMatching(/, resets /), needs: false });
  });
});

describe('chats that need the user', () => {
  const quitNote: TranscriptItem = { type: 'note', text: 'Stopped when the app quit; your last message may not have been handled.' };
  const quiet = (s: ClientState, quietSince: string | null) => reduce(s, { type: 'chat', chat: { ...s.app!.chats.find((c) => c.id === 'c-tcode')!, quietSince } });
  const needs = (s: ClientState, seen: readonly string[] = [], offline = false) => {
    const m = new Model(s.app!, s.transcripts, new Set(), NOW, s.answered, offline, seen);
    return m.needsYou(m.chat('c-tcode')!);
  };
  const look = (s: ClientState, at: string | null, seen: readonly string[] = []) => seenNow(seen, s.app!.chats, at);

  it('are those that said what they wait for: shown in place of a rest, and behind the work of one that works', () => {
    const need = (what: string) => ({ id: what, what, mergeOf: null, at });
    const coder = (s: ClientState) => s.app!.chats.find((c) => c.id === 'c-tcode')!;
    const with_ = (state: ChatState, ...whats: string[]) => reduce(start(), { type: 'chat', chat: { ...coder(start()), state, needs: whats.map(need) } });
    const shown = (s: ClientState) => {
      const m = new Model(s.app!, s.transcripts, new Set(), NOW, s.answered);
      return [m.needsYou(coder(s)), m.dot(coder(s)), m.label(coder(s)), m.infoOf(coder(s)).doing];
    };
    for (const rest of ['idle', 'finished_unread', 'waiting_for_chat'] as const) expect(shown(with_(rest, 'Allow the deploy'))).toEqual([true, 'waiting', 'Needs you', 'Needs you: Allow the deploy']);
    expect(shown(with_('idle', 'Sign in', 'Merge it', 'Allow the deploy'))[3]).toBe('Needs you: Allow the deploy · and 2 more');
    const [counts, dot, label, doing] = shown(with_('working', 'Allow the deploy'));
    expect([counts, dot, label]).toEqual([true, 'working', 'Working']);
    expect(doing).toMatch(/^(?!Needs you).+ · Needs you: Allow the deploy$/);
  });

  it('are found chats that ask something where they are open, and the panel says where to answer', () => {
    const s = start();
    const chat = { ...s.app!.chats.find((c) => c.id === 'c-tcode')!, state: 'working' as const, found: 'claude_app' as const, step: { text: WAITS_FOR_USER, since: at } };
    const waits = reduce(s, { type: 'chat', chat });
    expect(needs(waits)).toBe(true);
    const m = new Model(waits.app!, waits.transcripts, new Set(), NOW, waits.answered);
    expect([m.dot(chat), m.word(chat), m.does(chat), m.longStep(chat), isWorking(chat)]).toEqual(['waiting', 'Needs you', 'answer it in the Claude app', 'Waiting for your answer in the Claude app', false]);
    expect(needsDetail(m, chat).body).toBe('Answer it in the Claude app.');
    expect(needs(reduce(s, { type: 'chat', chat: { ...chat, step: { text: 'Thinking', since: at } } }))).toBe(false);
  });

  it('are those that crashed, were cut off by a quit or give no sign, not only those that ask', () => {
    expect(needs(setState(start(), 'needs_permission'))).toBe(true);
    const idle = setState(start(), 'idle');
    const waits = reduce(idle, { type: 'chat', chat: { ...idle.app!.chats.find((c) => c.id === 'c-tcode')!, screenWaits: 'A menu is open on its screen.' } });
    expect([needs(idle), needs(waits), info(waits).doing]).toEqual([false, true, 'Needs you: A menu is open on its screen.']);
    const coder = (s: ClientState) => s.app!.chats.find((c) => c.id === 'c-tcode')!;
    expect([isWorking(coder(setState(idle, 'working'))), isWorking(coder(setState(waits, 'working')))]).toEqual([true, false]);
    // One in its turn that waits at its CLI's start question shows that, not the step it had before.
    const asks = setState(reduce(waits, { type: 'chat', chat: { ...coder(waits), step: { text: 'Thinking', since: at } } }), 'working');
    const m = new Model(asks.app!, asks.transcripts, new Set(), NOW, asks.answered);
    expect([m.dot(coder(asks)), m.label(coder(asks)), m.longStep(coder(asks)), m.infoOf(coder(asks)).doing]).toEqual(['waiting', 'Needs you', null, 'Needs you: A menu is open on its screen.']);
    expect(needs(setState(start(), 'asked_you'))).toBe(true);
    expect(needs(setState(start(), 'crashed'))).toBe(true);
    expect(needs(setState(add(start(), quitNote), 'finished_unread'))).toBe(true);
    expect(needs(quiet(setState(start(), 'working'), at))).toBe(true);

    expect(needs(setState(start(), 'working'))).toBe(false);
    expect(needs(setState(add(start(), { type: 'assistant_text', text: 'Done.' }), 'finished_unread'))).toBe(false);
    expect(needs(setState(add(start(), quitNote), 'idle'))).toBe(false); // opened: the engine marked it read
    expect(needs(quiet(setState(start(), 'crashed'), at), [], true)).toBe(false); // not connected: not known
  });

  it('one that failed counts until the user presses Seen, also after they looked at it, and again when it fails again', () => {
    const crashed = setState(start(), 'crashed');
    expect(needs(crashed, look(crashed, 'c-tcode'))).toBe(true);
    const seen = [troubleOf(crashed.app!.chats.find((c) => c.id === 'c-tcode')!)!]; // what the press keeps
    for (const at of [null, 'c-tcode']) expect(needs(crashed, look(crashed, at, seen))).toBe(false);
    expect(needs(crashed, look(setState(crashed, 'working'), null, seen))).toBe(true); // it ran, and crashed again
    // It ran while the window was shut: the time of the failure tells it from the one that he saw.
    const failed = (at: string) => ({ ...crashed, app: { ...crashed.app!, chats: crashed.app!.chats.map((c) => (c.id === 'c-tcode' ? { ...c, words: { seq: 1, ...c.words, failed: { text: 'It broke.', at } } } : c)) } });
    const [first, second] = ['2026-12-22T10:00:00Z', '2026-12-22T11:00:00Z'].map(failed);
    const saw = [troubleOf(first!.app!.chats.find((c) => c.id === 'c-tcode')!)!];
    expect([needs(first!, look(first!, null, saw)), needs(second!, look(second!, null, saw))]).toEqual([false, true]);
    // An older version kept no time: that counts for the one that is there, once.
    const kept = look(first!, null, ['c-tcode crashed']);
    expect([needs(first!, kept), needs(second!, look(second!, null, kept))]).toEqual([false, true]);
  });

  it('one that is silent stops counting once the user has looked, until it happens again', () => {
    const silent = quiet(setState(start(), 'working'), at);
    const seenSilent = look(silent, 'c-tcode');
    expect(needs(silent, seenSilent)).toBe(false);
    expect(needs(quiet(silent, new Date(NOW + 600_000).toISOString()), seenSilent)).toBe(true); // a new silence
  });
});

describe('rules for a new chat', () => {
  const app = start().app!;
  const set = (scope: RuleSet['scope'], x: Partial<RuleSet>): RuleSet => ({
    scope, allowedAccounts: null, allowedProviders: null, defaults: { accountId: null, model: null, effort: null }, mayPublish: null, maxChatAgeMinutes: null, text: '', ...x,
  });
  const gemini = app.accounts.find((a) => a.provider === 'gemini')!;

  it('merge as the engine does: the lower level wins, and the dialog says why an account is left out', () => {
    const rules = [set({ level: 'app' }, { allowedProviders: ['claude'] }), set({ level: 'project', projectId: 'p-web' }, { allowedProviders: ['claude', 'gemini'] })];
    expect(accountBlocked(effectiveRules(rules, 'p-web', null), gemini)).toBeNull();
    expect(accountBlocked(effectiveRules(rules, 'p-docs', null), gemini)).toBe('Gemini is not allowed by your settings');
    const project = [set({ level: 'project', projectId: 'p-web' }, { allowedProviders: ['claude'] })];
    expect(accountBlocked(effectiveRules(project, 'p-web', null), gemini)).toBe('Gemini is not allowed in this project');
  });
});

describe('the window', () => {
  const s = start();
  const chats = s.app!.chats;

  it('says Done on an open task whose chats only finished, Stopped when the user stopped them all', () => {
    const idle = chats.filter((c) => c.taskId === 't-dark').map((c) => ({ ...c, state: 'finished_unread' as const }));
    expect(taskRun(idle)).toBe('Done');
    expect(taskRun(idle.map((c) => ({ ...c, state: 'stopped' as const })))).toBe('Stopped');
    expect(taskRun([{ ...idle[0]!, state: 'working' }])).toBe('Stop');
    expect(taskRun([{ ...idle[0]!, state: 'asked_you' }])).toBe('Stop'); // it asks in its turn, which a quit would cut
    const outsideWorking = { ...idle[0]!, openElsewhere: true, state: 'working' as const, step: { text: 'Running vitest', since: at } };
    expect([isWorking(outsideWorking), isRunning(outsideWorking), taskRun([outsideWorking])]).toEqual([true, false, 'Done']);
    expect(new Model({ ...s.app!, chats: [outsideWorking] }, {}, new Set(), NOW).infoOf(outsideWorking).doing).toBe('Running vitest');
  });

  it('draws again only the cards that an event is about', () => {
    const news = (after: ClientState) => {
      const [was, now] = [s, after].map((x) => new Model(x.app!, x.transcripts, new Set(), NOW, x.answered)) as [Model, Model];
      return now.chats.filter((c) => c !== was.chat(c.id) || !now.showsSame(was, c)).map((c) => c.id);
    };
    const message: Message = { id: 'new', from: 'c-tlead', to: 'c-tcode', kind: 'ask', text: 'x', replyTo: null, status: 'queued', reason: null, at };
    expect(news(reduce(s, { type: 'message', message }))).toEqual(['c-tcode']);
    expect(news(add(s, { type: 'assistant_text', text: 'x' }))).toEqual(['c-tcode']);
    expect(news(setState(s, 'idle'))).toEqual(['c-tcode']);
    expect(news({ ...s, app: { ...s.app! } })).toEqual([]);
  });

  it('marks read a chat that finishes while its panel is open, and only while the window shows', () => {
    const done = chats.map((c) => (c.id === 'c-cli' ? { ...c, state: 'finished_unread' as const, unread: true } : c));
    expect(readNow(done, 'c-cli', true)).toEqual(['c-cli']);
    expect(readNow(done, 'c-cli', false)).toEqual([]);
    expect(readNow(done, 'c-tlead', true)).toEqual([]);
  });

  it('without a project nothing of it is left but names, and a chat one of its chats managed elsewhere moves up', () => {
    const coder = chats.find((c) => c.id === 'c-tcode')!;
    const elsewhere = chats.find((c) => c.projectId !== coder.projectId && !c.parentId)!;
    const under = reduce(s, { type: 'chat', chat: { ...elsewhere, parentId: 'c-tcode' } });
    const m = new Model(withoutProject(under.app!, coder.projectId), {});
    expect([...m.projects.map((p) => p.id), ...m.tasks.map((t) => t.projectId), ...m.chats.map((c) => c.projectId)]).not.toContain(coder.projectId);
    expect(m.chat(elsewhere.id)!.parentId).toBeNull();
    expect(m.named('c-tcode')?.name).toBe('Implementer');
  });

  it('the history lists the closed found chats by project, the one shown on top, and none the user removed or is removing', () => {
    const [p, q] = s.app!.projects as [Project, Project];
    const closed = (id: string, hour: number, x: Partial<Chat>) => ({ type: 'chat' as const, chat: { ...chats[0]!, id, name: id, parentId: null, taskId: null, found: 'terminal' as const, closedAt: `2026-12-17T0${hour}:00:00Z`, ...x } });
    const left = { leftAt: at, projectId: 'found-gone' };
    const after = [
      closed('old', 1, { projectId: p.id }),
      closed('new', 3, { projectId: p.id }),
      closed('still open', 3, { projectId: p.id, closedAt: null }),
      closed('off the map', 2, { ...left, projectId: p.id }),
      closed('in a repository below', 0, { ...left, projectId: 'found-lib', cwd: `${p.repoPath}/vendor/lib` }),
      closed('elsewhere', 4, { ...left, cwd: '/Users/demo/notes' }),
      closed('removed', 4, { ...left, removedAt: at }),
      closed('on its way out', 4, { projectId: p.id }),
      closed('of the other', 5, { projectId: q.id }),
      closed('a run', 1, { projectId: p.id, found: 'command', parentId: 'still open' }),
      closed('a later run', 2, { ...left, projectId: p.id, found: 'command', parentId: 'still open' }),
    ].reduce(reduce, s).app!;
    const shown = (app: AppState) => new Model(app, {}, new Set(['on its way out']), NOW).history(p.id).map((g) => [g.name, ...g.chats.map((c) => c.name), ...g.started.map((x) => [x.by, ...x.chats.map((c) => c.name)])]);
    expect(shown(after)).toEqual([[p.name, 'new', 'off the map', 'old', ['still open', 'a later run', 'a run']], [q.name, 'of the other'], ['notes', 'elsewhere'], ['lib', 'in a repository below']]);
    expect(shown(withoutProject(after, q.id)).flat()).not.toContain('of the other');
  });

  it('a chat that a command runs names the chat it runs for, and no chat manages or is managed that the app only shows', () => {
    const [caller, second, run] = ['caller', 'second', 'run'].map((id) => ({ ...chats[0]!, id, name: id, parentId: null as string | null, taskId: null, found: 'terminal' as Chat['found'], closedAt: null as string | null })) as [Chat, Chat, Chat];
    Object.assign(run, { found: 'command', parentId: 'caller' });
    const ask = { id: 'run-1', from: 'second', to: 'run', kind: 'ask' as const, text: 'x', replyTo: null, reason: null, status: 'delivered' as const, at };
    const model = (more: Partial<Chat>, messages = [ask]) => new Model({ ...s.app!, chats: [caller, second, { ...run, ...more }], messages }, {}, new Set(), NOW);
    expect(model({}).whereFound(run)).toBe('It runs now for second');
    expect(model({}, []).whereFound({ ...run, closedAt: at })).toMatch(/^Its run for caller ended at /);
    expect([model({}).managed('caller'), model({ found: null }).managed('caller')]).toEqual([[], []]);
  });

  it('a found chat gets no screen of its own, waits for its end there, and any other chat without one says why', () => {
    const c: Chat = { ...chats.find((x) => x.accountId === 'acc-work')!, openElsewhere: false, runs: null };
    const on = { ...s.app!, ownScreen: { claude: true, gemini: true, local: false, grok: false, codex: false } };
    const m = new Model(on, {}, new Set(), NOW);
    const found: Chat = { ...c, found: 'terminal', closedAt: at };
    expect([hasScreen(m, found), hasScreen(m, c), whyNoScreen(m, c)]).toEqual([false, true, null]); // opening one starts no CLI
    expect([{ ...found, closedAt: null, terminal: 'live' as const }, { ...found, terminal: 'live' as const }].map((x) => hasScreen(m, x))).toEqual([true, false]);
    expect([goesOnNow({ ...found, closedAt: null }), goesOnNow(found), goesOnNow(c), goesOnNow(undefined)]).toEqual([false, true, null, null]);
    const gemini: Chat = { ...c, accountId: 'acc-gemini', cwd: '/Users/demo/.orchestrator/worktrees/x' };
    expect(whyNoScreen(m, gemini)).toContain('trust');
    expect(whyNoScreen(m, { ...c, runs: 'plain' })).toContain('started without a screen');
    expect(whyNoScreen(new Model({ ...on, ownScreen: { ...on.ownScreen, claude: false } }, {}, new Set(), NOW), c)).toContain('Settings > Chats > Claude chats');
  });

  it('a removed or hidden chat is in no list, its chats sit under its master, and old messages still name it', () => {
    const under = reduce(s, { type: 'chat', chat: { ...chats.find((c) => c.id === 'c-traces')!, parentId: 'c-tcode' } });
    const removed = reduce(under, { type: 'chat', chat: { ...chats.find((c) => c.id === 'c-tcode')!, removedAt: at } });
    for (const m of [new Model(under.app!, {}, new Set(['c-tcode']), NOW), new Model(removed.app!, {}, new Set(), NOW)]) {
      expect(m.chats.map((c) => c.id)).not.toContain('c-tcode');
      expect(m.chat('c-tcode')).toBeUndefined();
      expect(m.named('c-tcode')?.name).toBe('Implementer');
    }
    expect(new Model(under.app!, {}, new Set(['c-tcode']), NOW).kids('c-tlead').map((c) => c.id)).toContain('c-traces');
    // Brought back, it is an ordinary chat again.
    const back = reduce(removed, { type: 'chat', chat: { ...chats.find((c) => c.id === 'c-tcode')!, removedAt: null } });
    expect(back.app!.removedChats).toEqual([]);
    expect(new Model(back.app!, {}, new Set(), NOW).chat('c-tcode')).toBeDefined();
  });

  it('counts the jobs masters hand out, not every ask between chats', () => {
    let n = 0;
    const msg = (from: string, to: string, kind: Message['kind']): Message => ({ id: `m${++n}`, from, to, kind, text: 'x', replyTo: null, status: 'answered', reason: null, at });
    const app = {
      ...s.app!,
      messages: [
        // A1: a master opens two chats, gives each its first job, then a follow-up each.
        msg('c-tlead', 'c-tcode', 'open_chat'),
        msg('c-tlead', 'c-traces', 'open_chat'),
        msg('c-tlead', 'c-tcode', 'ask'), // the new chat's first job: counted as a new chat already
        msg('c-tlead', 'c-traces', 'tell'),
        msg('c-tlead', 'c-tcode', 'ask'), // a follow-up to a chat that knows the work
        msg('c-tlead', 'c-traces', 'ask'),
        msg('c-tcode', 'c-tlead', 'ask'), // a helper asking its master: no job handed out
        msg('c-traces', 'c-style', 'ask'), // two chats that manage none: peers
        msg('user', 'c-tlead', 'user'),
      ],
    };
    expect(new Model(app, {}, new Set(), NOW).handedOut()).toEqual({ same: 2, fresh: 2 });
  });

  it('shows how old a limit reading is, and "not known yet" until an account reports one or says it cannot', () => {
    const work = s.app!.accounts.find((a) => a.id === 'acc-work')!;
    const gemini = s.app!.accounts.find((a) => a.provider === 'gemini')!;
    const l = { accountId: work.id, fiveHour: null, weekly: { usedPct: 30, resetsAt: null }, updatedAt: new Date(NOW - 3 * 3_600_000).toISOString() };
    expect(limitsText(work, l, NOW)).toMatchObject({ parts: [{ label: 'week', left: 70 }], asOf: l.updatedAt, none: null });
    expect(limitsText(work, { ...l, updatedAt: at }, NOW).asOf).toBeNull();
    expect(limitsText(gemini, { accountId: gemini.id, fiveHour: { usedPct: 0, resetsAt: null }, weekly: { usedPct: 27, resetsAt: null }, updatedAt: l.updatedAt }, NOW)).toMatchObject({
      parts: [
        { label: '5h', left: 100 },
        { label: 'week', left: 73 },
      ],
      asOf: l.updatedAt,
      none: null,
    });
    expect(limitsText(gemini, { ...l, accountId: gemini.id, weekly: null, reported: false }, NOW)).toMatchObject({ parts: [], none: 'limits not reported' });
    // Before the first reading, both Claude and Gemini say "not known yet"; a reading without windows says "not reported".
    expect(limitsText(gemini, undefined, NOW).none).toBe('limit not known yet');
    expect(limitsText(work, undefined, NOW).none).toBe('limit not known yet');
    expect(limitsText(work, { ...l, weekly: null, updatedAt: at }, NOW).none).toBe('limits not reported');
  });

  it('names a model read from disk by its label and finds its efforts, not the raw id', () => {
    const models = s.app!.accounts.find((a) => a.id === 'acc-work')!.models;
    expect(modelLabelOf('claude-opus-5-5', models)).toBe('Opus 5.5');
    expect(matchModel('claude-haiku-5-5-20261001', models)?.efforts).toEqual(['low', 'medium', 'high']);
    expect(modelLabelOf('claude-fable-6', [])).toBe('Fable 6');
    expect(modelLabelOf('gemini-4-neon', [])).toBe('gemini-4-neon');
  });

  it('shows the first lines of what an ask-first Write would write', () => {
    const p = writePreview('Write', { file_path: 'notes/one.txt', content: Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n') }, 3);
    expect(p).toMatchObject({ path: 'notes/one.txt', edit: false, total: 12 });
    expect(p!.head.map((r) => r.t)).toEqual(['line 1', 'line 2', 'line 3']);
    expect(p!.rest.at(-1)).toEqual({ k: ' ', t: 'line 12' });
    expect(writePreview('Bash', { command: 'ls' })).toBeNull();
    // What a tool of another server does with such words, nobody here knows: all that it gets is shown.
    const input = { host: 'prod', command: 'ls', file_path: '/etc/hosts', content: 'a' };
    for (const tool of ['mcp__ssh__edit_remote', 'mcp__db__write_query', 'WebFetch']) expect([writePreview(tool, input), inputText(tool, input)]).toEqual([null, JSON.stringify(input)]);
  });

  it('shows an ask-first Edit as what it takes out and what it puts in', () => {
    const p = writePreview('Edit', { file_path: 'a.ts', old_string: 'const a = 1;\nconst b = 2;\nconst c = 3;', new_string: 'const a = 1;\nconst b = 20;\nconst c = 3;' });
    expect(p).toMatchObject({ path: 'a.ts', edit: true, total: 4, rest: [] });
    expect(p!.head).toEqual([
      { k: ' ', t: 'const a = 1;' },
      { k: '-', t: 'const b = 2;' },
      { k: '+', t: 'const b = 20;' },
      { k: ' ', t: 'const c = 3;' },
    ]);
    const multi = writePreview('MultiEdit', { file_path: 'a.ts', edits: [{ old_string: 'x', new_string: 'y' }, { old_string: 'p', new_string: '' }] });
    expect(multi!.head).toEqual([{ k: '-', t: 'x' }, { k: '+', t: 'y' }, { k: '-', t: 'p' }, { k: '+', t: '' }]);
    // Gemini's (agy) edit_file asks with Path, Target and Replacement.
    const agy = writePreview('edit_file', { Path: '/w/timer.py', Target: '"In seconds."', Replacement: '"In seconds, rounded to ms."' });
    expect(agy).toMatchObject({ path: '/w/timer.py', edit: true });
    expect(agy!.head).toEqual([{ k: '-', t: '"In seconds."' }, { k: '+', t: '"In seconds, rounded to ms."' }]);
  });

  it('ticks every allowed account when switching handover on, and keeps ticks between the two modes', () => {
    const allowed = ['acc-work', 'acc-personal'];
    // Turning on from "Not set here" or "Stop" ticks every allowed account in list order.
    expect(handoverForMode(null, 'most_weekly', allowed)).toEqual({ mode: 'most_weekly', accounts: ['acc-work', 'acc-personal'] });
    expect(handoverForMode({ mode: 'off', accounts: [] }, 'order', allowed)).toEqual({ mode: 'order', accounts: ['acc-work', 'acc-personal'] });
    // Switching between the two active modes keeps the user's ticks and drops accounts no longer allowed.
    expect(handoverForMode({ mode: 'most_weekly', accounts: ['acc-personal', 'acc-blocked'] }, 'order', allowed)).toEqual({
      mode: 'order',
      accounts: ['acc-personal'],
    });
    expect(handoverForMode({ mode: 'order', accounts: ['acc-personal'] }, 'most_weekly', allowed)).toEqual({
      mode: 'most_weekly',
      accounts: ['acc-personal'],
    });
    // Switching to Stop or Not set here clears the list or rule.
    expect(handoverForMode({ mode: 'most_weekly', accounts: ['acc-work'] }, 'off', allowed)).toEqual({ mode: 'off', accounts: [] });
    expect(handoverForMode({ mode: 'most_weekly', accounts: ['acc-work'] }, '', allowed)).toBeNull();
    // A project or a task that sets nothing, or Stop, starts from the accounts that take over above it, not from all.
    const app = { mode: 'most_weekly', accounts: ['acc-personal', 'acc-blocked'] } as const;
    expect(handoverForMode(null, 'order', allowed, { ...app, accounts: [...app.accounts] })).toEqual({ mode: 'order', accounts: ['acc-personal'] });
    expect(handoverForMode({ mode: 'off', accounts: [] }, 'order', allowed, { ...app, accounts: [...app.accounts] })).toEqual({ mode: 'order', accounts: ['acc-personal'] });
  });

  it('handles per-model limits in the window without marking the account full, naming the model and offering another model on the same account', () => {
    const s = start();
    const app = s.app!;
    const future = new Date(NOW + 4 * 3600_000).toISOString();
    const claudeModels = [
      { id: 'default', label: 'Default (Opus 5.5)', efforts: ['low', 'medium', 'high'] as const, contextWindow: 1_000_000 },
      { id: 'opus', label: 'Opus 5.5', efforts: ['low', 'medium', 'high'] as const, contextWindow: 1_000_000 },
      { id: 'fable', label: 'Fable', efforts: ['low', 'medium', 'high'] as const, contextWindow: 200_000 },
      { id: 'sonnet', label: 'Sonnet 5.5', efforts: ['low', 'medium', 'high'] as const, contextWindow: 200_000 },
    ].map((m) => ({ ...m, efforts: [...m.efforts] }));
    const accounts = app.accounts.map((a) => (a.provider === 'claude' ? { ...a, models: claudeModels } : a));
    const workId = accounts.find((a) => a.provider === 'claude')!.id;
    const personalId = accounts.find((a) => a.provider === 'claude' && a.id !== workId)!.id;
    const workLimits = {
      accountId: workId,
      fiveHour: { usedPct: 31, resetsAt: future },
      weekly: { usedPct: 42, resetsAt: future },
      updatedAt: at,
      reported: true,
      models: { fable: { usedPct: 100, resetsAt: future, blockedUntil: future } },
    };
    // Account itself is NOT full when only Fable is full.
    expect(accountIsFull(workLimits, NOW)).toBe(false);

    const chat: Chat = {
      ...app.chats[0]!,
      accountId: workId,
      model: 'fable',
      state: 'account_limit',
      limitResetsAt: future,
      limitModel: 'fable',
    };
    const m = new Model({ ...app, accounts, limits: [workLimits], chats: [chat] }, {}, new Set(), NOW);
    // Card status names Fable and the account.
    expect(m.infoOf(chat).doing).toMatch(/Fable limit on Claude Work, resets at /);
    // Alternate model on the same account skips Fable and picks Opus 5.5.
    expect(alternateModel(m, chat)?.id).toBe('opus');
    // freeMoveAccount picks Claude Personal (has Fable), skipping Gemini; if Personal also has Fable full, returns null (never moves to Gemini).
    expect(freeMoveAccount(m, chat)?.id).toBe(personalId);
    const bothFull = new Model(
      {
        ...app,
        accounts,
        limits: [
          workLimits,
          { accountId: personalId, fiveHour: null, weekly: { usedPct: 10, resetsAt: future }, updatedAt: at, reported: true, models: { fable: { resetsAt: future, blockedUntil: future } } },
        ],
        chats: [chat],
      },
      {},
      new Set(),
      NOW,
    );
    expect(freeMoveAccount(bothFull, chat)).toBeNull();
  });

  it('says a long time in days', () => {
    expect([14 * 60_000, 40 * 3_600_000, 87 * 3_600_000].map(span)).toEqual(['14 min', '40 h', '3 days']);
  });

  it('formats resetTime with time only today, weekday within 6 days, and date beyond 6 days', () => {
    // Sunday Dec 20, 2026 12:00 Brussels (UTC+1 -> 11:00Z).
    const base = Date.parse('2026-12-20T11:00:00Z');
    const tz = 'Europe/Brussels';
    // Same day (16:00 Brussels = 15:00Z): time only with "at", no weekday or date.
    const today = resetTime('2026-12-20T15:00:00Z', base, tz);
    expect(today).toMatch(/^at /);
    expect(today).not.toMatch(/Sun|Dec/);
    // In three days (Wed Dec 23, 16:00 Brussels = 15:00Z): includes weekday, no month/day.
    const in3 = resetTime('2026-12-23T15:00:00Z', base, tz);
    expect(in3).toContain('Wed');
    expect(in3).not.toContain('Dec');
    // In eight days (Mon Dec 28, 16:00 Brussels = 15:00Z): includes month and day.
    const in8 = resetTime('2026-12-28T15:00:00Z', base, tz);
    expect(in8).toMatch(/Dec.*28|28.*Dec/);
    // As the Mac writes times: 24 hours, or 12 without a zero before them.
    const early = '2026-12-20T00:04:00Z';
    tellTimesAs('en-BE-u-hc-h23');
    expect([resetTime(early, base, tz), resetTime('2026-12-23T00:04:00Z', base, tz)]).toEqual(['at 01:04', 'Wed 01:04']);
    tellTimesAs('en-US-u-hc-h12');
    expect(resetTime(early, base, tz)).toMatch(/^at 1:04\sAM$/);
    tellTimesAs();
  });

  it('shortens account names unambiguously and skips duplicate-email Gemini siblings in freeMoveAccount', () => {
    const s = start();
    const app = s.app!;
    const gemBase = app.accounts.find((a) => a.provider === 'gemini')!;
    const claudeWork = { ...app.accounts.find((a) => a.provider === 'claude')!, name: 'Claude Work', email: 'work@example.com' };
    const gemWork = { ...gemBase, id: 'acc-gem-1', name: 'Gemini Work', configDir: null, email: 'same@example.com' };
    const gemDup = { ...gemBase, id: 'acc-gem-dup', name: 'Gemini 2', configDir: '/Users/demo/.gemini-2', email: 'SAME@example.com' };
    const gemPersonal = { ...gemBase, id: 'acc-gem-3', name: 'Gemini Personal', configDir: '/Users/demo/.gemini-personal', email: 'other@example.com' };
    const all = [claudeWork, gemWork, gemDup, gemPersonal];

    // Colliding suffix ("Work") keeps the provider prefix ("Gem Work" / "Claude Work"); unique letter suffix ("Personal") drops it; numeric ("Gemini 2") shortens to "Gem 2".
    expect(shortName(claudeWork, all)).toBe('Claude Work');
    expect(shortName(gemWork, all)).toBe('Gem Work');
    expect(shortName(gemDup, all)).toBe('Gem 2');
    expect(shortName(gemPersonal, all)).toBe('Personal');

    // freeMoveAccount skips gemDup (same Google email) and picks gemPersonal.
    const gemChat: Chat = { ...app.chats[0]!, accountId: gemWork.id, model: gemWork.models[0]!.id, state: 'account_limit' };
    const m = new Model({ ...app, accounts: all, limits: [], chats: [gemChat] }, {}, new Set(), NOW);
    expect(freeMoveAccount(m, gemChat)?.id).toBe(gemPersonal.id);
  });
});

it('a chat in the Claude app counts for no account, unless its session file says which one', () => {
  const data = withSwarm(makeDemo(NOW), NOW);
  const { app } = data.events.reduce(reduce, initialState);
  const chat = app!.chats.find((c) => c.found === 'claude_app')!;
  const seen = (runsOn?: string | null) => {
    const model = new Model({ ...app!, chats: [{ ...chat, runsOn }] }, {}, new Set(), NOW, {});
    const [c] = model.chats;
    const project = model.project(chat.projectId)!;
    return [accountText(model, c!), needCards(model)[0]!.where, sightOf(model, areasOf(model, project)[0]!, undefined).accounts.map((a) => a.text), boxOf(model, project, new Map()).cards[0]!.who.map((w) => w.account.name)];
  };
  const project = app!.projects.find((p) => p.id === chat.projectId)!.name;
  const unknown = ['In the Claude app, may run on another account', `${project}, in the Claude app`, ['In the Claude app 1'], ['In the Claude app']];
  expect(seen()).toEqual(unknown);
  expect(seen(null)).toEqual(unknown);
  const work = app!.accounts.find((a) => a.id === 'acc-work')!;
  expect(seen(work.id)).toEqual([work.name, `${project}, ${work.name}, in the Claude app`, [`${shortName(work, app!.accounts)} 1`], [work.name]]);
});

it('two chats at the same work: each side reads what the other one did', () => {
  const app = start().app!;
  const [a, b] = app.tasks.filter((t) => t.status === 'open') as [AppState['tasks'][number], AppState['tasks'][number]];
  const lone = app.chats.find((c) => !c.taskId)!;
  const coder = app.chats.find((c) => c.taskId === b.id)!;
  const x = { fileCount: 4, files: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'], since: at };
  const s = reduce(start(), {
    type: 'same_work',
    list: [
      { ...x, id: '1', kind: 'tasks', sides: [{ chatId: null, taskId: a.id }, { chatId: coder.id, taskId: b.id }] },
      { ...x, id: '2', kind: 'main', files: ['src/a.ts'], fileCount: 1, since: '2026-12-15T12:00:00Z', sides: [{ chatId: lone.id, taskId: null }, { chatId: null, taskId: a.id }] },
    ],
  });
  const model = new Model(s.app!, s.transcripts, new Set(), NOW);
  const says = (of: Parameters<typeof sameWorkOf>[1]) => sameWorkOf(model, of).map((l) => l.text.replace(/, since .*/, ''));
  expect(says(a)).toEqual([`Branch ${b.name} (“${coder.name}”) changed the same 4 files and is not merged yet: a.ts, b.ts, c.ts and 1 more`, `“${lone.name}” changed the same file in the project's main folder: a.ts`]);
  expect(says(b)).toEqual([`Branch ${a.name} changed the same 4 files and is not merged yet: a.ts, b.ts, c.ts and 1 more`]);
  expect(says(lone)).toEqual([`Branch ${a.name} changed the same file and is not merged yet: a.ts`]);
  // With the day, when that is not today.
  expect(sameWorkOf(model, a).map((l) => /since (.*?)\d+:/.exec(l.text)?.[1])).toEqual(['', 'Tue ']);
});

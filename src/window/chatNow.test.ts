import { describe, expect, it } from 'vitest';
import type { AppState, Chat } from '../shared/protocol';
import { alertsOf, doingNow, nowOf, stopOf } from './chatNow';
import { keptLines, memoryOf, settingsOf } from './chatSettings';
import { makeDemo } from './demo/data';
import { Model, clock } from './model';
import { initialState, reduce } from './state/reducer';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
const demo = makeDemo(NOW).events.reduce(reduce, initialState);
const chat = (id: string, x: Partial<Chat>, app: Partial<AppState> = {}): [Model, Chat] => {
  const c = { ...demo.app!.chats.find((y) => y.id === id)!, step: null, quietSince: null, needs: undefined, agents: undefined, ...x };
  return [new Model({ ...demo.app!, ...app, chats: demo.app!.chats.map((y) => (y.id === id ? c : y)) }, demo.transcripts, new Set(), NOW), c];
};
const now = (...a: Parameters<typeof chat>) => {
  const n = nowOf(...chat(...a));
  return n && [n.do, ...('to' in n ? ['name' in n.to ? n.to.name : n.to.label] : [])].join(' ');
};
const alerts = (...a: Parameters<typeof chat>) => alertsOf(...chat(...a)).map((x) => `${x.key}: ${x.text}`);

describe('the one thing to do now with a chat', () => {
  it.each<[string, Partial<Chat>, string | null, 'on' | 'urgent' | 'none']>([
    ['at work', { state: 'working' }, null, 'on'],
    ['at rest', { state: 'idle' }, null, 'none'],
    ['asks you', { state: 'needs_permission' }, null, 'on'],
    ['no sign', { state: 'working', quietSince: at(-14) }, null, 'urgent'],
    ['crashed', { state: 'crashed' }, 'restart', 'none'],
    ['stopped', { state: 'stopped' }, null, 'none'],
    ['open in a terminal', { state: 'working', openElsewhere: true, found: 'terminal' }, 'go_on', 'none'],
    ['imported, open elsewhere', { state: 'working', openElsewhere: true }, null, 'none'],
  ])('%s', (_, x, wanted, stop) => {
    const s = stopOf(chat('c-guide', x)[1]);
    expect([now('c-guide', x), !s ? 'none' : s.urgent ? 'urgent' : 'on']).toEqual([wanted, stop]);
  });

  it('at a limit moves to an account with room, else goes on with a model that has some', () => {
    const limit = { state: 'account_limit' as const, limitModel: 'opus', limitResetsAt: at(60) };
    expect(now('c-guide', limit)).toBe('move Claude Personal');
    const one = { accounts: demo.app!.accounts.filter((a) => a.id === 'acc-work') };
    expect(now('c-guide', limit, one)).toMatch(/^model /);
  });
});

describe('what the user must know stands under the head of every view', () => {
  it('says what is wrong, since when, and until when', () => {
    expect(alerts('c-guide', { state: 'working', quietSince: at(-14), step: { text: 'Running npm test', since: at(-20) } })).toEqual(['quiet: Silent for 14 minutes. Last step: Running npm test']);
    expect(alerts('c-guide', { state: 'account_limit', limitResetsAt: at(60) })[0]).toMatch(/^limit: Claude Work is used up until .+ by itself/);
    expect(alerts('c-dedit', {})[0]).toMatch(/^crashed: Failed: .+\. After a restart/);
    // Red is only for who failed.
    const tones = (x: Partial<Chat>) => alertsOf(...chat('c-guide', x)).map((a) => a.tone);
    expect([{ state: 'working', quietSince: at(-14) }, { state: 'account_limit' }, { state: 'crashed' }].map((x) => tones(x as Partial<Chat>))).toEqual([[undefined], [undefined], ['stuck']]);
    expect(alerts('c-guide', { state: 'idle', screenWaits: 'Do you trust this folder?' })).toEqual(['screen: Do you trust this folder?']);
    // The engine still says Setup; the page is called Settings.
    expect(alerts('c-guide', { state: 'idle', screenWaits: 'Choose "No screen" for Gemini chats in Setup.' })).toEqual(['screen: Choose "No screen" for Gemini chats in Settings.']);
    // Whether its project is trusted stands above its screen, with the button.
    const trust = { state: 'working' as const, screenWaits: 'Trust the project Shop?', asksTrust: { since: at(-1), first: true } };
    expect([alerts('c-guide', trust), doingNow(...chat('c-guide', trust)).text]).toEqual([[], 'Starts once you trust the project']);
    expect(alerts('c-guide', { state: 'idle' })).toEqual([]);
  });

  it('says beside Stop what it does or how it rests, and that messages wait', () => {
    expect(doingNow(...chat('c-guide', { state: 'idle', lastTurnAt: at(-3) }))).toEqual({ text: 'Finished 3 min ago', since: null });
    expect(doingNow(...chat('c-guide', { state: 'finished_unread', lastTurnAt: at(-3) })).text).toBe('Finished 3 min ago, not read yet');
    // He has opened it, and it got no order since: it did not finish, and nothing waits for him.
    const cut = chat('c-guide', { state: 'idle', lastTurnAt: at(-10), words: { seq: 1, cutAt: at(-3) } });
    expect([doingNow(...cut).text, alertsOf(...cut), cut[0].needsYou(cut[1])]).toEqual(['Cut off', [{ key: 'cut', text: 'Cut off when the app quit: your last message may not have been handled.' }], false]);
    expect(doingNow(...chat('c-guide', { state: 'idle', lastTurnAt: at(-10), words: { seq: 1, orderAt: at(-9), canceledAt: at(-3) } })).text).toBe('Stopped 3 min ago');
    const usedUp = (x: Partial<Chat>) => doingNow(...chat('c-guide', { state: 'account_limit', ...x })).text;
    expect([usedUp({ limitResetsAt: at(60) }), usedUp({ limitResetsAt: at(60), limitModel: 'opus' }), usedUp({ limitResetsAt: null })]).toEqual([...Array(2).fill(`Used up until ${clock(at(60), NOW)}`), 'Used up']);
    expect(doingNow(...chat('c-guide', { state: 'working', step: { text: 'Running npm test', since: at(-1) } }))).toEqual({ text: 'Running npm test', since: at(-1) });
    const waits = { ...demo.app!.messages[0]!, id: 'w', from: 'user', to: 'c-guide', status: 'queued' as const };
    expect(doingNow(...chat('c-guide', { state: 'stopped' }, { messages: [waits] })).text).toBe('1 message waits for its next turn');
  });
});

it('keeps every line of an open menu in its place: what goes is greyed, what comes waits', () => {
  const lines = keptLines([{ key: 'a' }, { key: 'unfold' }, { key: 'remove' }], [{ key: 'heir' }, { key: 'a' }, { key: 'remove' }]);
  expect(lines).toEqual([{ key: 'a' }, { key: 'unfold', off: true }, { key: 'remove' }]);
});

describe('the settings of a chat', () => {
  const setting = (name: string, ...a: Parameters<typeof chat>) => settingsOf(...chat(...a)).find((s) => s.name === name)!;

  it('shows Default for an effort that was never set, not the first of the list', () => {
    const shown = (effort: Chat['effort']) => { const s = setting('Effort', 'c-guide', { effort }); return [s.value, s.choices.find((x) => x.now)?.value]; };
    expect([shown(null), shown('low')]).toEqual([['Default', undefined], ['Low', 'low']]);
  });

  it('cannot change what must wait, and says why; a choice says what it sends', () => {
    expect(setting('Account', 'c-guide', { state: 'working' }).off).toBe('Wait for its turn to end, or stop it first.');
    expect(setting('Model', 'c-guide', { state: 'working' }).off).toBeNull();
    expect(setting('Model', 'c-guide', { openElsewhere: true }).off).toMatch(/Read only/);
    const account = setting('Account', 'c-guide', { state: 'idle' });
    expect([account.off, account.choices.find((x) => x.value === 'acc-personal')?.body]).toEqual([null, { type: 'move_chat_account', chatId: 'c-guide', accountId: 'acc-personal' }]);
  });

  it('says how many tokens its memory holds while nobody knows how many fit', () => {
    const memory = (contextWindow: number | null) => { const { text, pct } = memoryOf(...chat('c-guide', { contextTokens: 306_221, contextWindow })); return [text, pct]; };
    expect([memory(null), memory(1_000_000)]).toEqual([['Holds 306k tokens', null], ['31% full', 31]]);
  });

  it('offers only the ways to ask that the CLI has', () => {
    const modes = (accountId: string) => setting('Permissions', 'c-guide', { accountId, model: 'x' }).choices.map((x) => x.value);
    expect([modes('acc-work'), modes('acc-gemini')]).toEqual([['auto', 'accept_edits', 'manual'], ['auto', 'manual']]);
  });
});

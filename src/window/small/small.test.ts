import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Chat } from '../../shared/protocol';
import { checksNow } from '../../shared/verdict';
import { countOf, needsHim } from '../counts';
import { makeDemo } from '../demo/data';
import { withSmallDay, type SmallDay } from '../demo/small-days';
import { mergeAsks, type Merges } from '../home';
import { Model, tellTimesAs, troubleOf } from '../model';
import { matchShortcut, turnsWindow } from '../shortcuts';
import { initialState, reduce, type ClientState } from '../state/reducer';
import { came, refuses, shut, type Shut } from './press';
import { ageOf, foldTo, headOf, smallOf, type Small } from './rows';

const NOW = new Date(2026, 11, 17, 15, 0).getTime();
beforeAll(() => {
  tellTimesAs('en-GB');
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
});
afterAll(() => void vi.useRealTimers());

const day = (d: SmallDay) => {
  const data = withSmallDay(makeDemo(NOW), d, NOW);
  const s = data.events.reduce(reduce, initialState);
  const trusted = { at: new Date(NOW).toISOString(), folder: '/' };
  const checks = checksNow({ checks: [{ kind: 'test', name: '', text: 'npm test', chatId: '', by: 'user', at: trusted.at, end: 'passed', after: { files: 0, commands: 0 }, step: '' }] });
  return { s: { ...s, app: { ...s.app!, projects: s.app!.projects.map((p) => ({ ...p, trusted })), tasks: s.app!.tasks.map((t) => ({ ...t, checks })) } }, ready: data.ready! };
};
const modelOf = (s: ClientState, offline = false) => new Model(s.app!, s.transcripts, new Set(), NOW, s.answered, offline);
const shows = (s: ClientState, ready: readonly string[] = [], offline = false): Small => {
  const model = modelOf(s);
  const merges: Merges = new Map(mergeAsks(model).map((a) => [a.key, { step: ready.includes(a.taskId) ? 'ready' : 'empty', way: 'merge' }]));
  return smallOf(offline ? modelOf(s, true) : model, model, merges, new Set(), model.projects.map((p) => p.id));
};
const change = (s: ClientState, name: string, x: Partial<Chat>): ClientState => reduce(s, { type: 'chat', chat: { ...s.app!.chats.find((c) => c.name === name)!, ...x } });
const names = (s: Small) => ({ waits: s.rows.waits.map((r) => r.name), done: s.rows.done.map((r) => r.name), work: s.rows.work.map((r) => r.name), seen: s.rows.seen.length });
const words = (s: Small, g: 'done' | 'work' | 'seen') => {
  const h = headOf(s, g);
  return h && [h.says, ...h.more.map((m) => m.says)].join(', ');
};

describe('who stands where', () => {
  it('each piece of work stands in one group: who needs him, what is new or left to do, what is at work, the rest', () => {
    const { s, ready } = day('usual');
    const now = shows(s, ready);
    expect(names(now)).toEqual({
      waits: ['Move orders to the new API', 'Fix the parcel price at weight boundaries', 'Search in the names of brands'], // the last one ended with a question
      done: ['Weight limits per country', 'Undo for deleted orders', 'Synonyms for colours'], // the last one he has opened, but not merged
      work: ['Table of zones for 2027', 'Second carrier for islands', 'Push messages in the background', 'Measure the first page'],
      seen: 12,
    });
    expect([words(now, 'done'), words(now, 'work'), words(now, 'seen')]).toEqual(['3 finished, 2 new', '4 at work', '12 finished and seen']);
    const all = Object.values(now.rows).flat();
    expect(new Set(all.map((r) => r.key)).size).toBe(all.length);
    expect(now.rows.done.map((r) => r.word)).toEqual(['Ready to merge', '', 'Ready to merge']);
  });

  it('the number is that of Home, the tabs and the Dock, whoever of them only failed, went silent or is a suggested task', () => {
    for (const d of ['usual', 'crowd', 'broken', 'night', 'none'] as const) {
      const { s, ready } = day(d);
      const now = shows(s, ready);
      expect([d, now.needs, now.rows.waits.length]).toEqual([d, needsHim(countOf(modelOf(s))), now.needs]);
    }
    // Yellow only when somebody asks.
    expect([shows(day('usual').s).asks, shows(day('broken').s).asks]).toEqual([true, false]);
  });

  it('a chat at its limit is at work, not among those that need him', () => {
    const { s } = day('night');
    const now = shows(s);
    expect([words(now, 'work'), now.rows.work.filter((r) => r.word).map((r) => [r.name, r.word, r.time])]).toEqual(['2 at work, 1 used up', [['Push messages in the background', 'Used up until 18:20', '']]]);
    expect(now.foot.map((x) => x.text)).toEqual(['Claude Work: used up until 18:20', 'Gemini: 8% of its 5 hours left', 'Night mode is on']);
    // Also when nobody knows until when: only then the chat itself says that it needs him.
    const held = shows(change({ ...s, app: { ...s.app!, night: undefined } }, 'Push messages in the background', { limitResetsAt: null, accountId: 'acc-personal' }));
    expect([held.needs, held.rows.waits.length, held.held, held.rows.work.find((r) => r.word)!.word]).toEqual([1, 1, 1, 'Used up']);
    // Only one model is used up: another one would do.
    const model = shows(change(s, 'Push messages in the background', { limitModel: 'haiku' }));
    const row = model.rows.work.find((r) => r.word)!;
    expect([words(model, 'work'), row.word, row.title]).toEqual(['2 at work, 1 used up', 'Haiku used up until 18:20', expect.stringContaining('Haiku on Claude Work is used up until 18:20.')]);
  });

  it('what waits in its terminal, or for his trust, is a question: only what is known as a permission is called so', () => {
    const { s } = day('usual');
    const name = 'Measure the first page';
    const word = (x: Partial<Chat>) => shows(change(s, name, x)).rows.waits.find((r) => r.name === name)!.word;
    const there = { runs: 'screen' as const, screenWaits: 'It asks something on its own screen.' };
    expect([word(there), word({ ...there, asksTrust: { since: new Date(NOW).toISOString(), first: true } }), word({ state: 'needs_permission' })]).toEqual(['Question', 'Question', 'Permission']);
  });

  it('a silent chat that he has looked at stands among those at work with its word, and is not counted as one of them', () => {
    const { s } = day('usual');
    const quiet = change(s, 'Measure the first page', { quietSince: new Date(NOW - 14 * 60_000).toISOString() });
    const seen = quiet.app!.chats.flatMap((c) => troubleOf(c) ?? []);
    const model = new Model(quiet.app!, quiet.transcripts, new Set(), NOW, quiet.answered, false, seen);
    const now = smallOf(model, model, new Map(), new Set(), model.projects.map((p) => p.id));
    expect([words(now, 'work'), now.rows.work.filter((r) => r.word).map((r) => [r.name, r.word])]).toEqual(['3 at work, 1 silent', [['Measure the first page', 'Silent']]]);
  });

  it('what he has seen goes from new to seen, and one that got no order yet stands nowhere', () => {
    const { s } = day('usual');
    expect(names(shows(change(s, 'Undo for deleted orders', { unread: false, state: 'idle', lookedAt: new Date(NOW).toISOString() })))).toMatchObject({ done: expect.not.arrayContaining(['Undo for deleted orders']), seen: 14 }); // with the one that is not ready to merge here
    const undo = s.app!.chats.find((c) => c.name === 'Undo for deleted orders')!;
    const fresh = reduce(s, { type: 'chat', chat: { ...undo, id: 'fresh', name: 'Fresh', words: undefined, lastTurnAt: null, unread: false, state: 'idle' } });
    expect(Object.values(shows(fresh).rows).flat().some((r) => r.name === 'Fresh')).toBe(false);
  });

  it('a question to him that is still open and what the chat did after it have a row each', () => {
    const { s } = day('usual');
    const name = 'Undo for deleted orders';
    const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
    const words = { seq: 9, orderAt: at(30), answeredAt: at(5), said: { text: 'I look at it.', at: at(5) }, ends: { id: 'ends:1', text: 'May I clean the old logs?', at: at(20), over: true as const } };
    const rows = (x: Partial<Chat['words']>) => Object.entries(shows(change(s, name, { state: 'idle', unread: false, words: { ...words, ...x } as Chat['words'] })).rows).flatMap(([group, all]) => all.filter((r) => r.name === name).map((r) => [group, r.is, r.word, r.title.includes('May I clean the old logs?')]));
    const asks = ['waits', 'ended', 'Left a question', true];
    expect(rows({ failed: { text: 'It broke.', at: at(5) } })).toEqual([asks, ['done', 'failed', 'Failed', false]]);
    expect(rows({ answeredAt: at(20) })).toEqual([asks]);
    // A task that is ready to merge is told as well, though nothing came after the question.
    const ready = s.app!.tasks.find((t) => t.name === 'Weight limits per country')!;
    const coder = s.app!.chats.find((c) => c.id === ready.coderChatId)!;
    const asked = reduce(s, { type: 'chat', chat: { ...coder, state: 'idle', unread: false, words: { ...words, said: undefined, answeredAt: at(20) } as Chat['words'] } });
    const { waits, done } = shows(asked, [ready.id]).rows;
    expect([waits, done].map((all) => all.filter((r) => r.name === ready.name).map((r) => r.word))).toEqual([['Left a question'], [expect.stringMatching(/^Ready to merge/)]]);
  });

  it('a row for the news of several chats of a task: a press marks only the one that opens, Seen marks all', () => {
    const { s } = day('usual');
    const name = 'Weight limits per country';
    const task = s.app!.tasks.find((t) => t.name === name)!;
    const coder = s.app!.chats.find((c) => c.id === task.coderChatId)!;
    const other = { ...coder, id: 'other', name: 'Tester', isCoder: false, parentId: null };
    const row = (ready: string[]) => shows(reduce(s, { type: 'chat', chat: other }), ready).rows.done.find((r) => r.name === name)!;
    for (const ready of [[], [task.id]]) {
      const r = row(ready);
      expect(r.marks.toSorted()).toEqual([coder.id, 'other'].toSorted());
      expect(r.opens).toHaveLength(1);
    }
  });

  it('a task that git calls ready opens also while a chat of it is at its limit, and says that first', () => {
    const { s } = day('usual');
    const name = 'Weight limits per country';
    const task = s.app!.tasks.find((t) => t.name === name)!;
    const held = { ...s.app!.chats.find((c) => c.id === task.coderChatId)!, id: 'held', name: 'Lead', isCoder: false, parentId: null, state: 'account_limit' as const, limitResetsAt: null };
    const now = shows(reduce(s, { type: 'chat', chat: held }), [task.id]);
    const row = now.rows.work.find((r) => r.name === name)!;
    expect([row.word, row.thing, row.label.endsWith('used up'), now.held]).toEqual(['Used up', { kind: 'task', id: task.id }, true, 1]);
  });

  it('a task that something holds back says that, in the words of Home, and is not called ready', () => {
    const { s } = day('usual');
    const name = 'Weight limits per country';
    const model = modelOf(s);
    const id = s.app!.tasks.find((t) => t.name === name)!.id;
    const merges: Merges = new Map(mergeAsks(model).map((a) => [a.key, a.taskId === id ? { step: 'conflict', way: 'merge', conflicts: ['a.ts'] } : { step: 'empty', way: 'merge' }]));
    const row = smallOf(model, model, merges, new Set(), s.app!.projects.map((p) => p.id)).rows.done.find((r) => r.name === name)!;
    expect([row.word, row.thing]).toEqual(['Not ready: conflicts with main', { kind: 'task', id }]);
  });

  it('one that was cut off, or that he cancelled in its terminal, says so with the word of the list, and did not finish', () => {
    const { s } = day('usual');
    const name = 'Undo for deleted orders';
    const at = new Date(NOW - 5 * 60_000).toISOString();
    const shown = (words: object) => {
      const c = s.app!.chats.find((x) => x.name === name)!;
      const now = shows(change(s, name, { unread: false, state: 'idle', lookedAt: new Date(NOW).toISOString(), words: { ...c.words!, ...words } }));
      const row = Object.values(now.rows).flat().find((r) => r.name === name)!;
      return [row.is, row.word, words_(now)];
    };
    const words_ = (now: Small) => words(now, 'seen');
    expect(shown({ cutAt: at })).toEqual(['cut', 'Cut off', '13 finished and seen, 1 cut off']);
    expect(shown({ canceledAt: at })).toEqual(['stopped', 'Stopped', '13 finished and seen, 1 stopped']);
  });

  it('what failed or was stopped does not count as finished', () => {
    const { s } = day('broken');
    expect(words(shows(s), 'seen')).toBe('8 finished and seen, 1 failed, 1 stopped');
  });

  it('not connected it says what was, without a time that nobody knows, and nothing of now', () => {
    const { s, ready } = day('offline');
    const now = shows(s, ready, true);
    expect([now.needs, now.asks, words(now, 'work'), now.foot]).toEqual([1, false, '4 were at work', []]);
    expect([...now.rows.waits, ...now.rows.work].map((r) => r.time).join('')).toBe('');
  });

  it('the tooltip says all of it, and whose chat it is when both makers work on a task', () => {
    const { s, ready } = day('usual');
    const now = shows(s, ready);
    expect(now.rows.done[0]!.title).toBe('Parcel rates\nWeight limits per country\nImplementer: Claude Work\nAlso here: Reviewer, Gemini\nFinished 14:45');
    expect(now.rows.waits[0]!.title).toBe('Phone app\nMove orders to the new API\nGemini\nnpm run migrate -- --only orders --dry-run');
    expect(now.rows.done[0]!.label).toBe('Parcel rates, Weight limits per country, Claude, finished, new, ready to merge');
  });

  it('counts whole hours and no minutes behind them', () => {
    expect([0.5, 12, 59.9, 60, 119, 47 * 60, 3 * 1440].map((m) => ageOf(m * 60_000))).toEqual(['now', '12 min', '59 min', '1 h', '1 h', '47 h', '3 days']);
  });
});

describe('with little room', () => {
  const sizes = (room: number, n = { waits: 4, done: 6, work: 10 }) => ({ room, top: 28, heads: 136, waits: Array<number>(n.waits).fill(48), done: Array<number>(n.done).fill(48), work: Array<number>(n.work).fill(48), by: 38, more: 24 });
  it('who works folds first, then what is finished, one by one; who waits stands whole as long as it can', () => {
    const of = [1200, 700, 640, 560, 420, 380].map((room) => foldTo(sizes(room)));
    expect(of).toEqual([
      { work: 'rows', done: 6, waits: 4 },
      { work: 'by', done: 6, waits: 4 },
      { work: 'by', done: 4, waits: 4 },
      { work: 'by', done: 2, waits: 4 },
      { work: 'by', done: 0, waits: 4 },
      { work: 'head', done: 0, waits: 4 },
    ]);
  });
  it('those who wait scroll only when all else is folded, whole rows and at least one', () => {
    const crowd = { waits: 12, done: 6, work: 10 };
    expect([foldTo(sizes(500, crowd)), foldTo(sizes(200, crowd))]).toEqual([
      { work: 'head', done: 0, waits: 6 },
      { work: 'head', done: 0, waits: 1 },
    ]);
  });
});

describe('the press that changes the window', () => {
  const press = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
  const run = (was: Shut | null, at: number, types = press) => {
    const no: string[] = [];
    for (const type of types) {
      const said = refuses(was, { type }, at);
      was = said.shut;
      if (said.no) no.push(type);
    }
    return { was, no };
  };
  it('presses nothing in the window that comes, nor does a second one right after it', () => {
    let now = shut('pointer', 0);
    expect(run(now, 50).no).toEqual(press); // before it is there
    now = came(now, 100)!;
    const second = run(now, 700);
    expect(second.no).toEqual(press);
    expect(run(second.was, 1400).no).toEqual(press); // he goes on pressing
    expect(run(second.was, 1600).no).toEqual([]);
  });
  it('a press that began too early does not end as one that counts', () => {
    const began = run(came(shut('pointer', 0), 0), 700, ['pointerdown', 'mousedown']);
    expect(run(began.was, 5000, ['pointerup', 'mouseup', 'click']).no).toEqual(['pointerup', 'mouseup', 'click']);
  });
  it('after a second press that was refused, the next click counts again, also when that press never came to its end', () => {
    const second = run(came(shut('pointer', 0), 0), 100).was;
    expect(refuses(second, { type: 'click', by: 'pointer' }, 3000).no).toBe(false);
    expect(refuses(second, { type: 'click', by: 'key' }, 200).no).toBe(false); // Return on a button is no second press of the mouse
    const lost = run(came(shut('pointer', 0), 0), 100, ['pointerdown', 'mousedown']).was;
    expect(refuses(lost, { type: 'click', by: 'pointer' }, 60_000).no).toBe(false);
  });
  it('lets him write at once, and lets go when the other window does not come', () => {
    const now = came(shut('key', 0), 0);
    expect(['a', 'Enter'].map((key) => refuses(now, { type: 'keydown', key }, 100).no)).toEqual([false, true]);
    expect(run(shut('pointer', 0), 2100).no).toEqual([]);
  });
});

it('⌘B turns the window also from a text field and the screen of a CLI, where no other key of the app counts', () => {
  const key = { key: 'b', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, target: { tagName: 'TEXTAREA', isContentEditable: false, closest: () => null } } as never;
  expect([turnsWindow(key), matchShortcut(key, false)]).toEqual([true, null]);
  expect(turnsWindow({ ...(key as object), shiftKey: true } as never)).toBe(false);
});

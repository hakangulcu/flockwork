import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Chat, ChatWords } from '../../shared/protocol';
import { makeDemo } from '../demo/data';
import { withHomeDay, type HomeDay } from '../demo/home-days';
import { Model } from '../model';
import { initialState, reduce, type ClientState } from '../state/reducer';
import { homeNow, layOut, piecesOf, type Piece } from './brought';
import { HomeNew, rowsOf } from './HomeNew';

vi.mock('../state/merges', () => ({ useMerges: () => new Map() }));

const NOW = new Date(2026, 11, 17, 15, 0).getTime();
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const day = (d: HomeDay) => {
  const data = withHomeDay(makeDemo(NOW), d, NOW);
  return { s: data.events.reduce(reduce, initialState), since: data.lookedAt! };
};
const modelOf = (s: ClientState, offline = false) => new Model(s.app!, s.transcripts, new Set(), NOW, s.answered, offline);
const change = (s: ClientState, id: string, x: Partial<Chat>, words: Partial<ChatWords> = {}) => {
  const c = s.app!.chats.find((y) => y.id === id)!;
  return reduce(s, { type: 'chat', chat: { ...c, ...x, words: { ...c.words!, ...words } } });
};
const pieces = (s: ClientState, opened: string[] = []) => piecesOf(modelOf(s), new Map(), new Set(opened));
const piece = (list: Piece[], key: string) => list.find((p) => p.key === key)!;
const texts = (list: { text: string }[]) => list.map((x) => x.text);

describe('his chats', () => {
  it('has a place for each piece of work that he gave, and what others started belongs to it', () => {
    const { s } = day('asks');
    const list = pieces(s);
    expect(list.filter((p) => p.is !== 'rests').map((p) => `${p.name}: ${p.is}`).sort()).toEqual(['Arama sayfası neden yavaş: waits', 'Coordinator: works', 'Find the 214 missing returns: waits', 'Invoices as PDF: waits', 'Metric and imperial: waits', 'Move the photo upload to the new API: works', 'Read the invoice rules and say what is missing: works']);
    // One that he writes to himself is his, as is one that waits for him.
    expect(piece(list, 'h-design')).toBeUndefined();
    expect(piece(pieces(change(s, 'h-design', {}, { userAt: ago(1) })), 'h-design').is).toBe('works');
    expect(piece(pieces(change(s, 'h-design', { screenWaits: 'Do you trust this folder?' })), 'h-design').is).toBe('waits');
  });

  it('says the whole question, what one can choose in his terminal, and what broke', () => {
    const list = pieces(day('asks').s);
    const [returns, pdf, units, slow] = ['h-returns', 't:t-pdf', 'h-units', 'h-slow'].map((key) => piece(list, key).waits[0]!);
    expect([returns!.since, returns!.question]).toEqual(['I found them. All 214 came in through the old return form, which did not ask for a country.', 'What shall I do with the 214 returns that have no country?']);
    expect([pdf!.who, pdf!.question, pdf!.folder]).toEqual(['Invoice coder', 'npx playwright test tests/invoice-pdf.spec.ts --project=chromium --headed', '/Users/demo/.orchestrator/worktrees/invoices-as-pdf'.replace(/^\/Users\/[^/]+/, '~')]);
    expect([units!.question, units!.where, units!.choices[0]!.options.map((o) => o.label)]).toEqual(['Which one is the default for a new user?', 'your terminal', ['Metric', 'What the phone is set to']]);
    expect([slow!.failed, slow!.question, slow!.card.can]).toEqual([true, 'The CLI ended with code 137.', 'restart']);
  });
});

describe('what came out', () => {
  it('is new until he opened it, looked at its chat or wrote to it', () => {
    const { s } = day('back');
    const news = (x: ClientState, opened: string[] = []) => pieces(x, opened).flatMap((p) => (p.out?.isNew ? [p.key] : [])).sort();
    expect(news(s)).toEqual(['h-hello', 'h-ids', 'h-invoice', 'h-lint']);
    expect(news(s, [piece(pieces(s), 'h-ids').out!.key])).toEqual(['h-hello', 'h-invoice', 'h-lint']);
    expect(news(change(s, 'h-ids', { lookedAt: ago(1) }))).toEqual(['h-hello', 'h-invoice', 'h-lint']);
    expect(news(change(s, 'h-ids', {}, { userAt: ago(1) }))).toEqual(['h-hello', 'h-invoice', 'h-lint']);
    expect(piece(pieces(s), 'h-lint').out).toMatchObject({ is: 'failed', text: 'The command “npm run lint” failed.' });
  });

  it('tells what the agents of a chat brought: each with its words, a team once, and what was stopped is no failure', () => {
    const { s } = day('work');
    const inside = piece(pieces(s), 'h-lead').inside;
    expect(inside.map((x) => `${x.is}: ${x.text}`)).toEqual([
      'came: Fault hunt, Find: all 12 are through.',
      'came: The basket keeps its lines when a price changes.',
      'came: Two prices were rounded twice, both are mended.',
      'came: Search answers in 40 ms, down from 310.',
      'came: One order was sent twice. The cause is a retry without a key.',
      'came: Kargo sayfası hazır, dört boyutta da denendi.',
      'stopped: Three agents were stopped',
    ]);
    // Looked at a moment ago: only what came since.
    expect(piece(pieces(change(s, 'h-lead', { lookedAt: ago(10) })), 'h-lead').inside.map((x) => x.is)).toEqual(['stopped']);
    // One that failed counts, also when the chat rests and speaks for the others.
    const agents = s.app!.chats.find((c) => c.id === 'h-lead')!.agents!.map((a) => (a.id === 'b3' ? { ...a, state: 'failed' as const, result: undefined } : a.state === 'working' ? { ...a, state: 'done' as const, endedAt: ago(1) } : a));
    expect(piece(pieces(change(s, 'h-lead', { state: 'idle', step: null, agents })), 'h-lead').inside.filter((x) => x.is !== 'stopped').map((x) => [x.is, x.name])).toEqual([['failed', 'Rebuild the part stock']]);
  });
});

describe('where each stands', () => {
  const keys = (l: ReturnType<typeof layOut>) => l.slots.map((x) => x.key);

  it('puts who waits first, then who works, and without a question the newest result', () => {
    expect(keys(layOut(pieces(day('asks').s), null, NOW)).slice(0, 5)).toEqual(['t:t-pdf', 'h-units', 'h-returns', 'h-slow', 'h-rules']);
    const back = layOut(pieces(day('back').s), null, NOW);
    expect(back.slots.map((x) => x.out?.text)).toEqual(['It is never used again. The check that guards it is in orders.ts, and I added a test for it.']);
    expect(texts(back.out).slice(0, 2)).toEqual(['The command “npm run lint” failed.', 'Metin hazır, Türkçe ve İngilizce. Kısa olanı seçtim, çünkü telefonda iki satıra sığıyor.']);
  });

  it('moves nobody while he is there: not who ends, not who begins to ask; who is new stands last', () => {
    const { s } = day('work');
    const was = keys(layOut(pieces(s), null, NOW));
    let next = change(s, 'h-rules', { state: 'finished_unread', step: null }, { said: { text: 'All 14 rules are covered.', at: ago(0) }, answeredAt: ago(0) });
    next = change(next, 'h-photos', { screenWaits: 'Do you trust this folder?' });
    next = change(next, 'h-week', { state: 'working' });
    const now = layOut(pieces(next), was, NOW);
    expect(keys(now)).toEqual([...was, 'h-week']);
    expect(now.slots.find((x) => x.key === 'h-rules')!.piece!.out!.text).toBe('All 14 rules are covered.');
    expect(texts(now.out)).not.toContain('All 14 rules are covered.');
  });

  it('keeps the lines of the results too: a read one stays, a new one stands on top once he does not point at them', () => {
    const { s } = day('back');
    const first = layOut(pieces(s), null, NOW).out;
    const came = rowsOf(null, first, false);
    const read = layOut(pieces(s, [first[0]!.key]), null, NOW).out;
    const later = [{ ...first[0]!, key: 'later' }, ...read];
    expect(rowsOf(came.now, later, true)).toMatchObject({ more: 1, now: { keys: came.now.keys, cut: came.now.cut } });
    expect(rowsOf(came.now, later, false).now.keys).toEqual(['later', ...came.now.keys]);
  });

  it('counts what is not on the page', () => {
    const { s } = day('calm');
    expect(layOut(pieces(s), null, NOW).older).toBe(0);
    const long = 10 * 24 * 60;
    expect(layOut(pieces(change(s, 'h-week', { lastTurnAt: ago(long) }, { said: { text: 'Old.', at: ago(long) }, answeredAt: ago(long) })), null, NOW).older).toBe(1);
  });
});

describe('what stands under his name', () => {
  const of = (s: ClientState, since: string, offline = false) => {
    const model = modelOf(s, offline);
    const h = homeNow(model, piecesOf(model), since);
    return [h.title, ...h.lines];
  };

  it('says who waits, who works and what is new, with a time only when it is true', () => {
    const asks = day('asks');
    expect(of(asks.s, asks.since)).toEqual(['Three chats wait for you.', 'One chat does not go on.', 'Four chats and 11 agents are at work, in two projects.', 'Seven results are new.']);
    const back = day('back');
    expect(of(back.s, back.since)[0]).toBe('Nobody waits for you, and nobody is at work.');
    expect(of(back.s, back.since)[1]).toMatch(/^Four things came out since .*, and one of them failed\.$/);
    expect(of(back.s, ago(20))[1]).toBe('Four results are new, and one of them failed.');
    const calm = day('calm');
    expect(of(calm.s, calm.since)).toEqual(['Nobody waits for you, and nobody is at work.', 'You have read everything.']);
    expect(of(asks.s, asks.since, true)).toEqual(['Not connected', 'What stands here is from before. What the chats do now is not known.']);
  });
});

it('has Allow only beside the command that is open to its end', () => {
  const { s, since } = day('asks');
  const draw = (state: ClientState) => {
    const none = () => {};
    const html = renderToStaticMarkup(createElement(HomeNew, { model: modelOf(state), conn: {} as never, since, noAccount: null, opened: null, covered: 0, onOpen: none, onMap: none, onAll: none, onAct: none, onMerges: none }));
    return [...html.matchAll(/<article[^>]*>(.*?)<\/article>/gs)].map(([, x]) => ({ name: /c-name">(.*?)</.exec(x!)?.[1], buttons: [...x!.matchAll(/<button[^>]*>([^<]+)<\/button>/g)].map((b) => b[1]).filter((b) => ['Allow', 'Deny', 'Answer', 'Read it and answer', 'Restart'].includes(b!)) }));
  };
  expect(draw(s).filter((x) => x.buttons.length)).toEqual([
    { name: 'Invoices as PDF', buttons: ['Allow', 'Deny'] },
    { name: 'Find the 214 missing returns', buttons: ['Answer'] },
    { name: 'Arama sayfası neden yavaş', buttons: ['Restart'] },
  ]);
  // Another one is open: then not even here.
  const first = change(s, 'h-units', { step: null, state: 'needs_permission', found: null });
  expect(draw(reduce(first, { type: 'transcript', event: { chatId: 'h-units', seq: 9, at: ago(30), item: { type: 'permission_request', requestId: 'r2', tool: 'Bash', input: { command: 'npm test' } } } })).filter((x) => x.buttons.includes('Allow'))).toHaveLength(1);
});

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { further, type Spot, type Way } from './arrival';

const disk = new Map<string, string>();
let writes = 0;
beforeEach(() => {
  disk.clear();
  writes = 0;
  vi.useFakeTimers({ now: Date.parse('2026-12-22T12:00:00Z') });
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => (writes++, disk.set(k, v)),
    removeItem: (k: string) => disk.delete(k),
    key: (i: number) => [...disk.keys()][i] ?? null,
    get length() {
      return disk.size;
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// The window as it opens after a quit: nothing is left of it but what is on the disk.
async function open() {
  vi.resetModules();
  const drafts = await import('./drafts');
  const field = (key: string) => {
    const Field = () => createElement('b', null, drafts.useDraft(key, '')[0]);
    return renderToStaticMarkup(createElement(Field)).slice(3, -4);
  };
  return { ...drafts, field };
}
const DAY = 24 * 3600_000;

it('what was typed and not sent stands in its own field after a restart, for 14 days, also while its chat is gone', async () => {
  let w = await open();
  w.setDraft('composer:a', 'Look at the ödeme page');
  w.setDraft('composer:gone', 'For a chat that was removed');
  w.setDraft('newchat:msg', 'A job');
  w.setDraft('newchat:msg', ''); // he emptied it
  vi.advanceTimersByTime(1000);
  vi.advanceTimersByTime(13 * DAY);
  w = await open();
  expect(['composer:a', 'composer:b', 'newchat:msg'].map(w.field)).toEqual(['Look at the ödeme page', '', '']);
  expect([...disk.keys()]).toEqual(['draft:composer:a', 'draft:composer:gone']);
  vi.advanceTimersByTime(DAY);
  w = await open();
  expect(w.field('composer:a')).toBe('');
  expect(disk.size).toBe(0);
});

it('a draft stays until the engine has taken it, and what he writes meanwhile is not lost with it', async () => {
  const w = await open();
  const kept = () => (vi.advanceTimersByTime(1000), JSON.parse(disk.get('draft:composer:a') ?? '{}').value);
  w.setDraft('composer:a', 'one');
  const one = w.sendDraft('composer:a');
  expect([w.field('composer:a'), kept()]).toEqual(['', 'one']);
  w.setDraft('composer:a', 'two');
  one.taken();
  expect([w.field('composer:a'), kept()]).toEqual(['two', 'two']);
  w.sendDraft('composer:a').refused();
  expect([w.field('composer:a'), kept()]).toEqual(['two', 'two']);
  w.sendDraft('composer:a').taken();
  expect([w.field('composer:a'), kept()]).toEqual(['', undefined]);
});

it('words that the app puts into a field stand below his own', async () => {
  const w = await open();
  w.addToDraft('composer:a', 'You wrote: x');
  expect(w.field('composer:a')).toBe('You wrote: x');
  w.setDraft('composer:a', 'Mine\n');
  w.addToDraft('composer:a', 'You wrote: x');
  expect(w.field('composer:a')).toBe('Mine\n\nYou wrote: x');
  w.addToDraft('composer:a', 'You wrote: x'); // pressed again
  expect(w.field('composer:a')).toBe('Mine\n\nYou wrote: x');
  // Never into his shell, nor behind a command: then they come first, and all of it is a message.
  for (const his of ['!git log', '/compact now', '  /compact']) {
    w.setDraft('composer:a', his);
    w.addToDraft('composer:a', 'You wrote: `rm x`');
    expect(w.field('composer:a')).toBe(`You wrote: \`rm x\`\n\n${his}`);
  }
});

it('words that went out from a field that stayed go, but not what he has written there since', async () => {
  const w = await open();
  const sent = { 'pull:title': 'A title', 'pull:text': '' };
  w.setDraft('pull:title', 'A title');
  w.forgetSent(sent);
  expect(w.field('pull:title')).toBe('');
  w.setDraft('pull:title', 'A better title');
  w.forgetSent(sent);
  expect(w.field('pull:title')).toBe('A better title');
});

it('typing writes at most once a second, and the last words are written', async () => {
  const w = await open();
  for (let i = 1; i <= 50; i++) {
    w.setDraft('composer:a', 'x'.repeat(i));
    vi.advanceTimersByTime(100);
  }
  vi.advanceTimersByTime(1000);
  expect(writes).toBeLessThanOrEqual(6);
  expect((await open()).field('composer:a')).toHaveLength(50);
});

it('the demo writes over nothing that the user has, and begins with his look', async () => {
  disk.set('folded:tasks', '["t1"]');
  disk.set('look:theme', '"dark"');
  const { read, write, keepAsDemo } = (vi.resetModules(), await import('./sizes'));
  keepAsDemo();
  expect([read('folded:tasks'), read('look:theme')]).toEqual([null, 'dark']);
  for (const key of ['folded:tasks', 'look:theme']) write(key, null);
  expect([read('look:theme'), disk.get('folded:tasks'), disk.get('look:theme')]).toEqual([null, '["t1"]', '"dark"']);
});

it('the window opens where he was; what is gone opens Home, and a project of a terminal is waited for', () => {
  const shop: Spot = { page: 'map', view: 'shop' };
  const home: Spot = { page: 'home', view: 'all' };
  const app = (ids: string[], readsOpenChats = false) => ({ projects: ids.map((id) => ({ id })), readsOpenChats }) as Parameters<typeof further>[1];
  const none = { opens: false, gone: false };
  const start: Way = { to: shop, atHome: false };
  expect(further(start, app(['shop']), shop, none).go).toBe(null);
  expect(further(start, app(['shop']), shop, { opens: false, gone: true }).go).toBe('home'); // its open chat
  expect(further(start, app([]), shop, none)).toMatchObject({ go: 'home', way: { to: null } });
  const waits = further(start, app([], true), shop, none);
  expect(waits.go).toBe('home');
  expect(further(waits.way, app([], true), home, none).go).toBe(null);
  expect(further(waits.way, app(['shop'], true), home, none).go).toBe('back');
  expect(further(waits.way, app(['shop'], true), home, { opens: true, gone: false }).go).toBe(null); // he went on by himself
});

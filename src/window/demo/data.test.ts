import { describe, expect, it } from 'vitest';
import type { EngineEvent, FinishResult, HeardTold, Task, WhoHeard } from '../../shared/protocol';
import { betweenOf, placeMap, sceneOf } from '../map/layout';
import { crosses, route } from '../map/lines';
import { areasOf, linksOf, mapAreas, quietAreas, talksOf } from '../map/scene';
import { Model } from '../model';
import { initialState, reduce } from '../state/reducer';
import { withBothDay } from './both-day';
import { withCrowd } from './crowd';
import { makeDemo } from './data';
import { withDay } from './days';
import { DemoEngine } from './engine';
import { withMapDay } from './map-day';
import { withQuietDay } from './quiet-day';
import { withSwarm } from './swarm';

// Demo data is typed against protocol.ts (npm run typecheck); these tests check it hangs together,
// so demo mode never draws a card for a chat, account or task that does not exist.
const T = Date.parse('2026-12-17T12:00:00Z');

describe.each([
  ['demo data', makeDemo(T)],
  ['demo data with the busy project', withCrowd(makeDemo(T), T)],
  ['demo data with the busy project in a task', withCrowd(makeDemo(T), T, true)],
  ['the demo at full work', withDay(withSwarm(makeDemo(T), T), 'heavy', T)],
  ['its calm day', withDay(withSwarm(makeDemo(T), T), 'calm', T)],
  ['its first start', withDay(withSwarm(makeDemo(T), T), 'first', T)],
  ['a day for the map', withMapDay(makeDemo(T), T)],
  ['a day with 200 chats', withMapDay(makeDemo(T), T, 200)],
  ['a day with little on it', withMapDay(makeDemo(T), T, 'few')],
  ['a quiet day', withQuietDay(makeDemo(T), T)],
  ['one of two answers', withBothDay(makeDemo(T), 'rest', T)],
])('%s', (_, demo) => {
  const state = demo.events.reduce(reduce, initialState);
  const app = state.app!;

  it('starts with a snapshot and refers only to things in it', () => {
    expect(demo.events[0]!.type).toBe('snapshot');
    const chats = new Set(app.chats.map((c) => c.id));
    const ok = (id: string) => id === 'user' || chats.has(id);
    for (const c of app.chats) {
      expect(app.accounts.some((a) => a.id === c.accountId), c.id).toBe(true);
      expect(app.projects.some((p) => p.id === c.projectId), c.id).toBe(true);
      if (c.taskId) expect(app.tasks.some((t) => t.id === c.taskId && t.projectId === c.projectId), c.id).toBe(true);
      if (c.parentId) expect(chats.has(c.parentId), c.id).toBe(true);
      if (c.waitingFor) expect(chats.has(c.waitingFor), c.id).toBe(true);
      expect(app.accounts.find((a) => a.id === c.accountId)!.models.some((m) => m.id === c.model), c.id).toBe(true);
    }
    const live: EngineEvent[] = demo.live.flat();
    for (const m of [...app.messages, ...demo.older, ...live.flatMap((e) => (e.type === 'message' ? [e.message] : []))]) {
      expect(ok(m.from) && ok(m.to), m.id).toBe(true);
    }
    for (const e of live) if (e.type === 'chat' || e.type === 'transcript') expect(chats.has(e.type === 'chat' ? e.chat.id : e.event.chatId)).toBe(true);
    for (const p of app.pairs) expect(chats.has(p.a) && chats.has(p.b) && p.a < p.b).toBe(true);
  });

  it('has one coder per task, the chat the task names', () => {
    for (const t of app.tasks) {
      const coders = app.chats.filter((c) => c.taskId === t.id && c.isCoder);
      expect(coders.length, t.name).toBeLessThanOrEqual(1);
      if (t.coderChatId) expect(coders[0]?.id).toBe(t.coderChatId);
    }
  });

  it('has a place for every chat on the map of its project, with no line through a card or a text', () => {
    const model = new Model(app, state.transcripts, new Set(), T);
    for (const p of app.projects) {
      const areas = areasOf(model, p);
      const board = placeMap(mapAreas(model, areas, quietAreas(model), new Set()), { width: 1440, height: 780 });
      const there = board.areas.flatMap((a) => [...Object.keys(a.cards), ...a.hidden]);
      expect(there.sort()).toEqual(app.chats.filter((c) => c.projectId === p.id && model.live(c)).map((c) => c.id).sort());
      const areaOf = new Map(areas.flatMap((a) => a.chats.map((c) => [c.id, a.key])));
      for (const l of linksOf(talksOf(model, p.id), (id) => areaOf.get(id))) {
        const same = board.areas.find((a) => a.key === l.from && a.key === l.to);
        const [t] = l.talks;
        if (same && !(same.cards[t!.from] && same.cards[t!.to])) continue;
        const scene = same ? sceneOf(same) : betweenOf(board);
        const [pts] = route(scene, [same ? [t!.from, t!.to] : [l.from, l.to]]);
        expect(pts && !crosses(pts, scene.solids.map((r) => ({ x: r.x + 1, y: r.y + 1, w: r.w - 2, h: r.h - 2 }))), `${p.name}: ${t!.text}`).toBe(true);
      }
    }
  });
});

describe('who heard this, in the demo at full work', () => {
  it('has a rule that went on to others, and tells each of them once', async () => {
    const engine = new DemoEngine(0, false, 'swarm');
    try {
      const of = { chatId: 't-sw5-lead', seq: 1, text: 'Cancel unpaid orders after 14 days' };
      const w = (await engine.send({ type: 'who_heard', of })) as WhoHeard;
      const [has, may] = ['has', 'may'].map((h) => w.chats.filter((c) => c.heard === h).map((c) => c.chatId));
      expect(has).toEqual(['t-sw5-lead', 't-sw5-code', 'p-shop-x0']);
      expect(may).toContain('t-sw4-code');
      expect(w.work[0]).toMatchObject({ taskId: 't-sw5', is: 'ready', holds: true, files: [{ path: 'src/orders/expiry.ts' }, { path: 'docs/orders.md' }] });
      const tell = async () => ((await engine.send({ type: 'tell_heard', of, text: 'It is 30 days.', to: [{ chatId: 'p-shop-x0' }, { chatId: 't-sw5-code' }, { chatId: 't-sw5-lead', start: true }] })) as HeardTold).chats.map((c) => c.did);
      expect(await tell()).toEqual(['now', 'next', 'started']);
      expect(await tell()).toEqual(['before', 'before', 'before']);
    } finally {
      engine.close();
    }
  });
});

describe('demo engine, both answers of a question', () => {
  it('makes a second task and keeps one of the two', async () => {
    const engine = new DemoEngine(0, false, withBothDay(makeDemo(T), 'ask', T));
    let state = initialState;
    engine.subscribe((e) => (state = reduce(state, e)));
    await Promise.resolve();
    try {
      const made = (await engine.send({ type: 'go_both', chatId: 'b-one', requestId: 'both-q', here: 'Dialog (Recommended)', there: 'Side panel' })) as Task;
      const two = () => state.app!.tasks.filter((t) => t.id.startsWith('b-cart'));
      expect(two().map((t) => [t.name, t.pair?.other, t.pair?.here])).toEqual([['Cart from the header', made.id, 'Dialog (Recommended)'], ['Cart from the header: Side panel', 'b-cart', 'Side panel']]);
      const refused = (await engine.send({ type: 'keep_one', taskId: 'b-cart' })) as FinishResult;
      expect(two().every((t) => t.pair)).toBe(true);
      await engine.send({ type: 'keep_one', taskId: 'b-cart', deleteIgnored: { entries: refused.ignored, listedAt: refused.checkedAt } });
      expect(two().map((t) => [t.status, t.pair])).toEqual([['open', undefined], ['done', undefined]]);
    } finally {
      engine.close();
    }
  });
});

describe('demo engine account commands', () => {
  it('supports adding, signing in/cancelling, signing out and removing accounts in demo mode', async () => {
    const engine = new DemoEngine(0, true);
    const events: EngineEvent[] = [];
    const off = engine.subscribe((e) => events.push(e));
    await Promise.resolve();
    try {
      const added = (await engine.send({ type: 'add_account', provider: 'claude', name: 'Claude Extra', shareSettings: true, signIn: true })) as { id: string; configDir: string; auth?: { kind: string } | null };
      expect(added.configDir).toBe('/Users/demo/.claude-extra');
      expect(added.auth?.kind).toBe('signing_in');
      await engine.send({ type: 'open_auth_screen', accountId: added.id });
      await Promise.resolve();
      expect(events.some((e) => e.type === 'auth_screen' && e.accountId === added.id)).toBe(true);
      await engine.send({ type: 'cancel_account_auth', accountId: added.id });
      expect(events.some((e) => e.type === 'account_auth_done' && e.accountId === added.id && !e.ok)).toBe(true);
      await engine.send({ type: 'sign_out_account', accountId: 'acc-work', stopRunning: false });
      expect(events.some((e) => e.type === 'account_auth_done' && e.accountId === 'acc-work' && e.kind === 'sign_out' && e.ok)).toBe(true);
      await engine.send({ type: 'remove_account', accountId: added.id });
      expect(events.some((e) => e.type === 'account_removed' && e.accountId === added.id)).toBe(true);
      const restored = (await engine.send({ type: 'restore_account', accountId: added.id })) as { id: string; configDir: string };
      expect(restored.id).toBe(added.id);
      expect(restored.configDir).toBe(added.configDir);

      // Adding a second Gemini account works in demo mode, emits an ephemeral auth_url, gets a distinct look, and restores cleanly.
      const gemAdded = (await engine.send({ type: 'add_account', provider: 'gemini', name: 'Gemini Personal', shareSettings: true, signIn: true })) as {
        id: string;
        configDir: string;
        look: { color: string; icon: string };
        auth?: { kind: string } | null;
      };
      expect(gemAdded.configDir).toBe('/Users/demo/.gemini-personal');
      expect(gemAdded.auth?.kind).toBe('signing_in');
      expect(gemAdded.look.color).not.toBe('green');
      expect(events.some((e) => e.type === 'auth_url' && e.accountId === gemAdded.id && e.url.startsWith('https://'))).toBe(true);
      await engine.send({ type: 'cancel_account_auth', accountId: gemAdded.id });
      await engine.send({ type: 'remove_account', accountId: gemAdded.id });
      const gemRestored = (await engine.send({ type: 'restore_account', accountId: gemAdded.id })) as { id: string; configDir: string };
      expect(gemRestored).toMatchObject({ id: gemAdded.id, configDir: '/Users/demo/.gemini-personal' });
      await expect(engine.send({ type: 'send_message' } as never)).rejects.toThrow('Unknown command "send_message".');
    } finally {
      off();
      engine.close();
    }
  });
});

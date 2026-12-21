import { describe, expect, it } from 'vitest';
import type { EngineEvent } from '../../shared/protocol';
import { mapInput, mapMessages } from '../map/MapView';
import { build, chooseLayout, crosses, pairs, shapes } from '../map/layout';
import { Model } from '../model';
import { initialState, reduce } from '../state/reducer';
import { withCrowd } from './crowd';
import { makeDemo } from './data';
import { withDay } from './days';
import { DemoEngine } from './engine';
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

  it('lays out every project without cards overlapping, and draws no line through a card it does not connect', () => {
    const model = new Model(app, state.transcripts, new Set(), T);
    for (const view of ['all', ...app.projects.map((p) => p.id)]) {
      const input = mapInput(model, view);
      const ps = pairs(input, mapMessages(model));
      for (const shape of shapes(input)) {
        const L = build(input, ps, shape);
        const boxes = Object.entries(L.pos);
        for (const [i, [ka, a]] of boxes.entries())
          for (const [kb, b] of boxes.slice(i + 1)) {
            const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
            expect(apart, `${view} ${JSON.stringify(shape)}: ${ka} and ${kb} overlap`).toBe(true);
          }
        for (const r of L.rs) for (const p of r.pts) expect(Number.isFinite(p[0]) && Number.isFinite(p[1])).toBe(true);
      }
      const L = chooseLayout(input, ps, { width: 1194, height: 676 });
      const others = (own: string[]) => Object.entries(L.pos).filter(([k]) => !own.includes(k)).map(([, b]) => ({ ...b, h: b.h + (b.foot ?? 0) }));
      for (const r of L.rs) expect(crosses(r.pts, others([r.p.from, r.p.to])), `${view}: line ${r.p.k}`).toBe(false);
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

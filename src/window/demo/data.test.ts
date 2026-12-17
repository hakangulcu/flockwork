import { describe, expect, it } from 'vitest';
import type { EngineEvent } from '../../shared/protocol';
import { mapInput, mapMessages } from '../map/MapView';
import { build, pairs } from '../map/layout';
import { Model } from '../model';
import { initialState, reduce } from '../state/reducer';
import { makeDemo } from './data';

// Demo data is typed against protocol.ts (npm run typecheck); these tests check it hangs together,
// so demo mode never draws a card for a chat, account or task that does not exist.
const demo = makeDemo(Date.parse('2026-12-17T12:00:00Z'));
const state = demo.events.reduce(reduce, initialState);
const app = state.app!;

describe('demo data', () => {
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

  it('lays out every project without cards overlapping', () => {
    const model = new Model(app, state.transcripts, new Set(), Date.parse('2026-12-17T12:00:00Z'));
    for (const view of ['all', ...app.projects.map((p) => p.id)]) {
      const input = mapInput(model, view);
      const ps = pairs(input, mapMessages(model));
      for (let cols = 1; cols <= 4; cols++) {
        const L = build(input, cols, ps);
        const boxes = Object.entries(L.pos);
        for (const [i, [ka, a]] of boxes.entries())
          for (const [kb, b] of boxes.slice(i + 1)) {
            const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
            expect(apart, `${view} cols=${cols}: ${ka} and ${kb} overlap`).toBe(true);
          }
        for (const r of L.rs) for (const p of r.pts) expect(Number.isFinite(p[0]) && Number.isFinite(p[1])).toBe(true);
      }
    }
  });
});

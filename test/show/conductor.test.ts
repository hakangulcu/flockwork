// What the show run (npm run show-run) does when a chat leaves out a step: with a stand-in for the app, and no CLI.
import { expect, it } from 'vitest';
import type { Chat, EngineEvent, TranscriptItem, WindowCommandBody } from '../../src/shared/protocol.js';
import { Seen } from '../real/app.js';
import { Conductor, type ConductorDeps } from './conductor.js';
import { CHATS, lacks, SHOP, STEPS } from './plan.js';

it('a chat that left out a step is reminded once, and what it then still leaves out is named', async () => {
  const seen = new Seen();
  const listeners: ((e: EngineEvent) => void)[] = [(e) => seen.event(e)];
  const tell = (e: EngineEvent) => listeners.forEach((l) => l(e));
  const sent: { to: string; text: string }[] = [];
  const row = (chatId: string, item: TranscriptItem) => tell({ type: 'transcript', event: { chatId, seq: (seen.rows.get(chatId)?.length ?? 0) + 1, at: new Date().toISOString(), item } });
  const link = {
    on: (l: (e: EngineEvent) => void) => listeners.push(l),
    send: async (command: WindowCommandBody) => {
      if (command.type !== 'send') throw new Error('not here'); // so no terminal opens either: that would be a real CLI
      const { chatId, text } = command;
      sent.push({ to: chatId, text });
      row(chatId, { type: 'user_text', text, from: 'user' });
      // All of them do nothing of what they were told; only "Search lead" asks its implementer, once it was reminded.
      if (chatId === 'Search lead' && text.startsWith('You have not asked "Search implementer"')) tell({ type: 'message', message: { id: 'm1', from: chatId, to: 'Search implementer', kind: 'ask', text: 'Make it fast', replyTo: null, status: 'answered', reason: null, at: new Date().toISOString() } });
      row(chatId, { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null });
    },
  };
  for (const c of CHATS.filter((c) => !c.terminal)) seen.chats.set(c.name, { id: c.name, name: c.name, state: 'idle', parentId: c.under ?? null, openReason: c.opened ? 'asked' : null, model: { gemini: 'helium', local: 'qwen' }[c.slot as string] ?? 'haiku', createdAt: '2026-12-23T00:00:00.000Z' } as Chat);
  const accounts = Object.fromEntries(['claude1', 'claude2', 'gemini', 'limited', 'local'].map((id) => [id, { id, name: id, configDir: null }]));
  const models = { claude: { id: 'haiku', effort: null }, gemini: { id: 'helium', effort: null }, local: { id: 'qwen', effort: null } };
  const deps = { show: SHOP, app: { url: '' }, link, seen, accounts, models, repos: {}, env: {}, brake: { over: () => null, take: () => {} }, processes: { look: () => [] }, times: { tick: 2, rest: 5, tail: 0 }, say: () => {} };
  const conductor = new Conductor(deps as unknown as ConductorDeps);
  await conductor.run(new Map(CHATS.filter((c) => !c.terminal).map((c) => [c.name, c.name])));

  const lead = sent.filter((s) => s.to === 'Search lead').map((s) => s.text.slice(0, 36));
  expect(lead).toEqual(['Searching orders takes seconds in a ', 'You have not started all your subage', 'You have not asked "Search implement']);
  expect(new Set(sent.map((s) => `${s.to} ${s.text}`)).size).toBe(sent.length);
  expect(conductor.asked('Search lead', 'Search implementer')).toBe(true);
  expect(STEPS.filter((s) => s.chat === 'Search lead' && !s.happened(conductor)).map((s) => s.what)).toEqual(['starts 3 subagents']);
  expect(lacks('merge', conductor)).toEqual(['"Partial refunds" was not merged', '"Faster order search" was not merged']);
  expect(conductor.scenes.events.filter((e) => e.what === 'reminder' && e.to === 'Search lead')).toHaveLength(2);
});

// Pure helpers for the "Needs you" triage queue: keeps row order stable while
// chats arrive or leave so nothing jumps under the mouse.
import type { Chat, Id } from '../shared/protocol';
import { Model, asksThere, awaitsAnswer, foundPlace, isQuiet, restsOnYou, wantsTo } from './model';

// Initial ordering when the popover opens: active prompts first, then other waiting/quiet/trouble chats.
export function needsRank(model: Model, c: Chat): number {
  if (awaitsAnswer(c)) return 0;
  if (c.screenWaits || restsOnYou(c)) return 1;
  if (isQuiet(c)) return 2;
  return 3;
}

// Keep every still-present id in its previous position and append newly arrived ids at the end.
export function stableOrder(prev: readonly Id[], current: readonly Id[]): Id[] {
  const cur = new Set(current);
  const kept = prev.filter((id) => cur.has(id));
  const seen = new Set(kept);
  const added = current.filter((id) => !seen.has(id));
  const next = [...kept, ...added];
  return next.length === prev.length && next.every((id, i) => id === prev[i]) ? (prev as Id[]) : next;
}

// Full-text details for a chat that needs the user, never ellipsized.
export function needsDetail(model: Model, c: Chat): {
  headline: string;
  body: string | null;
  pending: { requestId: string; tool: string; input: unknown; total: number } | null;
  questions: { header: string; question: string; options: string[] }[];
} {
  const info = model.infoOf(c);
  const p = info.open[0];
  if (p) {
    return {
      headline: `Wants to ${wantsTo(p.tool)}`,
      body: null,
      pending: { requestId: p.requestId, tool: p.tool, input: p.input, total: info.open.length },
      questions: [],
    };
  }
  const ask = info.asks[0];
  if (ask) {
    if (ask.questions.length) {
      return {
        headline: 'Asked you',
        body: null,
        pending: null,
        questions: ask.questions.map((q) => ({
          header: q.header,
          question: q.question,
          options: q.options.map((o) => o.label),
        })),
      };
    }
    return { headline: 'Asked you', body: ask.raw ?? 'Open the chat to answer.', pending: null, questions: [] };
  }
  if (asksThere(c)) return { headline: 'Asks you something', body: `Answer it in ${foundPlace(c, 'its')}.`, pending: null, questions: [] };
  if (c.screenWaits) return { headline: 'Waiting on its screen', body: c.screenWaits, pending: null, questions: [] };
  if (c.needs?.length) {
    return {
      headline: 'Needs you',
      body: c.needs.map((n) => n.what).join('\n'),
      pending: null,
      questions: [],
    };
  }
  if (c.state === 'crashed') {
    const items = model.transcripts[c.id] ?? [];
    const err = [...items].reverse().find((e) => e.item.type === 'error')?.item;
    return {
      headline: 'Crashed',
      body: err?.type === 'error' ? err.text : 'Open the chat to see what happened.',
      pending: null,
      questions: [],
    };
  }
  return { headline: model.label(c), body: info.doing, pending: null, questions: [] };
}

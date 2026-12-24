// What a chat needs from the user, in full.
import type { Chat } from '../shared/protocol';
import { Model, asksThere, foundPlace, wantsTo } from './model';
import { FAILED } from '../shared/says';
import { IN_TERMINAL } from './chatNow';
import { asSettings } from './settingsName';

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
      headline: `Wants to ${wantsTo(p.tool, p.input)}`,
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
  if (c.screenWaits) return { headline: c.asksTrust ? 'Asks you' : IN_TERMINAL, body: asSettings(c.screenWaits), pending: null, questions: [] };
  if (c.needs?.length) {
    return {
      headline: 'Needs you',
      body: c.needs.map((n) => n.what).join('\n'),
      pending: null,
      questions: [],
    };
  }
  if (c.state === 'crashed') {
    const items = model.linesOf(c.id);
    const err = [...items].reverse().find((e) => e.item.type === 'error')?.item;
    return {
      headline: FAILED,
      body: err?.type === 'error' ? asSettings(err.text) : 'Open the chat to see what happened.',
      pending: null,
      questions: [],
    };
  }
  return { headline: model.label(c), body: info.doing, pending: null, questions: [] };
}

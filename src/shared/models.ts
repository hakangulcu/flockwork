// Claude model family normalization shared by the engine and the window.
import type { ModelLimit } from './protocol.js';

// Extracts the family name from a Claude model id ("claude-opus-5-5" -> "opus", "sonnet" -> "sonnet").
export function claudeFamily(id: string): string | null {
  const full = /^claude-([a-z]+)-/i.exec(id);
  if (full) return full[1]!.toLowerCase();
  const alias = /^(opus|fable|sonnet|haiku)(?:[\s-]|$)/i.exec(id.trim());
  return alias ? alias[1]!.toLowerCase() : null;
}

// Normalizes a chat's model id to its Claude family (resolving 'default' via the account's model label like "Default (Opus 5.5)").
export function claudeModelKey(model: string, models?: readonly { id: string; label: string }[]): string | null {
  const direct = claudeFamily(model);
  if (direct) return direct;
  if (models) {
    const info = models.find((m) => m.id === model);
    if (info) {
      const inParens = /\(([^)]+)\)/.exec(info.label)?.[1];
      return claudeFamily(inParens ?? info.label);
    }
  }
  return null;
}

// When a full model has room again, as far as its CLI said. blockedUntil alone may be only when the app tries it again.
export function modelResetsAt(m: ModelLimit | undefined, now: number): string | null {
  if (!m?.resetsAt || Date.parse(m.resetsAt) <= now) return null;
  return (m.usedPct ?? 0) >= 100 || m.blockedUntil === m.resetsAt ? m.resetsAt : null;
}

export function modelLimitLabel(modelKey: string): string {
  return modelKey ? modelKey[0]!.toUpperCase() + modelKey.slice(1) : modelKey;
}

// Claude model family normalization shared by the engine and the window.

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

export function modelLimitLabel(modelKey: string): string {
  return modelKey ? modelKey[0]!.toUpperCase() + modelKey.slice(1) : modelKey;
}

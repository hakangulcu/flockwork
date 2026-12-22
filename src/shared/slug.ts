// The name a task's branch and folder get. The engine makes it and the New task dialog shows it beforehand.

// Letters that Unicode does not split into a plain letter and a mark.
const PLAIN: Record<string, string> = { ı: 'i', ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th' };

// "İzmir gezisi" -> "izmir-gezisi". A name without any Latin letter or digit ("修正", an emoji) becomes "job-" and a short
// code made from the name, so the same name always gets the same one and two names seldom share it.
export function slug(name: string): string {
  const s = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[ıßæœøłđðþ]/g, (c) => PLAIN[c]!)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 50)
    .replace(/-+$/, '');
  if (s) return s;
  let code = 0;
  for (const c of name.trim()) code = (Math.imul(code, 31) + c.codePointAt(0)!) >>> 0;
  return `job-${code.toString(36).padStart(4, '0').slice(-4)}`;
}

// The suffix for a new Claude account folder (~/.claude-<slug>): strips a leading "Claude " so "Claude Personal"
// becomes "personal", not "claude-personal".
export function claudeAccountSlug(name: string): string {
  const trimmed = name.trim();
  const stripped = trimmed.replace(/^claude[\s-]+/i, '').trim();
  return slug(stripped || trimmed);
}

// The suffix for a new Gemini account folder (~/.gemini-<slug>): strips a leading "Gemini " so "Gemini Personal"
// becomes "personal", not "gemini-personal".
export function geminiAccountSlug(name: string): string {
  const trimmed = name.trim();
  const stripped = trimmed.replace(/^gemini[\s-]+/i, '').trim();
  return slug(stripped || trimmed);
}

// The suffix for a new local account folder (~/.claude-local-<slug>): strips a leading "Local ".
export function localAccountSlug(name: string): string {
  const trimmed = name.trim();
  const stripped = trimmed.replace(/^local[\s-]+/i, '').trim();
  return slug(stripped || trimmed);
}

// The suffix for a new Grok account folder (~/.grok-<slug>): strips a leading "Grok ".
export function grokAccountSlug(name: string): string {
  const trimmed = name.trim();
  const stripped = trimmed.replace(/^grok[\s-]+/i, '').trim();
  return slug(stripped || trimmed);
}

// The suffix for a new Codex account folder (~/.codex-<slug>): strips a leading "Codex ".
export function codexAccountSlug(name: string): string {
  const trimmed = name.trim();
  const stripped = trimmed.replace(/^codex[\s-]+/i, '').trim();
  return slug(stripped || trimmed);
}

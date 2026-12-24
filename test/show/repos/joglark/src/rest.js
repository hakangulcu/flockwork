// A day off after a hard run, two after two hard runs in a row.
export function restAfter(runs) {
  const hard = runs.slice(-2).map((r) => r.felt >= 4);
  if (!hard.at(-1)) return 0;
  return hard.every(Boolean) && hard.length === 2 ? 2 : 1;
}

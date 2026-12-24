// The time of a walk in sim: one step a second, and home before dark. It gets dark when a file with the name `evening` lies in this
// folder or in one above it, or after a minute and a half.
import fs from 'node:fs';
import path from 'node:path';

export function isDark(from = process.cwd()) {
  for (let dir = from; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'evening'))) return true;
    if (dir === path.dirname(dir)) return false;
  }
}

export const second = () => new Promise((resolve) => setTimeout(resolve, 1_000));

// Calls step(n) once a second until it is dark, then says so.
export async function untilDark(step, most = 90) {
  for (let n = 0; n < most && !isDark(); n++) {
    step(n);
    await second();
  }
}

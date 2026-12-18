// Which build is in dist: the app remembers the one it runs and tells when a newer one is ready.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

// What the app loads from dist. Source maps and files like .DS_Store are not part of it.
const loadedFiles = (dist: string): string[] =>
  readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && !e.name.startsWith('.') && !e.name.endsWith('.map'))
    .map((e) => path.relative(dist, path.join(e.parentPath, e.name)))
    .sort();

// The content of the build, as one hash. Not its dates: tsc and Vite write the same files anew on every build.
export function fingerprint(dist: string): string {
  const hash = createHash('sha256');
  for (const file of loadedFiles(dist)) {
    const content = readFileSync(path.join(dist, file));
    hash.update(`${file}\0${content.length}\0`).update(content);
  }
  return hash.digest('hex');
}

// `npm run build` writes main and engine first, then empties the window's folder and writes it anew. So a finished
// build has every file its page names, and a page that is not older than the rest.
function isComplete(dist: string): boolean {
  const page = path.join(dist, 'window', 'index.html');
  const written = statSync(page).mtimeMs;
  for (const [, file] of readFileSync(page, 'utf8').matchAll(/(?:src|href)="\.\/([^"]+)"/g)) statSync(path.join(dist, 'window', file!));
  return loadedFiles(dist).every((file) => file.startsWith('window' + path.sep) || statSync(path.join(dist, file)).mtimeMs <= written);
}

// The finished build in dist, or null while one is being written.
function finishedBuild(dist: string): string | null {
  try {
    return isComplete(dist) ? fingerprint(dist) : null;
  } catch {
    return null; // a file is not there yet, or went away while it was read
  }
}

// The same, for a build that may be acted on: one not in `known` must also stay the same for a moment.
export async function readyBuild(dist: string, known: (string | null)[] = [], quietMs = 1000): Promise<string | null> {
  const build = finishedBuild(dist);
  if (build === null || known.includes(build)) return build;
  await new Promise((resolve) => setTimeout(resolve, quietMs));
  return finishedBuild(dist) === build ? build : null;
}

// Whether what is written into a folder leaves this Mac by itself: the name of the service that keeps it in step, or null.
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const CLOUD: [RegExp, string][] = [
  [/^google ?drive/i, 'Google Drive'],
  [/^(?:my )?dropbox/i, 'Dropbox'],
  [/^onedrive/i, 'OneDrive'],
  [/^box(?:$|[- ])/i, 'Box'],
  [/^icloud/i, 'iCloud'],
];
const nameOf = (folder: string): string | null => CLOUD.find(([form]) => form.test(folder))?.[1] ?? null;
// What a service leaves at the top of its folder, wherever the user put that.
const MARKS: [string, string][] = [
  ['.dropbox.cache', 'Dropbox'],
  ['.dropbox', 'Dropbox'],
  ['.849C9593-D756-4E56-8D6E-42412F2A707B', 'OneDrive'],
  ['.tmp.driveupload', 'Google Drive'],
];

// Does macOS keep Desktop and Documents in iCloud Drive? As Finder has it. Only reads.
const finderSays = async (key: string): Promise<boolean> => {
  const { stdout } = await run('/usr/bin/defaults', ['read', 'com.apple.finder', key], { timeout: 2_000 }).catch(() => ({ stdout: '' }));
  return /^(?:1|true|yes)$/i.test(stdout.trim());
};

export async function syncedBy(folder: string, home: string, finder: (key: string) => Promise<boolean> = finderSays): Promise<string | null> {
  const real = await fs.realpath(folder).catch(() => folder);
  const root = await fs.realpath(home).catch(() => home);
  const inside = (dir: string) => [folder, real].some((f) => [home, root].some((h) => `${f}/`.toLowerCase().startsWith(`${path.join(h, dir)}/`.toLowerCase())));
  if (inside('Library/Mobile Documents')) return 'iCloud';
  for (const [dir, key] of [['Desktop', 'FXICloudDriveDesktop'], ['Documents', 'FXICloudDriveDocuments']] as const) if (inside(dir) && (await finder(key))) return 'iCloud';
  for (const start of new Set([folder, real])) {
    for (let dir = path.resolve(start); dir !== path.dirname(dir); dir = path.dirname(dir)) {
      const above = path.dirname(dir);
      if (path.basename(above) === 'CloudStorage') return nameOf(path.basename(dir)) ?? path.basename(dir).split('-')[0]!;
      const by = [home, root, '/Volumes'].includes(above) ? nameOf(path.basename(dir)) : null;
      if (by) return by;
      if (dir === home || dir === root) break;
      for (const [mark, name] of MARKS) if (await fs.lstat(path.join(dir, mark)).catch(() => null)) return name;
    }
  }
  return null;
}

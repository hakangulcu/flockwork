// For the real test (docs/real-test.md): its app sees only the chats outside the app that work below one folder, the run's own.
// Any other session is not there for the engine: its adapters do not name it, so no way in shows it or reads its text.
import fs from 'node:fs';
import path from 'node:path';
import type { Adapter, Adapters } from './adapters/types.js';

// The real path, also where a folder is gone: of a worktree that was removed.
function realFolder(dir: string): string {
  try {
    return fs.realpathSync.native(dir);
  } catch {
    const parent = path.dirname(dir);
    return parent === dir ? dir : path.join(realFolder(parent), path.basename(dir));
  }
}

export class OnlyChatsBelow {
  private readonly folder: string;

  constructor(folder: string) {
    this.folder = realFolder(path.resolve(folder));
  }

  // One that is not known is not below it.
  has(dir: string): boolean {
    return path.isAbsolute(dir) && realFolder(path.normalize(dir)).startsWith(this.folder + path.sep);
  }

  guard(adapters: Partial<Adapters>): Partial<Adapters> {
    return Object.fromEntries(Object.entries(adapters).map(([provider, adapter]) => [provider, this.only(adapter)]));
  }

  private only(adapter: Adapter): Adapter {
    const { openSessions, describeSession } = adapter;
    const guarded: Partial<Adapter> = {
      listExisting: async (account) => (await adapter.listExisting(account)).filter((e) => this.has(e.cwd)),
      ...(openSessions && { openSessions: async (...asked) => (await openSessions.apply(adapter, asked)).filter((s) => this.has(s.cwd)) }),
      // The folder that its file names can be another one than that of its process.
      ...(describeSession && {
        describeSession: async (...asked) => {
          const chat = await describeSession.apply(adapter, asked);
          return chat && this.has(chat.cwd) ? chat : null;
        },
      }),
    };
    return Object.assign(Object.create(adapter) as Adapter, guarded);
  }
}

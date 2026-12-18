// Images the window shows, as object URLs over Blobs (not base64 strings kept forever). Each one loads once;
// images no row shows any more are freed, least recently used first, once the total passes the cap.

export interface UrlMaker {
  toUrl(blob: Blob): string;
  revoke(url: string): void;
}

interface Entry {
  url: Promise<string>;
  ready: string | null;
  bytes: number;
  users: number;
}

export class ImageCache {
  private readonly entries = new Map<string, Entry>(); // in order of last use, oldest first
  private total = 0;

  constructor(
    private readonly capBytes: number,
    private readonly urls: UrlMaker = { toUrl: (b) => URL.createObjectURL(b), revoke: (u) => URL.revokeObjectURL(u) },
  ) {}

  // The image's URL; call release() when it is no longer shown.
  acquire(id: string, load: () => Promise<{ mimeType: string; data: string }>): Promise<string> {
    let entry = this.entries.get(id);
    if (entry) {
      this.entries.delete(id); // to the end: most recently used
      this.entries.set(id, entry);
      entry.users++;
      return entry.url;
    }
    const made: Entry = { url: Promise.resolve(''), ready: null, bytes: 0, users: 1 };
    made.url = load().then(({ mimeType, data }) => {
      const bin = atob(data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const url = this.urls.toUrl(new Blob([bytes], { type: mimeType }));
      if (this.entries.get(id) !== made) {
        this.urls.revoke(url); // dropped while it loaded
        return url;
      }
      made.ready = url;
      made.bytes = bytes.length;
      this.total += bytes.length;
      this.trim();
      return url;
    });
    made.url.catch(() => {
      if (this.entries.get(id) === made) this.entries.delete(id); // a failed load is tried again next time
    });
    entry = made;
    this.entries.set(id, entry);
    return entry.url;
  }

  // The URL of an image already loaded, so a row coming back into view draws at its height at once.
  peek(id: string): string | null {
    return this.entries.get(id)?.ready ?? null;
  }

  release(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.users = Math.max(0, entry.users - 1);
    this.trim();
  }

  private trim(): void {
    for (const [id, entry] of this.entries) {
      if (this.total <= this.capBytes) return;
      if (entry.users > 0 || entry.ready === null) continue;
      this.entries.delete(id);
      this.total -= entry.bytes;
      this.urls.revoke(entry.ready);
    }
  }
}

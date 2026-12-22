// Whose account a session in the Claude desktop app uses. That app has a sign-in of its own, so the folder that holds the
// session file does not say it. The file does, in a line of type "credential_org": the id of the organisation whose sign-in
// the requests after it use. The CLI writes one when that changes, when it compacts, and now and then.
// - The id is the same in every session and folder, and `claude auth status` gives it for an account of the app. The mark
//   of the account that stands beside each request ("api-request") is another one in every session: it compares nothing.
// - An organisation of one person (Pro, Max) is one account. In that of a team it can be a colleague's: not certain.
// - Only the last such line counts, and only when it was written in the Claude app: a session that went on there from a
//   terminal may still end with the terminal's.
import { promises as fs } from 'node:fs';
import type { Account, Id } from '../../shared/protocol.js';

const MARK = '"credential_org"';
const WRITER = '"entrypoint":'; // what program wrote the line
const BLOCK = 4 * 1024 * 1024;
const LINE_MAX = 16 * 1024; // such a line is far shorter
const ONE_PERSON = /\b(max|pro)\b/i;

interface Read {
  offset: number;
  org: string | null; // null: none, or none that the Claude app wrote
}
interface SignIn {
  org: string;
  email: string | null;
}

export class ClaudeAppAccounts {
  private readonly signIns = new Map<Id, SignIn>(); // only of accounts of one person
  private readonly read = new Map<string, Read>(); // by file

  // What a check of the account said. status: of `claude auth status`; null: it did not answer in time.
  checked(accountId: Id, status: Record<string, unknown> | null, now: { signedIn: boolean | null; email: string | null; plan: string | null }): void {
    const before = this.signIns.get(accountId);
    if (!status && now.signedIn && before?.email && before.email === now.email) return; // still the same one
    this.signIns.delete(accountId);
    const org = status?.orgId;
    const plan = typeof status?.subscriptionType === 'string' ? status.subscriptionType : now.plan;
    if (now.signedIn && typeof org === 'string' && org && ONE_PERSON.test(plan ?? '')) this.signIns.set(accountId, { org, email: now.email });
  }

  // The account of the app that the session uses for certain. Null: not known, also when several have that sign-in: one of
  // them may be kept separate.
  async accountOf(accounts: readonly Account[], file: string, sessionId: string): Promise<Id | null> {
    const org = await this.orgOf(file, sessionId);
    if (!org) return null;
    const its = [...this.signIns].filter(([, s]) => s.org === org).map(([id]) => id);
    return its.length === 1 && accounts.some((a) => a.id === its[0]) ? its[0]! : null;
  }

  // Did the last answer in it come in the Claude app? A terminal that only opened it writes lines too.
  async wroteLast(file: string): Promise<boolean> {
    const handle = await fs.open(file, 'r');
    try {
      return (await lastOf(handle, 0, (await handle.stat()).size, WRITER, (m) => (m.type === 'assistant' && typeof m.entrypoint === 'string' ? m.entrypoint === 'claude-desktop' : undefined))) ?? false;
    } finally {
      await handle.close();
    }
  }

  private async orgOf(file: string, sessionId: string): Promise<string | null> {
    const handle = await fs.open(file, 'r').catch(() => null);
    if (!handle) return null;
    try {
      const { size } = await handle.stat();
      const before = this.read.get(file);
      if (before?.offset === size) return before.org;
      const goesOn = before && before.offset < size ? before : null;
      const from = goesOn ? Math.max(0, goesOn.offset - LINE_MAX) : 0;
      const found = await lastOf(handle, from, size, MARK, (m) => markOf(m, sessionId));
      const org = found === undefined ? (goesOn?.org ?? null) : found;
      this.read.set(file, { offset: size, org });
      return org;
    } finally {
      await handle.close();
    }
  }
}

// What the last line with these words says, between two places of the file, looked for from the end. Undefined: none says it.
async function lastOf<T>(handle: fs.FileHandle, from: number, to: number, words: string, says: (line: Record<string, any>) => T | undefined): Promise<T | undefined> {
  for (let end = to; end > from; end -= BLOCK) {
    // Some more at both ends, so that a line that a block cuts is whole in one of them.
    const start = Math.max(from, end - BLOCK - LINE_MAX);
    const { buffer, bytesRead } = await handle.read(Buffer.allocUnsafe(Math.min(to, end + LINE_MAX) - start), 0, Math.min(to, end + LINE_MAX) - start, start);
    const part = buffer.subarray(0, bytesRead);
    for (let at = part.lastIndexOf(words); at >= 0; at = at > 0 ? part.lastIndexOf(words, at - 1) : -1) {
      const next = part.indexOf('\n', at);
      const line = parsed(part.toString('utf8', part.lastIndexOf('\n', at) + 1, next < 0 ? part.length : next));
      const said = line && says(line);
      if (said !== undefined) return said;
    }
  }
  return undefined;
}

function parsed(line: string): Record<string, any> | undefined {
  try {
    return JSON.parse(line) ?? undefined;
  } catch {
    return undefined; // cut, or no line of its own
  }
}

function markOf(m: Record<string, any>, sessionId: string): string | null | undefined {
  if (m.type !== 'attachment' || m.attachment?.type !== 'credential_org' || m.sessionId !== sessionId || m.isSidechain) return undefined;
  const org = m.attachment.organizationUuid;
  return m.entrypoint === 'claude-desktop' && typeof org === 'string' ? org : null;
}

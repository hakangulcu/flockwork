// Reads the text of a file that others can put there: in a project, or in git's own folder. Only of a plain file (a link to
// one too). Opening a named pipe waits until somebody writes into it, and with it the whole engine.
import { closeSync, constants, fstatSync, openSync, promises, readFileSync, statSync, type Stats } from 'node:fs';

const MOST = 16 * 1024 * 1024;
export const GIT_FILE = 4 * 1024; // .git, HEAD and commondir hold one line

class NotPlain extends Error {
  readonly code = 'ENOTPLAIN';
}
export const isNotPlain = (err: unknown): boolean => err instanceof NotPlain;

const check = (file: string, st: Stats, most: number): void => {
  if (!st.isFile()) throw new NotPlain(`${file} is not a file`);
  if (st.size > most) throw new NotPlain(`${file} is too large`);
};
// Something else may stand there by the time it opens: that must not wait either.
const FLAGS = constants.O_RDONLY | constants.O_NONBLOCK;

export function readPlain(file: string, most = MOST): string {
  check(file, statSync(file), most);
  const fd = openSync(file, FLAGS);
  try {
    check(file, fstatSync(fd), most);
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

export async function readPlainLater(file: string, most = MOST): Promise<string> {
  check(file, await promises.stat(file), most);
  const handle = await promises.open(file, FLAGS);
  try {
    check(file, await handle.stat(), most);
    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
}

// All that is in a folder, with modes, links and times: two of these are equal when nobody wrote there in between.
import { lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import path from 'node:path';

export function allIn(dir: string): Record<string, string> {
  const found: Record<string, string> = {};
  const look = (at: string): void => {
    const st = lstatSync(at);
    const what = st.isSymbolicLink() ? readlinkSync(at) : st.isFile() ? readFileSync(at, 'base64') : '';
    found[path.relative(dir, at)] = `${st.mode.toString(8)} ${st.mtimeMs} ${what}`;
    if (st.isDirectory()) for (const name of readdirSync(at)) look(path.join(at, name));
  };
  look(dir);
  return found;
}

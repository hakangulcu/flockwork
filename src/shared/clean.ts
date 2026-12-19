// What goes into the log file is made of text from elsewhere: errors, a CLI's last words. This takes out what must not
// be in that file.
import { stripVTControlCharacters } from 'node:util';

export const oneLine = (text: string): string =>
  stripVTControlCharacters(text)
    .trim()
    .replace(/\s*[\r\n\u2028\u2029]\s*/g, ' | ')
    .replace(/\p{Cc}+/gu, ' ');

// Without tokens, keys and the values of environment variables, known by their form or by the name in front of them, and
// without the piece of text that a JSON error quotes.
export function withoutSecrets(text: string): string {
  return text
    .replace(/(Unexpected token '.{1,2}', ).{1,90}? is not valid JSON/gsu, '$1[text] is not valid JSON')
    .replace(/"[^"]{0,90}" is not valid JSON/g, '[text] is not valid JSON')
    .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, '$1 [secret]')
    .replace(/\b([A-Z][A-Z0-9_]{2,}=)("[^"]*"|'[^']*'|[^\s"']+)/g, '$1[value]')
    .replace(/((?:token|key|secret|password|credential|authorization)s?["']?\s*[=:]\s*["']?)(?!\[|Bearer |Basic )[^\s"'&,}]+/gi, '$1[secret]')
    .replace(/\b(?:sk-|AIza|ya29\.|gh[a-z]_|github_pat_|xox[a-z]-|eyJ)[\w.-]{8,}/g, '[secret]')
    .replace(/:\/\/[^\s/@]+@/g, '://[secret]@')
    .replace(/\b[0-9a-f]{41,}\b/gi, '[secret]'); // the window's token and the chats' keys; a commit id is shorter
}

const RUN = 20; // this many characters in a row that also stand in a known text are a quote of it

// The same text, whether it stands in lines or in JSON.
const flat = (text: string): string =>
  oneLine(text.replace(/\\[nrt]/g, ' ').replace(/\\(["\\/])/g, '$1').replace(/\s+/g, ' '));

// In one line, without what it quotes of the known texts: each run of at least RUN characters, and each shorter text as a
// whole.
export function withoutTexts(quoting: string, known: string[]): string {
  const text = flat(quoting);
  const texts = known.map(flat).filter((k) => k.length >= 8);
  let out = '';
  for (let i = 0; i < text.length; ) {
    let n = 0;
    for (const k of texts) {
      let m = Math.min(RUN, k.length);
      if (i + m > text.length || !k.includes(text.slice(i, i + m))) continue;
      while (i + m < text.length && k.includes(text.slice(i, i + m + 1))) m++;
      n = Math.max(n, m);
    }
    out += n ? '[…]' : text[i];
    i += n || 1;
  }
  return out;
}

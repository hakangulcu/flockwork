// What may go into the log file. The words of a CLI, of another chat or of an error can quote what a chat was told or a
// key, so they are never written: only the facts below that are found in them.
import { stripVTControlCharacters } from 'node:util';

const MAX = 4_000; // of a line, cut before the patterns run over it

export const oneLine = (text: string): string =>
  stripVTControlCharacters(text.slice(0, MAX))
    .trim()
    .replace(/\s*[\r\n\u2028\u2029]\s*/g, ' | ')
    .replace(/\p{Cc}+/gu, ' ');

// Without tokens, keys and the values of environment variables, known by their form or by the name in front of them, and
// without the piece of text that a JSON error quotes. A second net: the lines are written without them.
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

const ERROR_CLASS =
  /\b(?:(?:Type|Reference|Range|Syntax|URI|Eval|Aggregate|Abort|Assertion|Timeout|Value|Key|Index|Attribute|Import|ModuleNotFound|FileNotFound|Runtime|Permission|Connection|OS|IO)Error|DOMException)\b/;
const OPTION = `['"\`]?(--?[a-z][a-z-]{0,39})(?![\\w-])`;

// What the log says when a text holds it, in the app's own words; $1 is the part in brackets. Add what a real CLI says here.
const FACTS: [RegExp, string][] = [
  [new RegExp(`(${ERROR_CLASS.source})`), '$1'],
  [/\b(ENOENT|EACCES|EPERM|EEXIST|ENOTDIR|EISDIR|ENOSPC|EMFILE|ENOMEM|E2BIG|EIO|EPIPE|EBADF|EAGAIN|ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EADDRINUSE)\b/, '$1'],
  [/\b(?:API Error|HTTP(?:\/[\d.]+)?|status(?: code)?|code)["']?:? ?([45]\d\d)\b/i, 'HTTP $1'],
  [new RegExp(`(?:(?:unknown|unrecognized|unexpected) (?:option|argument|flag)s?|flag provided but not defined):? ${OPTION}`, 'i'), 'it does not know the option $1'],
  [new RegExp(`option ${OPTION}.{0,60} argument .{0,200}is invalid`, 'i'), 'it refuses the value of the option $1'],
  [/unknown (?:sub)?command:? ['"`]?(acp|models|usage)\b/i, 'it does not know the command $1'],
  [/unknown (?:sub)?command\b(?!:? ['"`]?(?:acp|models|usage)\b)/i, 'it does not know a command'],
  [/not (?:signed|logged) in|run \/login|authentication_(?:error|failed)|oauth token (?:has )?(?:expired|been revoked)/i, 'not signed in'],
  [/invalid (?:x-)?api[ -]?key/i, 'the API key is not valid'],
  [/credit balance is too low/i, 'no credit left'],
  [/issue with the selected model|not_found_error.{0,80}model|\bmodels?\b.{0,80}(?:not exist|not found|not (?:offered|available|supported))|does not offer/i, 'the model or setting is not offered'],
  [/(?:hit|reached|at|over) (?:your|its|the) .{0,30}limit|rate.?limit|usage limit|quota|resource.?exhausted|limit remaining/i, 'a limit is reached'],
  [/overloaded/i, 'the service is overloaded'],
  [/prompt is too long|exceeds? .{0,40}context/i, 'the chat is too long for the model'],
  [/no conversation found|cannot continue a session|(?:session|conversation)\b.{0,80}not found/i, 'no conversation with that id'],
  [/session.{0,80}already in use/i, 'the conversation is in use elsewhere'],
  [/trust (?:this|the) folder/i, 'it asks whether the user trusts the folder'],
  [/did not answer .{0,40}(?:in time|within)/i, 'it did not answer in time'],
  [/is not installed/i, 'the CLI is not installed'],
  [/holds your own rules for agy/i, "the user's rules for agy cannot be read"],
  [/not valid JSON|in JSON at position/i, 'it got text that is not JSON'],
  [/^(?:claude|agy) exited unexpectedly/, 'it gave no reason'],
  // Why a message failed, as the engine says it.
  [/ (?:crashed\.|crashed before it answered)/, 'a chat crashed'],
  [/ could not start\./, 'the chat could not start'],
  [/ could not take the message/, 'the chat could not take it'],
  [/ ended its turn with an error/, 'the turn broke off'],
  [/ interrupted (?:"|it on its screen)/, 'interrupted'],
  [/ was started again\./, 'the chat was started again'],
  [/^The user (stopped|ended|removed) /, 'the user $1 the chat'],
  [/^The user handed /, 'the master role went to another chat'],
  [/^(?:Task|Branch) .* is (finishing|done)\.$/s, 'its branch is $1'],
  [/^It was lost when the app closed/, 'the app closed'],
  [/^Not delivered: this turn /, 'the turn answers an ask of that chat'],
];

const AUTH_EXPIRED = /not (?:signed|logged) in|please (?:sign|log) ?in|run \/login|authentication_(?:error|failed)|oauth token (?:has )?(?:expired|been revoked)|unauthenticated|not authenticated/i;

export function isAuthError(text: string): boolean {
  return AUTH_EXPIRED.test(text);
}

// The facts in a text that is not the app's own, and where the whole text is. All that the log may say of such a text.
export function factsIn(text: string, where: string): string {
  const part = text.length > 2 * MAX ? `${text.slice(0, MAX)}\n${text.slice(-MAX)}` : text;
  const facts = FACTS.flatMap(([form, words]) => {
    const m = form.exec(part);
    return m ? [words.replace('$1', () => m[1]!)] : [];
  });
  return `${[...new Set(facts)].join(', ') || `${text.length} characters that the app does not know`} (the text is ${where})`;
}

// The message of an error where it names code and no value.
const aboutCode = (message: string): string | undefined =>
  /^(?:Cannot (?:read|set) properties of (?:undefined|null)(?: \((?:reading|setting) '[\w$]{1,60}'\))?|(?:\(intermediate value\)|[\w$.]){1,120} is not (?:defined|iterable|a function|a constructor))(?=$|[ .])/.exec(message)?.[0];

// SQLite's own words for the kind of its error ("database or disk is full"): the same for all, without a value.
const sqliteSays = (err: unknown): string | undefined => {
  const { code, errstr } = err as { code?: string; errstr?: string };
  return code === 'ERR_SQLITE_ERROR' ? errstr : undefined;
};

// An error of the app itself: what the system said, or its class, its code and where in the code it happened. Any other
// message can hold a value.
export function appError(err: unknown): string {
  if (!(err instanceof Error)) return 'something that is not an Error was thrown';
  const { message, stack = '', code } = err as NodeJS.ErrnoException;
  if ('syscall' in err && /^E[A-Z0-9_]+$/.test(String(code))) return message;
  const said = aboutCode(message) ?? sqliteSays(err);
  const at = stack.indexOf(message); // the frames come after it, and it may hold lines that look like one
  const frames = at < 0 ? [] : stack.slice(at + message.length).split('\n').filter((l) => /^\s+at /.test(l));
  const name = ERROR_CLASS.exec(err.name)?.[0] ?? 'Error';
  return [`${name}${/^(?:[A-Z][A-Z0-9_]{2,40}|-?\d{1,6})$/.test(String(code)) ? ` ${code}` : ''}${said ? `: ${said}` : ''}`, ...frames.slice(0, 4).map((l) => l.trim())].join(' | ');
}

// An uncaught error of the window, as its console says it; null for any other message.
export function windowError(message: string): string | null {
  const [, text] = /^Uncaught (?:\(in promise\) )?(.*)/s.exec(message) ?? [];
  if (text === undefined) return null;
  const said = aboutCode(text.replace(/^\w+: /, '')) ?? /Minified React error #\d+/.exec(text)?.[0];
  return `${ERROR_CLASS.exec(text.split(':')[0]!)?.[0] ?? 'Error'}${said ? `: ${said}` : ''}`;
}

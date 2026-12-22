// One whole sentence out of what a chat or the user wrote: the first that tells something, without its Markdown. Every sentence
// is in the text it came from; only signs of the Markdown, an emoji in front and a colon at its end are gone. Pure.

const READ = 8_000; // of a long text: what tells something stands at its beginning
const READ_BLOCK = 3_000; // and at the beginning of one paragraph
const LONGEST = 600; // whole sentences up to here: in Turkish the news stands at the end. A page cuts by its lines
const ROOM = 60; // a shorter one takes the next along, as people read them together
const LITTLE = 25; // one as short as this also takes the first of the next paragraph or point along

type Block = { kind: 'text' | 'heading'; text: string };

const FENCE = /^\s*(`{3,}|~{3,})/;
const RULE = /^\s*(?:([-*_=])\s*)(?:\1\s*){2,}$/;
const ROW = /^\s*\|.*\|\s*$/;
const TABLE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/; // the line under a table's head
const ITEM = /^\s*(?:[-*+•]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/;

function blocksOf(text: string): Block[] {
  const lines = text.slice(0, READ).replace(/<!--(?:(?!<!--)[\s\S])*?-->|<system-reminder>(?:(?!<system-reminder>)[\s\S])*?<\/system-reminder>/g, '').split(/\r?\n/);
  const out: Block[] = [];
  let open: Block | null = null;
  let fence = '';
  let list = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.replace(/^\s*(?:>\s?)+/, '');
    const mark = FENCE.exec(line)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && !line.replace(FENCE, '').trim()) fence = '';
      continue;
    }
    if (mark) [fence, open] = [mark, null];
    else if (!line.trim() || RULE.test(line)) open = null;
    else if (ROW.test(line) || TABLE.test(line)) open = null;
    else if (line.includes('|') && TABLE.test(lines[i + 1] ?? '')) {
      while (lines[i + 1]?.includes('|')) i++;
      open = null;
    } else if (!open && !list && /^(?: {4}|\t)/.test(line)) continue; // code
    else if (/^\s{0,3}#{1,6}\s/.test(line)) {
      out.push({ kind: 'heading', text: line.replace(/^\s*#+\s+|\s+#+\s*$/g, '') });
      open = null;
    } else if (/^\s*(\*\*|__)[^*_]+\1:?\s*$/.test(line)) {
      out.push({ kind: 'heading', text: line });
      open = null;
    } else if (ITEM.test(line)) {
      out.push((open = { kind: 'text', text: line.replace(ITEM, '') }));
      list = true;
      continue;
    } else if (open) open.text += ` ${line.trim()}`;
    else {
      out.push((open = { kind: 'text', text: line }));
      list = false;
    }
  }
  return out;
}

// The words of a line without its signs. What stands in `code` stays as it is.
export function plain(text: string): string {
  const code: string[] = [];
  return text
    .slice(0, READ_BLOCK)
    .replace(/(?<!`)(`{1,3})(?!`)(.{1,600}?)(?<!`)\1(?!`)/g, (_all, _ticks, inner: string) => `\uE000${code.push(inner.trim()) - 1}\uE001`)
    .replace(/!\[[^[\]]{0,300}\]\([^()]{0,2000}\)|\[\^[^[\]]{1,60}\]|\[Image #?\d*\]/g, '')
    .replace(/\[([^[\]]{1,500})\](?:\([^()\s]{0,2000}(?:\([^()\s]{0,300}\)[^()\s]{0,300}){0,3}(?:\s+"[^"]{0,300}")?\)|\[[^[\]]{0,100}\])/g, '$1')
    .replace(/<((?:https?|mailto):[^>\s]+)>/g, '$1')
    .replace(/<\/?(?:br|b|i|em|strong|code|p|div|span|details|summary|sub|sup|kbd|u|a|li|ul|ol|h[1-6]|command-[a-z]+)(?:\s[^<>]*)?\/?>/gi, ' ')
    .replace(/(\*\*\*|\*\*|~~)(?=\S)(.{1,600}?)(?<=\S)\1/g, '$2')
    .replace(/(?<![\p{L}\p{N}*])\*(?=[^\s*])([^*]{1,600}?)(?<=\S)\*(?![\p{L}\p{N}*])/gu, '$1')
    .replace(/(?<![\p{L}\p{N}_])(__?)(?=[^\s_])((?:(?![\s(]_)[^\n]){1,300}?)(?<=[^\s_])\1(?![\p{L}\p{N}_])/gu, '$2')
    .replace(/\\([\\`*_{}[\]()#+.!|<>~-])/g, '$1')
    .replace(/\uE000(\d+)\uE001/g, (_all, n: string) => code[Number(n)] ?? '')
    .replace(/\s*\((?:commits? )?(?=[a-f]*\d)[0-9a-f]{7,40}(?:(?:, and|,| and| ve) (?=[a-f]*\d)[0-9a-f]{7,40})*\)/g, '')
    .replace(/(?:\s*:)?\s*\(?https?:\/\/[^\s)]+?\)?(?=[.!?]?$|[.!?]\s)/g, '')
    .replace(/[\p{Cc}\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:[\p{Extended_Pictographic}\uFE0F\u200D✓✔✗✘→⇒•–—]|\s)+/u, '');
}

// After these a point ends no sentence, whatever comes next.
const NEVER_LAST = /(?:^|[\s("'“‘«[])(?:e\.g|i\.e|z\. ?b|d\. ?h|u\. ?a|bzw|vs|cf|approx|dr|mr|mrs|ms|prof|st|fig|sec|örn|bkz|sn|doç|av|mad|sf|[a-zçğıöşü])\.$/i;
// After these it does when a capital letter follows.
const MAY_BE_LAST = /(?:^|[\s("'“‘«[])(?:etc|vb|vs|vd|a\.m|p\.m|ca|min|max|inc|ltd|şti|yy|no|nr|\d+)\.$/i;
const END = /(?:\.{3}|[.!?…])+(["'”’»)\]]*)(?=\s|$)/g;

export function sentencesIn(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (const m of text.matchAll(END)) {
    const to = m.index + m[0].length;
    const next = text.slice(to).trimStart();
    if (next) {
      const small = /^\p{Ll}/u.test(next);
      if (small && (m[1] || /…|\.\.\./.test(m[0]))) continue;
      if (m[0][0] === '.' && m[0].length === 1) {
        const before = text.slice(Math.max(from, to - 12), to);
        if (/(?:^|\s)vs\.$/i.test(before) ? small : NEVER_LAST.test(before)) continue;
        if (MAY_BE_LAST.test(before) && (small || /(?:^|\s)(?:no|nr)\.$/i.test(before) ? small || /^\d/.test(next) : /^\d+\.$/.test(text.slice(from, to).trim()))) continue;
      }
    }
    out.push(text.slice(from, to).trim());
    from = to;
  }
  if (text.slice(from).trim()) out.push(text.slice(from).trim());
  return out;
}

const lower = (s: string) => s.replace(/İ/g, 'i').toLowerCase().replace(/[’‘]/g, "'");
const wordsIn = (s: string): string[] => s.match(/[\p{L}\p{N}][\p{L}\p{N}'’./_-]*/gu) ?? [];

// Whole sentences that only say that it heard, agrees or is glad.
const NOTHING =
  /^(?:(?:ok|okay|oh|ah|hi|hello|hey|yes|no|yep|sure|great|perfect|nice|good|excellent|awesome|understood|got it|done|all done|noted|right|thanks|thank you|of course|absolutely|sounds good|looks good|makes sense|will do|on it|agreed|exactly|correct|you're (?:absolutely |completely )?right|good (?:question|point|catch|idea|news)|great (?:question|point|catch|idea|news)|my (?:mistake|bad)|sorry(?: about that| for that)?|tamam(?:dır)?|peki|evet|hayır|anladım|anlaşıldı|oldu|olur|harika|süper|mükemmel|güzel|bitti|hazır|selam|merhaba|teşekkürler|teşekkür ederim|sağ ol|tabii(?: ki)?|elbette|haklısın(?:ız)?|doğru|kesinlikle|iyi (?:soru|fikir|nokta|haber)|güzel (?:soru|fikir)|çok iyi|özür dilerim|kusura bakma(?:yın)?)[\s,!.…:-]*)+$/;
// It says what comes next in the text or in the work, and not yet what there is.
const ANNOUNCES = [
  /^(?:here(?:'s| is| are| comes)|below (?:is|are)|(?:the )?(?:summary|result|results|overview|details|report)(?: is| are)?(?: below| follows?)?[:.]?$|işte |aşağıda|aşağıdaki|özet(?:le)?[:.]?$|sonuç(?:lar)?[:.]?$)/,
  /^(?:(?:ok|okay|now|next|first|then|great|good|perfect|alright|right|so|and),? )*(?:let me|let's|i'll (?:now |first |start|begin|check|look|read|run|take a|go through|have a look|verify|search|see)|i will (?:now |first |start|begin|check|look|read|run|verify|search)|i'm (?:going to|now)|i am (?:going to|now)) /,
  /^(?:(?:tamam|peki|şimdi|önce|ilk olarak|hemen|sonra|ardından),? ){1,3}.*(?:yorum|yoruz|acağım|eceğim|ayım|eyim|alım|elim)[.!:…]*$/,
  /^.{0,60}(?:bakıyorum|okuyorum|inceliyorum|başlıyorum|kontrol ediyorum|arıyorum)[.!:…]*$/,
];
const ASKS_FIRST = /^(?:what|how|why|where|which|ne|neler|nasıl|neden|niye|nerede)(?:\s|$)/;

function tells(sentence: string): boolean {
  const s = lower(sentence.length > 300 ? `${sentence.slice(0, 300)}…` : sentence).trim();
  const words = wordsIn(s);
  if (words.length < 2 || words.join('').length < 8 || NOTHING.test(s) || ANNOUNCES.some((r) => r.test(s))) return false;
  return !sentence.endsWith(':') || (words.length >= 4 && !ASKS_FIRST.test(s));
}

// Not longer than this, and never cut inside a word.
export function short(text: string, longest = LONGEST): string {
  if (text.length <= longest) return text;
  const head = text.slice(0, longest);
  const end = /\s/.test(text[longest]!) ? longest : head.search(/\s\S*$/);
  return `${(end > longest / 3 ? head.slice(0, end) : head.replace(/[\uD800-\uDBFF]$/, '')).replace(/[\s,;:–—-]+$/, '')}…`;
}

export interface Found {
  text: string;
  tells: boolean; // false: there was nothing better than "Understood.", "Let me look." or one word
}

// Null: no sentence in it, as in a text that is only code or a table. headings: of an order, whose title names it.
export function sentenceOf(text: string, headings = false): Found | null {
  const blocks = blocksOf(text).map((b) => ({ ...b, sentences: sentencesIn(plain(b.text)).filter((s) => /[\p{L}\p{N}]/u.test(s)) }));
  const done = (s: string) => short(s.replace(/\s*[:：]$/, ''));
  for (const kinds of headings ? [['text', 'heading']] : [['text'], ['heading']]) {
    for (const b of blocks) {
      if (!kinds.includes(b.kind)) continue;
      const i = b.sentences.findIndex((s) => tells(s) && (b.kind === 'text' || headings || wordsIn(s).length >= 4));
      if (i < 0) continue;
      let out = b.sentences[i]!;
      for (let n = i + 1; n < b.sentences.length && out.length < (headings ? LITTLE : ROOM) && !out.endsWith(':') && out.length + b.sentences[n]!.length < LONGEST && tells(b.sentences[n]!); n++) out += ` ${b.sentences[n]}`;
      out = done(out);
      const next = out.length < LITTLE && !headings && b.kind === 'text' ? blocks.slice(blocks.indexOf(b) + 1).find((x) => x.kind === 'text')?.sentences[0] : undefined;
      return { text: next && tells(next) && next.length < LONGEST / 2 ? `${out}${/[.!?…]$/.test(out) ? '' : '.'} ${done(next)}` : out, tells: true };
    }
  }
  const first = blocks.find((b) => b.kind === 'text' && b.sentences.length)?.sentences[0];
  return first ? { text: done(first), tells: false } : null;
}

const PATH = String.raw`(?:file:\/\/)?(?:~|\.{1,2})?\/?(?:[^\s/'"\`,;:()]+\/)+[^\s/'"\`,;:()]*`;
const PATH_FIRST = new RegExp(String.raw`^\s*(["'\`]?)@?(${PATH}|[\w.-]+\.[a-z]{1,5})\1(?=[\s:,;–—-]|$)[ \t]*([:,;–—-]?)(\s*)`, 'i');
const LONG_PATH = new RegExp(String.raw`(?<![\w/.:])@?((?:~|\.{1,2})?\/(?:[^\s/'"\`,;:()]+\/)+[^\s/'"\`,;:()]*)`, 'g');

// An order in one sentence. The file that stands in front of it goes when a sentence of its own follows; when the words go on
// from it ("START.md dosyasını oku"), only its folders do.
export function orderOf(order: string): Found | null {
  let text = order.replace(/\[Pasted text[^\]]*\]/g, '').trimStart().replace(/^\/[a-z][\w:-]*(?=\s|$)\s*/i, '');
  for (let m = PATH_FIRST.exec(text); m; m = PATH_FIRST.exec(text)) {
    const rest = text.slice(m[0].length);
    if (!sentenceOf(rest, true)?.tells || !(m[3] || m[4]!.includes('\n') || /^["'“(]?\p{Lu}/u.test(rest))) break;
    text = rest;
  }
  return sentenceOf(text.replace(LONG_PATH, (all, path: string) => path.split('/').filter(Boolean).at(-1) ?? all), true);
}

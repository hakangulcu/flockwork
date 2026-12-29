// One whole sentence out of what a chat or the user wrote: the first that tells something, without its Markdown. Every sentence
// is in the text it came from; only signs of the Markdown, an emoji in front and a colon at its end are gone. Pure.

const READ = 8_000; // of a long text: what tells something stands at its beginning
const READ_BLOCK = 3_000; // and at the beginning of one paragraph
const LONGEST = 600; // whole sentences up to here: in Turkish the news stands at the end. A page cuts by its lines
const ROOM = 60; // a shorter one takes the next along, as people read them together
const LITTLE = 25; // one as short as this also takes the first of the next paragraph or point along

// under: the title or the words with a colon that it stands below, item: as a point of a list.
interface Block {
  kind: 'text' | 'heading' | 'quote';
  text: string;
  item?: true;
  under?: Block;
  says?: true; // a title that says what came out
}

const FENCE = /^\s*(`{3,}|~{3,})/;
const RULE = /^\s*(?:([-*_=])\s*)(?:\1\s*){2,}$/;
const ROW = /^\s*\|.*\|\s*$/;
const TABLE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/; // the line under a table's head
const ITEM = /^(\s*)(?:[-*+•]|\d{1,3}[.)])\s+(?:\[[xX]\]\s+)?/;
const OPEN_ITEM = /^\s*(?:(?:[-*+•]|\d{1,3}[.)])\s+)?(?:\[ ?\]|[☐⬜])\s*/u; // a point that is not done says nothing about what is
const COLON = /[:：]\s*[*_]*\s*$/;

function blocksOf(text: string, read = READ): Block[] {
  const lines = text.slice(0, read).replace(/<!--(?:(?!<!--)[\s\S])*?-->|<system-reminder>(?:(?!<system-reminder>)[\s\S])*?<\/system-reminder>/g, '').split(/\r?\n/);
  const out: Block[] = [];
  let open: Block | null = null;
  let fence = '';
  let list = false;
  let title: Block | undefined;
  let intro: Block | undefined; // the paragraph before a list
  let points: { indent: number; block: Block }[] = []; // the point that this one stands in, and those around it
  for (let i = 0; i < lines.length; i++) {
    const quote = /^\s*(?:>\s?)+/.exec(lines[i]!)?.[0] ?? '';
    const line = lines[i]!.slice(quote.length);
    const mark = FENCE.exec(line)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && !line.replace(FENCE, '').trim()) fence = '';
      continue;
    }
    if (mark) [fence, open] = [mark, null];
    else if (!line.trim() || RULE.test(line)) open = null;
    else if (quote) {
      if (open?.kind === 'quote') open.text += ` ${line.trim()}`;
      else out.push((open = { kind: 'quote', text: line.replace(/^\s*#+\s+/, '') }));
    } else if (ROW.test(line) || TABLE.test(line)) open = null;
    else if (line.includes('|') && TABLE.test(lines[i + 1] ?? '')) {
      while (lines[i + 1]?.includes('|')) i++;
      open = null;
    } else if (!open && !list && /^(?: {4}|\t)/.test(line)) continue; // code
    else if (/^\s{0,3}#{1,6}\s/.test(line) || /^\s*(\*\*|__)[^*_]+\1:?\s*$/.test(line)) {
      out.push((title = { kind: 'heading', text: line.replace(/^\s*#+\s+|\s+#+\s*$/g, ''), ...(titleSays(line) ? { says: true } : {}) }));
      [open, intro, list, points] = [null, undefined, false, []];
    } else if (OPEN_ITEM.test(line)) {
      open = { kind: 'text', text: '' }; // with the lines that go on from it
      list = true;
    } else if (ITEM.test(line)) {
      const indent = ITEM.exec(line)![1]!.length;
      points = points.filter((x) => x.indent < indent);
      const around = points.findLast((x) => COLON.test(x.block.text))?.block;
      const under = around ?? intro ?? title;
      out.push((open = { kind: 'text', text: line.replace(ITEM, ''), item: true, ...(under ? { under } : {}) }));
      points.push({ indent, block: open });
      list = true;
    } else if (open && open.kind !== 'quote') open.text += ` ${line.trim()}`;
    else {
      out.push((open = { kind: 'text', text: line, ...(title ? { under: title } : {}) }));
      intro = open;
      [list, points] = [false, []];
    }
    if (open && open === intro && !COLON.test(open.text) && !lines[i + 1]?.trim()) intro = undefined; // it introduces nothing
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
    .replace(/~~(?=\S).{1,600}?(?<=\S)~~/g, '') // struck out: it does not hold any more
    .replace(/(\*\*\*|\*\*)(?=\S)(.{1,600}?)(?<=\S)\1/g, '$2')
    .replace(/(?<![\p{L}\p{N}*])\*(?=[^\s*])([^*]{1,600}?)(?<=\S)\*(?![\p{L}\p{N}*])/gu, '$1')
    .replace(/(?<![\p{L}\p{N}_])(__?)(?=[^\s_])((?:(?![\s(]_)[^\n]){1,300}?)(?<=[^\s_])\1(?![\p{L}\p{N}_])/gu, '$2')
    .replace(/\\([\\`*_{}[\]()#+.!|<>~-])/g, '$1')
    .replace(/\uE000(\d+)\uE001/g, (_all, n: string) => code[Number(n)] ?? '')
    .replace(/\s*\((?:commits? )?(?=[a-f]*\d)[0-9a-f]{7,40}(?:(?:, and|,| and| ve) (?=[a-f]*\d)[0-9a-f]{7,40})*\)/g, '')
    .replace(/(?:\s*:)?\s*\(?https?:\/\/[^\s)]+?\)?(?=[.!?]?$|[.!?]\s)/g, '')
    .replace(/[\p{Cc}\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:(?![❌❎✖⚠⛔🚫🛑🔴🟥👎])[\p{Extended_Pictographic}\uFE0F\u200D✓✔→⇒•–—]|\s)+/u, ''); // a sign that it went wrong stays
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
const unsigned = (s: string) => s.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]+/gu, '').trim();
const wordsIn = (s: string): string[] => s.match(/[\p{L}\p{N}][\p{L}\p{N}'’./_-]*/gu) ?? [];

// Whole sentences that only say that it heard, agrees or is glad.
const NOTHING =
  /^(?:(?:ok|okay|oh|ah|hi|hello|hey|sure|great|perfect|nice|good|excellent|awesome|understood|got it|noted|right|thanks|thank you|of course|absolutely|sounds good|looks good|makes sense|will do|on it|agreed|exactly|correct|you're (?:absolutely |completely )?right|good (?:question|point|catch|idea|news)|great (?:question|point|catch|idea|news)|my (?:mistake|bad)|sorry(?: about that| for that)?|tamam(?:dır)?|peki|anladım|anlaşıldı|harika|süper|mükemmel|güzel|selam|merhaba|teşekkürler|teşekkür ederim|sağ ol|tabii(?: ki)?|elbette|haklısın(?:ız)?|doğru|kesinlikle|iyi (?:soru|fikir|nokta|haber)|güzel (?:soru|fikir)|çok iyi|özür dilerim|kusura bakma(?:yın)?)[\s,!.…:-]*)+$/;
// What a review comes to, in one word.
const JUDGED = String.raw`approved?|lgtm|rejected?|onay(?:l[ıi]|land[ıi]|lanmad[ıi]|l[ıi]yorum|lam[ıi]yorum)?|reddedildi|reddediyorum|kabul|uygun`;
// Short, and still the answer itself: yes or no, done or not.
const VERDICT = new RegExp(
  String.raw`^(?:(?:${JUDGED}|pass|passed|fail|no|nope|yes|yep|yeah|not yet|never|none|nothing|failed|fails|failing|broken|blocked|red|green|done|all done|fixed|finished|ready|merged|pushed|impossible|unfortunately|evet|hayır|yok|var|değil|henüz|daha değil|olmadı|olmaz|olmuyor|oldu|olur|bitti|bitmedi|tamamlandı|hazır|başarısız|bozuk|kırık|yapamadım|maalesef|hiçbiri|kırmızı|yeşil)[\s,!.…:-]*)+$`,
);
// One word that is a whole sentence: "Birleştirildi.", "Yapılamadı.", "Çalışmıyor."
const TURKISH_VERB = /^\p{L}{3,}(?:[dt][ıiuü](?:k|m|lar|ler)?|[ıiuü]yor(?:um|uz|lar)?|m[ae]z|m[ıiuü]ş)[.!…]*$/u;
// It says what comes next in the text or in the work, and not yet what there is.
const ANNOUNCES = [
  /^(?:here(?:'s| is| are| comes)|below (?:is|are)|(?:the )?(?:summary|result|results|overview|details|report)(?: is| are)?(?: below| follows?)?[:.]?$|işte |aşağıda|aşağıdaki|özet(?:le)?[:.]?$|sonuç(?:lar)?[:.]?$)/,
  /^(?:(?:ok|okay|now|next|first|then|great|good|perfect|alright|right|so|and),? )*(?:let me|let's|i'll (?:now |first |start|begin|check|look|read|run|take a|go through|have a look|verify|search|see)|i will (?:now |first |start|begin|check|look|read|run|verify|search)|i'm (?:going to|now)|i am (?:going to|now)) /,
  /^(?:(?:tamam|peki|şimdi|önce|ilk olarak|hemen|sonra|ardından),? ){1,3}.*(?:yorum|yoruz|acağım|eceğim|ayım|eyim|alım|elim)[.!:…]*$/,
  /^.{0,60}(?:bakıyorum|okuyorum|inceliyorum|başlıyorum|kontrol ediyorum|arıyorum)[.!:…]*$/,
];
const ASKS_FIRST = /^(?:what|how|why|where|which|ne|neler|nasıl|neden|niye|nerede)(?:\s|$)/;

// What only names the answer, before it: "Verdict: approve".
export const LABEL = /^(?:answer|result|summary|report|findings|conclusion|(?:final |overall )?verdict|outcome|cevap|sonuç|özet|rapor|karar)\s*[.:](?:\s+|$)/iu;
const VERDICT_LABEL = /^(?:(?:final |overall )?verdict|karar)(?:\s*[.:–—]|\s+-)\s*\S/iu;
const JUDGES = new RegExp(String.raw`^(?:${JUDGED}|(?:not|not yet|conditionally) approved|request(?:ing)? changes|changes (?:requested|required)|needs (?:changes|work)|onay (?:var|yok|verildi|verilmedi)|kabul (?:edildi|edilmedi)|uygun değil|değişiklik (?:gerekli|gerekiyor|istiyorum))(?=\s*(?:$|[.,:;!…(–—]|-\s|(?:with|but|once|after|if|pending|provided|subject|ama|ancak|fakat|şart[ıi]yla|koşuluyla)(?!\p{L})))`, 'u');
const ONLY_ENDED = /^(?:yes|no|done|blocked|failed|passed|evet|hay[ıi]r|bitti|engellendi|başar[ıi]s[ıi]z|geçti)\s*:?$/u;

// Does a title say what came out, and not only what stands below it? A verdict does. So does one in bold without "#" that is a
// whole sentence, has words behind a LABEL, or is only the answer itself: "Blocked".
export function titleSays(row: string): boolean {
  const said = plain(row.replace(/^\s*#+\s+|\s+#+\s*$/g, ''));
  const words = said.replace(LABEL, '');
  if (!words) return false;
  if (VERDICT_LABEL.test(said) || JUDGES.test(unsigned(lower(words)))) return true;
  return !/^\s*#/.test(row) && (words !== said || /[.?!]$/.test(said) || ONLY_ENDED.test(lower(said)));
}

type Kind = 'tells' | 'verdict' | 'word' | 'heard' | 'announces';

function kindOf(sentence: string): Kind {
  const s = unsigned(lower(sentence.length > 300 ? `${sentence.slice(0, 300)}…` : sentence));
  const words = wordsIn(s);
  if (VERDICT.test(s) && !sentence.endsWith(':')) return 'verdict';
  if (NOTHING.test(s)) return 'heard';
  if (ANNOUNCES.some((r) => r.test(s)) || (sentence.endsWith(':') && (words.length < 4 || ASKS_FIRST.test(s)))) return 'announces';
  return words.length > 1 ? 'tells' : TURKISH_VERB.test(s) ? 'verdict' : 'word';
}
const tells = (sentence: string): boolean => ['tells', 'verdict'].includes(kindOf(sentence));

// Titles that say no more of what stands below than that it is there.
const PLAIN_TITLE = /^(?:(?:the )?(?:summary|short summary|results?|report|overview|details|status|update|answer|findings?|changes|notes?|tests?)|tl;?dr|özet|kısa özet|sonuç(?:lar)?|rapor|durum|ayrıntılar|detaylar|cevap|yanıt|bulgular|değişiklikler|notlar|testler)[\s:.!]*$/;
// Over a paragraph only a title that turns its meaning is kept.
const TURNS = /\b(?:not|no|never|un\w+|open|fail\w*|todo|to do|missing|remain\w*|left|next|plans?|planned|problems?|risks?|questions?|assum\w*|before|old|wrong|broken|errors?|bugs?|could|should|would|might|ideas?|options?|suggest\w*|propos\w*|if|example|until)\b|n't|değil|kalan|eksik|açık|yapılma|olma[dyz]|bitme|başarısız|sorun|sonraki|sırada|önce|hata|plan|soru|öner|fikir|seçenek|risk|örnek|eski|yanlış|bozuk|varsay/;

// What it stands under goes in front where the words alone would say something else: "Not done: The search".
function withLead(b: Block, sentence: string): string {
  const lead = b.under ? plain(b.under.text).replace(/\s*[:：.]*$/, '') : '';
  if (!lead || PLAIN_TITLE.test(lower(lead)) || (!b.item && !TURNS.test(lower(lead)))) return sentence;
  const last = sentencesIn(lead).at(-1)!; // a paragraph can end with the words that introduce the list
  return `${last}: ${sentence}`;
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
  // tells: it says something by itself. verdict: "No.", "Done." and the like, the whole answer. word: one other word.
  // heard: no more than "Understood.". announces: "Let me look."
  kind: Kind;
}

// A title that says what came out, before any text that tells something, is itself the first text. Not a question, and not one
// that its list goes on from: "Failed: The filter".
function verdictFirst(blocks: (Block & { sentences: string[] })[]): void {
  const first = blocks.findIndex((b) => b.kind === 'text' && b.sentences.some(tells));
  const title = blocks.slice(0, first < 0 ? undefined : first).find((b) => b.says && b.sentences.length && !/[?？]$/.test(b.sentences.at(-1)!));
  if (!title) return;
  const goesOn = title.sentences.length === 1 && (COLON.test(title.text) || ONLY_ENDED.test(lower(title.sentences[0]!)));
  if (goesOn && blocks[first]?.item && blocks[first].under === title) return;
  title.kind = 'text';
  title.sentences.push(title.sentences.pop()!.replace(COLON, ''));
}

// Null: no sentence in it, as in a text that is only code or a table. headings: of an order, whose title names it.
export function sentenceOf(text: string, headings = false): Found | null {
  const blocks = blocksOf(text).map((b) => Object.assign(b, { sentences: sentencesIn(plain(b.text)).filter((s) => /[\p{L}\p{N}]/u.test(s)) }));
  if (!headings) verdictFirst(blocks);
  const done = (s: string) => short(s.replace(/\s*[:：]$/, ''));
  const texts = blocks.filter((b) => b.kind === 'text' && b.sentences.length);
  const titles = blocks.filter((b) => b.kind === 'heading');
  for (const list of headings ? [blocks.filter((b) => b.kind !== 'quote')] : [texts, titles]) {
    for (const b of list) {
      const i = b.sentences.findIndex((s) => (headings ? kindOf(s) === 'tells' : tells(s)) && (b.kind === 'text' || headings || wordsIn(s).length >= 4));
      if (i < 0) continue;
      let out = b.sentences[i]!;
      let n = i + 1;
      for (; n < b.sentences.length && out.length < (headings ? LITTLE : ROOM) && !out.endsWith(':') && out.length + b.sentences[n]!.length < LONGEST && tells(b.sentences[n]!); n++) out += ` ${b.sentences[n]}`;
      const next = out.length < LITTLE && !headings && b.kind === 'text' && !out.endsWith(':') ? texts[texts.indexOf(b) + 1] : undefined;
      if (headings) return { text: done(out), kind: 'tells' };
      const more = next && tells(next.sentences[0]!) && next.sentences[0]!.length < LONGEST / 2 ? ` ${next.under === b ? done(next.sentences[0]!) : withLead(next, done(next.sentences[0]!))}` : '';
      const all = n - i === 1 && !more ? kindOf(out) : 'tells';
      return { text: short(`${withLead(b, done(out))}${more && !/[.!?…]$/.test(out) ? '.' : ''}${more}`), kind: b.under && all === 'verdict' ? 'tells' : all };
    }
  }
  const [first] = texts;
  if (first) return { text: done(first.sentences[0]!), kind: kindOf(first.sentences[0]!) };
  // What it quotes is not its own: only when there is nothing else.
  const quoted = titles.length ? undefined : blocks.find((b) => b.kind === 'quote' && b.sentences.length)?.sentences[0];
  return quoted ? { text: done(quoted), kind: kindOf(quoted) } : null;
}

const PATH = String.raw`(?:file:\/\/)?(?:~|\.{1,2})?\/?(?:[^\s/'"\`,;:()]+\/)+[^\s/'"\`,;:()]*`;
const PATH_FIRST = new RegExp(String.raw`^\s*(["'\`]?)@?(${PATH}|[\w.-]+\.[a-z]{1,5})\1(?=[\s:,;–—-]|$)[ \t]*([:,;–—-]?)(\s*)`, 'i');
const LONG_PATH = new RegExp(String.raw`(?<![\w/.:])@?((?:~|\.{1,2})?\/(?:[^\s/'"\`,;:()]+\/)+[^\s/'"\`,;:()]*)`, 'g');

// An order in one sentence. The file that stands in front of it goes when a sentence of its own follows; when the words go on
// from it ("START.md dosyasını oku"), only its folders do.
export function orderOf(order: string): Found | null {
  let text = order.slice(0, READ).replace(/\[Pasted text[^\]]*\]/g, '').trimStart().replace(/^\/[a-z][\w:-]*(?=\s|$)\s*/i, '');
  for (let m = PATH_FIRST.exec(text), n = 0; m && n < 5; m = PATH_FIRST.exec(text), n++) {
    const rest = text.slice(m[0].length);
    if (sentenceOf(rest.slice(0, 1_000), true)?.kind !== 'tells' || !(m[3] || m[4]!.includes('\n') || /^["'“(]?\p{Lu}/u.test(rest))) break;
    text = rest;
  }
  return sentenceOf(text.replace(LONG_PATH, (all, path: string) => path.split('/').filter(Boolean).at(-1) ?? all), true);
}

/* ---------- a question at the end ---------- */

// The same as a question in words. In what it quotes they ask nothing.
const WAITS_FOR_WORD =
  /(?<!\b(?:not|no longer|never|was|were|without) |n't )\bwaiting for your (?:yes|word|answer|decision|choice|approval|go-ahead)\b|\bi(?:'ll| will)? wait for your (?:yes|word|answer|decision|choice|approval|go-ahead)\b|söylersen(?:iz)? başlarım(?![\p{L}])/u;
// The chat itself waits for him, or for what he does: "I am waiting for you", "kontrol etmeni bekliyorum". Of the Turkish words for
// what he does some are also somebody: "uzmanı".
const WAITS_FOR_HIM =
  /(?:(?<!\b(?:while|when|if|until|as|where) )\bi(?: am|'m)(?: still| now)? |^(?:still |now )?)waiting for (?:you|your (?:next )?(?:instructions?|orders?))(?![\p{L}'])|(?<!\b(?:while|when|if|until|as|where) )\bi(?:'ll| will)? wait for (?:you|your (?:next )?(?:instructions?|orders?))(?![\p{L}'])|(?<!\p{L})(?:seni|sizi|(?!(?:uzman|zaman|eleman|yönetmen|öğretmen|danışman|çevirmen|liman|roman)[ıi] )\p{L}{2,}m[ae]n[ıi](?:z[ıi])?) bekliyorum(?!\p{L})/u;
// "Kararını" is "your decision" and "his decision": in front of the second stands whose it is ("tasarımcının son kararını").
const BEKLIYORUM = /(?:([\p{L}']+) )?(?:(?:son|ilk|nihai|kesin) )?(?:(?:onay|karar)(?:lar)?ını|cevabını|yanıtını|seçim(?:ler)?ini)(z[ıi])? bekliyorum(?![\p{L}])/u;
const OF_ANOTHER = /^(?!(?:senin|sizin|için|yarın|bugün|dün|bütün|yayın|ürün)$)(?:ci|.*[ıiuü]n)$/u;
function waitsForWord(sentence: string): boolean {
  if (WAITS_FOR_WORD.test(sentence) || WAITS_FOR_HIM.test(sentence)) return true;
  const m = BEKLIYORUM.exec(sentence);
  return !!m && (!!m[2] || !OF_ANOTHER.test(m[1] ?? ''));
}
// Words before a colon that say which questions somebody looks into, or what a text asks: what comes behind it is not asked of the
// user. Not his own or the chat's ("I", "you"), and in doubt it is a question: also when what comes speaks to him.
const SOME = String.raw`(?: (?:the|these|those|some|both|several|one|two|three|four|five|six|\d+|open|other|following|main|remaining|last))* questions?\b`;
// "checks" and "answers" are also things, so only behind who does it.
const OTHERS = new RegExp(
  String.raw`(?:(?<!\bthe )\basks(?:${SOME})?|(?:\blooks (?:at|into)|\bexamines|\binvestigates|\b(?:is|are) about|\b(?:it|he|she|who|that|this|agent|chat|review|reviewer|brief|report|text|page|document) (?:checks|answers))${SOME})(?:(?<=questions?)[^,;]*)?$|(?:bak|araştır|incel|sor|yanıtl|cevapl|kontrol ed)[ıiuü]yor(?:lar)?$`,
  'u',
);
const NOT_OTHERS = /^(?:(?:the|a|an|one|two|another|last|next|open|only|final) )*questions?\b|\b(?:i|we|my|our|me|us|you|your)\b|(?<!\p{L})(?:sana|size|senden|sizden|bir sorum)(?!\p{L})/u;
const TO_HIM = /\b(?:shall|should|may|can) (?:i|we)\b|\byou\b|(?<!\p{L})(?:m[ıiuü]s[ıiuü]n(?:[ıiuü]z)?|\p{L}+[ae]y[ıi]m m[ıi]|\p{L}+[ae]l[ıi]m m[ıi]|sence|sizce)(?!\p{L})/u;
const asksOthers = (before: string): boolean => OTHERS.test(before) && !NOT_OTHERS.test(before);
const FILE_LINK = /^[*_\s]*\[[^[\]]+\]\((?!https?:)[^()\s]+\)/;
const QUOTED = /"[^"]*"|“[^”]*”|«[^»]*»|(?<!\p{L})['‘][^'’]*['’](?!\p{L})/gu;

const READ_END = 8_000; // of a long text: a question at its end stands there
const QUOTE_SIGN = /^\s*(?:>\s?)+/;

// The end of a text from the beginning of a line, and inside the code block that it stands in.
function endOf(text: string): string {
  if (text.length <= READ_END) return text;
  const from = text.indexOf('\n', text.length - READ_END) + 1 || text.length - READ_END;
  let fence = '';
  for (const line of text.slice(0, from).split('\n')) {
    const bare = line.replace(QUOTE_SIGN, '');
    const mark = FENCE.exec(bare)?.[1];
    if (mark && !fence) fence = mark;
    else if (mark && mark[0] === fence[0] && mark.length >= fence.length && !bare.replace(FENCE, '').trim()) fence = '';
  }
  return `${fence && `${fence}\n`}${text.slice(from)}`;
}

// The last sentence, whole, when a text ends with a question or says that it waits for the user's word. What stands behind it
// and is no sentence of its own does not count: code, tables, quotes and lists of files. Nor does a list that it stands right
// above: one chooses from it. A title over a list or a table asks nobody.
export function askedAtEnd(text: string): string | null {
  const end = endOf(text).trimEnd();
  const blocks = blocksOf(end, Infinity).filter((b) => /[\p{L}\p{N}]/u.test(b.text) && !(b.item && (FILE_LINK.test(b.text) || PATH_FIRST.test(plain(b.text)))));
  const last = blocks.findLast((b) => b.kind !== 'quote');
  if (!last) return null;
  const own = asksIn(last);
  if (own) return last.kind === 'heading' && !end.endsWith(last.text.trim()) ? null : own;
  const above = last.item ? blocks[blocks.findLastIndex((b) => !b.item)] : undefined;
  return above?.kind === 'text' ? asksIn(above) : null;
}

function asksIn({ text, item, under }: Block): string | null {
  const all = sentencesIn(plain(text.slice(-READ_BLOCK))).flatMap((s) => s.split(/(?<=[。！？])/)).filter((s) => /[\p{L}\p{N}]/u.test(s));
  const sentence = all.at(-1)?.trim();
  if (!sentence) return null;
  // One that stands in quotation marks or in `code` is somebody else's.
  const asks = /[?？][)\]]*$/.test(sentence) && !/[?？]`+[^\p{L}\p{N}]*$/u.test(text);
  if (!asks) return waitsForWord(lower(sentence).replace(QUOTED, '')) ? short(sentence) : null;
  // The colon stands in it, in front of the questions before it, or over the list.
  const from = all.findLastIndex((s, i) => i === 0 || !/[?？][)\]]*$/.test(all[i - 1]!));
  const [, inFront] = /^(.*?):\s/.exec(lower(all[from]!)) ?? [];
  const over = item && under && COLON.test(under.text) ? sentencesIn(plain(under.text)).at(-1)!.replace(COLON, '') : undefined;
  const behind = lower(sentence).replace(from === all.length - 1 && inFront !== undefined ? `${inFront}:` : '', '');
  return [inFront, over && lower(over)].some((x) => x && asksOthers(x)) && !TO_HIM.test(behind) ? null : short(sentence);
}

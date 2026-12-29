import { describe, expect, it } from 'vitest';
import { askedAtEnd, orderOf, sentenceOf, sentencesIn, short } from './sentence.js';

// Invented answers in the shapes that real ones have: [what it is, the answer, the sentence]. null: it holds none. With a
// `~` in front the sentence is only the best there is and tells nothing.
const ANSWERS: [string, string, string | null][] = [
  ['one sentence', 'All 14 pages have the new names.', 'All 14 pages have the new names.'],
  ['two sentences', 'The export to CSV works again. The comma in the price broke it.', 'The export to CSV works again. The comma in the price broke it.'],
  ['a long one alone', 'The export to CSV works again, also for the shops that write prices with a comma. I added a test.', 'The export to CSV works again, also for the shops that write prices with a comma.'],
  ['a short one takes the next along', 'It is fixed. The date was read as text.', 'It is fixed. The date was read as text.'],
  ['a short one alone', 'The tests pass.', 'The tests pass.'],
  ['a short one, then points', 'The PR is open: https://example.test/shop/pull/4\n\n- **Tests:** all 61 pass. No conflict.\n- **Merge:** yours', 'The PR is open. Tests: all 61 pass.'],
  ['an agreeing word first', "You're right. The second refund was rounded twice.", 'The second refund was rounded twice.'],
  ['a glad word first', 'Perfect! All three shops now send one order number.', 'All three shops now send one order number.'],
  ['several of them', 'Great, thanks! Understood. The invoice page loads in half the time.', 'The invoice page loads in half the time.'],
  ['only one word', 'Understood.', '~Understood.'],
  ['only one word, Turkish', 'Tamam.', '~Tamam.'],
  ['a report with a title', '# Report\n\n## Summary\n\nThe import is twice as fast as before. Memory stays the same.\n\n## Details\n\n- `parse.ts`: reads in parts', 'The import is twice as fast as before. Memory stays the same.'],
  ['a title in bold', '**Result**\n\nThe login works on both sites.', 'The login works on both sites.'],
  ['a title that tells it, then a table', '## All 14 checks pass on the new branch\n\n| check | result |\n|---|---|\n| lint | ok |', 'All 14 checks pass on the new branch'],
  ['an intro, then a list', 'Here is what I did:\n\n- Renamed the 14 pages and their links\n- Removed the old menu', 'Here is what I did: Renamed the 14 pages and their links'],
  ['a list with an intro that tells it', 'Two of the five shops still fail:\n1. Bakery\n2. Books', 'Two of the five shops still fail'],
  ['a heading word with a colon', 'What changed:\n- **Cart**: the total counts the discount once', 'What changed: Cart: the total counts the discount once'],
  ['only a list', '1. The form keeps what was typed.\n2. The button says what it does.', 'The form keeps what was typed.'],
  ['a list of tasks', '- [x] The price list is sorted by name\n- [ ] Search', 'The price list is sorted by name'],
  ['code first', '```ts\nconst a = 1; // The answer is one.\n```\n\nThis line sets the number of shops.', 'This line sets the number of shops.'],
  ['code inside a longer fence', '````md\n```\nNot this sentence at all.\n```\nNor is it this one here.\n````\nThe template has a new example.', 'The template has a new example.'],
  ['only code', '```\nnpm run build\n```', null],
  ['code that never ends', '```\nnpm run build. It takes a while.', null],
  ['only a table', '| shop | rows |\n|---|---|\n| Bakery | 214 |', null],
  ['a table without edges', 'shop | rows\n--- | ---\nBakery | 214\n\nThe bakery has most of the rows.', 'The bakery has most of the rows.'],
  ['a quote', '> The parcel is on its way to you.', 'The parcel is on its way to you.'],
  ['a link', 'The page is on [the test site](https://example.test/a_(b)?x=1.2) since noon.', 'The page is on the test site since noon.'],
  ['a bare address', 'You can see it at https://example.test/shop.html?page=2.1 now. Reload it once.', 'You can see it at https://example.test/shop.html?page=2.1 now.'],
  ['bold, code and italic', '**Three** of the *five* `price_*` fields are __new__.', 'Three of the five price_* fields are new.'],
  ['underscores and stars that are none', 'The field order_id is 2 * 3 * 4 long and snake_case_name stays.', 'The field order_id is 2 * 3 * 4 long and snake_case_name stays.'],
  ['a sign in front', '✅ Both branches are merged and the tests pass.', 'Both branches are merged and the tests pass.'],
  ['a question', 'Which of the two texts do you want? I can also mix them.', 'Which of the two texts do you want? I can also mix them.'],
  ['an error', 'I could not push: the remote refused the branch. Your login has ended.', 'I could not push: the remote refused the branch. Your login has ended.'],
  ['a commit in brackets', 'The branch is merged (`06d253d`) and all 24 tests pass on it (24ae9a2, 578ff3d).', 'The branch is merged and all 24 tests pass on it.'],
  ['an address at the end', 'The pull request is open and the tests pass: https://example.test/shop/pull/5. I did not merge it.', 'The pull request is open and the tests pass. I did not merge it.'],
  ['an announcement behind it', 'The price list is sorted by name. Now let me look at the menu.', 'The price list is sorted by name.'],
  ['a sentence over two lines', 'The first run took nine minutes,\nthe second one took two.\n\nMore below.', 'The first run took nine minutes, the second one took two.'],
  ['only an announcement', 'Let me check the price file.', '~Let me check the price file.'],
  ['an announcement, then a finding', 'Now let me look at the totals. The discount is counted twice in `cart.ts`.', 'The discount is counted twice in cart.ts.'],
  ['Turkish', 'Üç dalın hepsi bitti ve incelendi. Sırada birleştirme var.', 'Üç dalın hepsi bitti ve incelendi. Sırada birleştirme var.'],
  ['Turkish, agreeing first', 'Haklısın, özür dilerim. İkinci iade iki kez yuvarlanıyordu.', 'İkinci iade iki kez yuvarlanıyordu.'],
  ['Turkish with a counted thing', "Testler 3. adımda duruyor, 14. satırda hata var. Düzeltiyorum.", 'Testler 3. adımda duruyor, 14. satırda hata var. Düzeltiyorum.'],
  ['a Turkish announcement', 'Şimdi fiyat dosyasını kontrol ediyorum. İndirim iki kez sayılıyor.', 'İndirim iki kez sayılıyor.'],
  ['a Turkish intro', 'İşte özet:\n- Sepet toplamı artık doğru\n- Menü sadeleşti', 'İşte özet: Sepet toplamı artık doğru'],
  ['no, and why', 'No. The branch still has a conflict in the price list, so I left it alone.', 'No. The branch still has a conflict in the price list, so I left it alone.'],
  ['only no, Turkish', 'Olmadı.', 'Olmadı.'],
  ['a quote of the user, then the answer', '> Can you delete the old menu?\n\nThe old menu is still used by two shops, so I kept it.', 'The old menu is still used by two shops, so I kept it.'],
  ['a quote after an agreeing word', 'Understood.\n\n> The old menu is gone from all shops.', '~Understood.'],
  ['a title that says the list is not done', '**Not done:**\n- The filter for the price list\n- The search', 'Not done: The filter for the price list'],
  ['a title over a paragraph that is not done', '## Still open\n\nThe filter for the price list and the search in it.', 'Still open: The filter for the price list and the search in it.'],
  ['an intro that says the list failed', 'Here is what I could not repair:\n1. The filter for the price list', 'Here is what I could not repair: The filter for the price list'],
  ['a point that says so of the ones below it', '- Failed:\n  - The filter for the price list\n- The search has a test now', 'Failed: The filter for the price list'],
  ['only open points', '- [ ] The price list is sorted by name\n  and by price\n- [ ] The search works', null],
  ['a sign that it failed', '- ❌ All tests pass in Safari on the phone', '❌ All tests pass in Safari on the phone'],
  ['struck out', '~~All shops have a country now.~~ Two shops still have no country.', 'Two shops still have no country.'],
  ['a short one, then what is not done', 'The PR is open.\n\n**Not done:**\n- The filter for the price list', 'The PR is open. Not done: The filter for the price list'],
  // A verdict at the start is always in it, also when it stands in a title.
  ['a verdict in bold and what to do about it, then a list', '**Verdict: approve the code and tests. The coder\'s before/after table has wrong "before" values, so correct it before relying on it.**\n\n1. The table names the wrong file in row 3.', 'Verdict: approve the code and tests. The coder\'s before/after table has wrong "before" values, so correct it before relying on it.'],
  ['a verdict in one word, then more in the same paragraph', '**Approved.** Two nits below.\n\n- The table names the wrong file.', 'Approved. Two nits below.'],
  ['a verdict in one word as a title over a list', 'Here is my review.\n\n**Approved**\n- The table names the wrong file.', 'Approved. The table names the wrong file.'],
  ['a verdict as a title over a paragraph', '# Review\n\n## Verdict: approve\n\nThe table names the wrong file.', 'Verdict: approve. The table names the wrong file.'],
  ['a verdict in front of what to repair', '**Approved. Repair these two first:**\n- The table names the wrong file.', 'Approved. Repair these two first'],
  ['a refusal with its sign', '❌ Rejected. The discount is counted twice.', '❌ Rejected. The discount is counted twice.'],
  ['how it ended, as a title over a paragraph', '**Blocked**\n\nThe push needs your login.', 'Blocked. The push needs your login.'],
  ['how it ended, as a title over a list', '**Failed**\n- The filter for the price list', 'Failed: The filter for the price list'],
  ['a verdict in Turkish', '**Karar: onay. Tablodaki eski değerler yanlış, önce onları düzelt.**\n\n1. Üçüncü satırda yanlış dosya var.', 'Karar: onay. Tablodaki eski değerler yanlış, önce onları düzelt.'],
  ['a verdict in one word, Turkish', '**Onay**\n\nTabloda iki yanlış değer var.', 'Onay. Tabloda iki yanlış değer var.'],
  ['a title that only has the word in it', '## Approved orders\n\nThe list shows them by date.', 'The list shows them by date.'],
  ['a line and signs only', '---\n\n***\n\n**...**\n\n🎉', null],
  ['nothing', '  \n ', null],
];

const ENDS: [string, string[]][] = [
  ['I moved vite.config.ts and main.test.ts. Both still work.', ['I moved vite.config.ts and main.test.ts.', 'Both still work.']],
  ['Version v2.4.1 takes 3.5 seconds. Nothing else changed.', ['Version v2.4.1 takes 3.5 seconds.', 'Nothing else changed.']],
  ['Some shops, e.g. The Bakery, have none. I left them out.', ['Some shops, e.g. The Bakery, have none.', 'I left them out.']],
  ['Einige, z.B. Bakery, bzw. Books, sind neu. Mehr nicht.', ['Einige, z.B. Bakery, bzw. Books, sind neu.', 'Mehr nicht.']],
  ['It asks Dr. Kaya first. Then the rest.', ['It asks Dr. Kaya first.', 'Then the rest.']],
  ['It takes PNG, JPEG etc. The limit is 4 MB.', ['It takes PNG, JPEG etc.', 'The limit is 4 MB.']],
  ['1. Open the page.', ['1. Open the page.']],
  ['See no. 5 of the list. No. That was the old one.', ['See no. 5 of the list.', 'No.', 'That was the old one.']],
  ['the build is green. i removed the cache.', ['the build is green.', 'i removed the cache.']],
  ['It answers... but late. Why? I look.', ['It answers... but late.', 'Why?', 'I look.']],
  ['It says "Pay now." Nothing else changed.', ['It says "Pay now."', 'Nothing else changed.']],
  ['It asked "Really?" twice. That is gone.', ['It asked "Really?" twice.', 'That is gone.']],
  ['PNG vb. dosyalar açılıyor, örn. Fişler. 3. adım bitti.', ['PNG vb. dosyalar açılıyor, örn. Fişler.', '3. adım bitti.']],
];
it.each(ENDS)('finds the ends in: %s', (text, sentences) => expect(sentencesIn(text)).toEqual(sentences));

describe('one sentence of an answer', () => {
  it.each(ANSWERS)('%s', (_what, answer, sentence) => {
    const found = sentenceOf(answer);
    expect(found && (found.kind === 'tells' || found.kind === 'verdict' ? '' : '~') + found.text).toBe(sentence);
  });

  it('cuts a very long one between two words', () => {
    const long = `The list has ${'apples, pears and '.repeat(60)}plums.`;
    const { text } = sentenceOf(long)!;
    expect(text.length).toBeLessThanOrEqual(601);
    expect(long.startsWith(text.slice(0, -1))).toBe(true);
    expect(text).toMatch(/ (?:apples|pears|and)…$/);
    expect(short('one two three', 9)).toBe('one two…');
  });
});

const ORDERS: [string, string, string | null][] = [
  ['the whole first sentence', 'Read the rules for invoices and say what is missing. Change nothing.', 'Read the rules for invoices and say what is missing.'],
  ['a file in front', '/Users/a/shop/notes/START.md\n\nMake the menu shorter on small screens. Keep the colours.', 'Make the menu shorter on small screens.'],
  ['a file in front with a colon', '@docs/menu.md: Make the menu shorter on small screens.', 'Make the menu shorter on small screens.'],
  ['a file that the words go on from', '/Users/a/shop/START.md dosyasını oku ve aynen uygula. Başka bir şey yapma.', 'START.md dosyasını oku ve aynen uygula.'],
  ['a long path inside', 'Read /private/tmp/a/b/brief.md first and do what it says.', 'Read brief.md first and do what it says.'],
  ['a title', '# Task: a button that copies the summary\n\nIt stands on the group page.', 'Task: a button that copies the summary'],
  ['a goal', '**Goal.** The largest price stands first. Everything else stays.', 'The largest price stands first.'],
  ['a greeting', 'Merhaba! Fiyat listesini ada göre sırala.', 'Fiyat listesini ada göre sırala.'],
  ['a command in front', '/plan Sort the price list by name and keep the filter.', 'Sort the price list by name and keep the filter.'],
  ['a yes', 'evet', '~evet'],
];

it.each(ORDERS)('an order in one sentence: %s', (_what, order, sentence) => {
  const found = orderOf(order);
  expect(found && (found.kind === 'tells' ? '' : '~') + found.text).toBe(sentence);
});

// [what it is, the end of an answer, what it asks]. null: nothing.
const ASKED: [string, string, string | null][] = [
  ['a question', 'All 61 tests pass. Shall I merge it into **main**?', 'Shall I merge it into main?'],
  ['a question alone in bold', 'All 61 tests pass.\n\n**Shall I merge it?**', 'Shall I merge it?'],
  ['a question in a point', 'Open:\n- The menu is too long.\n- Which colour do you want for `a.link`?', 'Which colour do you want for a.link?'],
  ['a wide question mark', 'テストは通りました。マージしますか？', 'マージしますか？'],
  ['a question in brackets, a smile behind it', 'Menü bitti. Bir sonrakine geçeyim mi (arama)? 🙂', 'Bir sonrakine geçeyim mi (arama)?'],
  ['a question over code', 'Shall I run this?\n\n```sh\nnpm run build\n```', 'Shall I run this?'],
  ['a question over a list of files', 'Shall I commit these?\n\n- `src/menu.ts`\n- [the list](docs/list.md)\n- docs/a.md: new', 'Shall I commit these?'],
  ['a question over a quote', 'Is this the line you mean?\n\n> The menu is short.', 'Is this the line you mean?'],
  ['a question far down a long answer', `${'The list is sorted.\n\n'.repeat(2000)}Shall I merge it?`, 'Shall I merge it?'],
  ['a question over a list to choose from', 'Both ways work. Which one do you want?\n\n1. Keep the old names.\n   They stay for a year.\n2. Drop them.', 'Which one do you want?'],
  ['a question over a table', 'Which one do you want?\n\n| Way | Cost |\n|---|---|\n| Keep | 2 |', 'Which one do you want?'],
  ['a question in a quote over a list', 'The customer writes:\n\n> Which pages are slow?\n\n- The cart: 3 s.\n- The search: 2 s.', null],
  ['a question that he quotes over a list', 'You asked "Which pages are slow?"\n\n- The cart: 3 s.\n- The search: 2 s.', null],
  ['a title over a list', '## What changed?\n\n- The cart.\n- The search.', null],
  ['a title over a table', '**What changed?**\n\n| Page | Time |\n|---|---|\n| Cart | 3 s |', null],
  ['a question over a list with words behind it', 'Which one do you want?\n\n- Keep them.\n- Drop them.\n\nI would keep them.', null],
  ['a question in code that began long before', `The new text:\n\n\`\`\`\n${'one line of it\n'.repeat(3000)}Go on?`, null],
  ['it waits for his yes', 'The branch is ready. I am waiting for your yes before I push it.', 'I am waiting for your yes before I push it.'],
  ['the same in Turkish', 'Dal hazır. Göndermek için onayını bekliyorum.', 'Göndermek için onayını bekliyorum.'],
  ['another one', 'Plan bu. Söylersen başlarım.', 'Söylersen başlarım.'],
  ['a question before the end', 'Shall I merge it? I would wait for the review.', null],
  ['a question that it answers', 'Why did it fail? The date was read as text.', null],
  ['a question of somebody else', 'The page now asks: "Do you want to go on?"', null],
  ['a question in code', 'I added the text `Do you want to go on?`.\nIt ends with `go on?`', null],
  ['a question in a code block', 'The new text:\n\n```\nGo on?\n```', null],
  ['a question in a quote', 'The customer writes this.\n\n> Can I pay later?', null],
  ['it waits for another', 'I am waiting for your yes no longer: Mate has it. I wait for the tests.', null],
  ['his yes that came', 'It was waiting for your answer, which has come.', null],
  ['the words in quotation marks', 'The card says "Waiting for your answer" now.', null],
  ['an offer', 'If you want another colour, tell me.', null],
  ['it waits for his decision', 'Both menus are built. I am waiting for your decision.', 'I am waiting for your decision.'],
  ['for his go-ahead', "The list is sorted. I'll wait for your go-ahead.", "I'll wait for your go-ahead."],
  ['for his choice, in Turkish', 'İki menü de hazır. Hangisi kalsın, seçimini bekliyorum.', 'Hangisi kalsın, seçimini bekliyorum.'],
  ['for his decision, politely', 'Menü hazır. Silmek için kararınızı bekliyorum.', 'Silmek için kararınızı bekliyorum.'],
  ['for the decision of another', "I am waiting for the designer's decision.", null],
  ['the same in Turkish', "Menü hazır. Tasarımcının son kararını bekliyorum.", null],
  ['for the yes of a machine', 'Menü hazır, CI onayını bekliyorum.', null],
  ['another that waits for a machine', 'Dal CI onayını bekliyor.', null],
  ['it waits for him', 'Both menus are built. I am waiting for you.', 'I am waiting for you.'],
  ['the same, short', 'Both menus are built. Waiting for you.', 'Waiting for you.'],
  ['for his next order', 'The menu is short now. I wait for your next instruction.', 'I wait for your next instruction.'],
  ['for what he does, in Turkish', 'Menü kısaldı. Listeyi kontrol etmeni bekliyorum.', 'Listeyi kontrol etmeni bekliyorum.'],
  ['the same politely', 'Menü kısaldı. Renge bakmanızı bekliyorum.', 'Renge bakmanızı bekliyorum.'],
  ['somebody else who waits for him', 'Mate is waiting for you to merge the menu.', null],
  ['the same in Turkish', 'Menü dalı hâlâ birleştirmeni bekliyor.', null],
  ['a chat that waits for an expert, in Turkish', 'Menü hazır, uzmanı bekliyorum.', null],
  ['one that did not wait for him', 'I went on while I am waiting for you.', null],
  ['what an agent looks into', 'It looks at two questions: is the menu short enough, and does the search find it?', null],
  ['the same as two sentences', 'It looks at two questions: Is the menu short enough? Does the search find it?', null],
  ['the same as a list', 'The review answers two questions:\n\n- Is the menu short enough?\n- Does the search find it?', null],
  ['what a text asks', 'The brief asks: which pages are slow?', null],
  ['what an agent looks into, in Turkish', 'Ajan şuna bakıyor: menü yeterince kısa mı?', null],
  ['what a text asks, in Turkish', 'Belge soruyor: hangi sayfalar yavaş?', null],
  ['a question to him behind a colon', 'One question for you: which colour do you want?', 'One question for you: which colour do you want?'],
  ['the same in Turkish', 'Sana bir sorum var: hangi renk kalsın?', 'Sana bir sorum var: hangi renk kalsın?'],
  ['one that a text asks him', 'The page asks you: keep the old names?', 'The page asks you: keep the old names?'],
  ['one to him behind what an agent looks into', 'An agent looks into the open questions: shall I wait for it?', 'An agent looks into the open questions: shall I wait for it?'],
  ['the same in Turkish', 'Ajan menüye bakıyor: beklememi ister misin?', 'Ajan menüye bakıyor: beklememi ister misin?'],
  ['a question about the checks', 'One question about the checks: run them on staging or here?', 'One question about the checks: run them on staging or here?'],
  ['a question about a check', 'Question about the login check: keep it or drop it?', 'Question about the login check: keep it or drop it?'],
  ['what the checks leave', 'The login checks leave one question: keep the old names or drop them?', 'The login checks leave one question: keep the old names or drop them?'],
  ['his own words before a colon', 'I looked at both questions: which one comes first?', 'I looked at both questions: which one comes first?'],
];

it.each(ASKED)('the end of an answer: %s', (_what, text, asks) => expect(askedAtEnd(text)).toBe(asks));

it('reads the end of a very long text without a blank line in no time', () => {
  const from = performance.now();
  expect(askedAtEnd(`${'A line of the text.\n'.repeat(50_000)}Shall I merge it?`)).toBe('Shall I merge it?');
  expect(performance.now() - from).toBeLessThan(1000);
});

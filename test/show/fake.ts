// --fake: the rehearsal. The fake CLIs of the test suite play the chats of plan.ts: they open the same chats, ask the same
// questions, get sensible answers, write the files of solutions/, run the tests and commit. No account, no quota.
import fs from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createFakeOllama } from '../../src/engine/adapters/__fixtures__/fake-ollama.js';
import { chatOf, GUIDE_AGENTS, OPTIONS, ordersOf, QUESTION, TASKS, type TaskKey } from './plan.js';
import type { Names } from './show.js';

const HERE = import.meta.dirname;

export interface FakeAgent {
  name: string;
  prompt: string;
  waits: true;
  seconds: number;
  reads: string[];
  runs?: string | { command: string; description: string }[];
  writes?: { file: string; text: string };
  says: string;
}
export type FakeStep =
  | { read: string }
  | { thinks: number }
  | { run: string }
  | { write: { file: string; text: string } }
  | { agents: FakeAgent[] }
  | { question: unknown }
  | { open: { name: string; account: string; model: string; effort?: string; coder?: true; purpose: string; reason: string; summary: string } }
  | { ask: { chat: string; message: string; reason: string; summary: string } }
  | { tell: { chat: string; message: string; reason: string; summary: string } };
export interface FakeOrder {
  phrase: string; // how a line of the prompt begins that brings it
  does: FakeStep[];
  says: string;
}

const agent = (name: string, seconds: number, reads: string[], says: string, runs?: string): FakeAgent => ({ name, prompt: `Read ${reads.join(', ')}${runs ? ` and run ${runs}` : ''}, and report in two sentences. Change no file.`, waits: true, seconds, reads, says, ...(runs ? { runs } : {}) });
export const thinks = (seconds: number): FakeStep => ({ thinks: seconds * 1000 });
export const read = (...files: string[]): FakeStep[] => files.map((file) => ({ read: file }));

// What a coder writes: whole files, the tests last.
export function writes(task: string, seconds = 8): FakeStep[] {
  const from = path.join(HERE, 'solutions', task);
  const files = fs.readdirSync(from, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.relative(from, path.join(f.parentPath, f.name)));
  const isTest = (f: string) => Number(f.includes('.test.'));
  return files.sort((a, b) => isTest(a) - isTest(b) || a.localeCompare(b)).flatMap((file) => [thinks(seconds), { write: { file, text: fs.readFileSync(path.join(from, file), 'utf8') } }]);
}
export const commits = (words: string): FakeStep => ({ run: `git add -A && git commit -q -m "${words}"` });

// One question from one chat to another, and what the other does for it.
interface Talk {
  message: string;
  summary: string;
  reason: string;
  does: FakeStep[];
  says: string;
}
const phraseOf = (message: string): string => message.split('\n')[0]!;

// forgets: "Refund implementer" leaves out its question to the Code guide, as a small model may, until it is reminded.
export function fakeOrders(names: Names, forgets: boolean): Record<string, FakeOrder> {
  const orders: Record<string, FakeOrder> = {};
  const texts = ordersOf(names);
  const lead = (name: string, does: FakeStep[], says: string) => (orders[name] = { phrase: phraseOf(texts[name]!.text), does, says });
  const ask = (chat: string, talk: Talk): FakeStep => {
    if (chatOf(chat).slot !== 'local') orders[`${chat}: ${talk.summary}`] = { phrase: phraseOf(talk.message), does: talk.does, says: talk.says };
    return { ask: { chat, message: talk.message, reason: talk.reason, summary: talk.summary } };
  };
  const open = (name: string, purpose: string, reason: string, summary: string): FakeStep => {
    const { slot, coder } = chatOf(name);
    const { id: model, effort } = slot === 'gemini' ? names.models.gemini : names.models.claude;
    return { open: { name, account: names.accounts[slot]!, model, ...(slot === 'gemini' && effort ? { effort } : {}), ...(coder ? { coder } : {}), purpose, reason, summary } };
  };

  lead(
    'Code guide',
    [
      thinks(1),
      {
        agents: [
          agent(GUIDE_AGENTS[0]!, 14, ['src/orders/orders.js', 'src/orders/status.js', 'src/orders/totals.js', 'src/orders/returns.js', 'src/orders/orders.test.js'], 'It places, ships and cancels orders; placeOrder, shipOrder and cancelOrder change data. An order is never changed in place.'),
          agent(GUIDE_AGENTS[1]!, 17, ['src/payments/payments.js', 'src/payments/refunds.js', 'src/payments/payments.test.js', 'src/payments/refunds.test.js'], 'It records payments and pays whole orders back; recordPayment and refundOrder change data. Nothing may be paid back twice.'),
          agent(GUIDE_AGENTS[2]!, 9, ['src/stock/stock.js', 'src/stock/reorder.js', 'src/stock/stock.test.js'], 'It reserves items and takes them back; reserve, putBack and receive change data. Items come back through putBack only.'),
          agent(GUIDE_AGENTS[3]!, 11, ['src/customers/customers.js', 'src/customers/history.js', 'src/customers/customers.test.js'], 'It keeps names and addresses; addCustomer, changeCustomer and forgetCustomer change data. The record of a customer with orders must stay.'),
          agent(GUIDE_AGENTS[4]!, 12, ['src/search/search.js', 'src/search/words.js', 'src/search/search.test.js'], 'It finds orders for the support team and changes no data. It must find an order by a new name of its customer at once.'),
        ],
      },
      thinks(1),
    ],
    `Orders: places, ships and cancels them; an order is never changed in place.
Payments: records money and pays it back; nothing is paid back twice.
Stock: reserves items; they come back through putBack only.
Customers: keeps names and addresses; a record with orders stays.
Search: finds orders by their words, and changes nothing.`,
  );

  /* ---------- partial refunds ---------- */

  const asksRefunds = ask('Code guide', {
    message: 'How do refunds and stock work today? I build it so that customers can send back only some items of an order.',
    summary: 'Asks how refunds and stock work today',
    reason: 'It has read the code of payments and stock',
    does: [...read('src/payments/refunds.js'), thinks(2)],
    says: 'refundOrder in src/payments/refunds.js pays back a whole order once, for 30 days after it was shipped. Items go back into stock through putBack only, and paidPerLine in src/orders/totals.js says what was paid for each line after the discount.',
  });
  orders['Refund implementer: reminder'] = { phrase: 'You have not asked "Code guide" yet.', does: [asksRefunds, thinks(1)], says: 'The Code guide confirms it: putBack is the only way back into stock, and paidPerLine has the share of the discount. The code follows both.' };
  lead(
    'Lead',
    [
      thinks(2),
      {
        question: {
          questions: [
            {
              question: QUESTION,
              header: 'Shipping',
              multiSelect: false,
              options: [
                { label: OPTIONS[0], description: 'Who keeps some items has had the delivery' },
                { label: OPTIONS[1], description: 'With the first items that come back' },
                { label: OPTIONS[2], description: 'The customer pays for the delivery in any case' },
              ],
            },
          ],
        },
      },
      thinks(1),
      open('Refund implementer', 'Writes the code of partial refunds.', 'This task needs its implementer', 'Opens the implementer of partial refunds'),
      ask('Refund implementer', {
        message: `Build partial refunds: a customer sends back some items of an order and gets back exactly what was paid for them.
The user says about the shipping: "${OPTIONS[0]}". Ask "Code guide" how refunds and stock work today before you write. Add tests, run npm test and commit.`,
        summary: 'Asks for refunds of single items, with tests',
        reason: 'It is the implementer of this task',
        does: [thinks(1), ...(forgets ? [] : [asksRefunds]), ...read('src/payments/refunds.js', 'src/orders/totals.js'), ...writes('partial-refunds'), { run: 'npm test' }, commits('Pay back single items of an order')],
        says: 'Customers can now send back single items and get back what they paid for them, with their share of the discount. The shipping comes back with the last item; all tests pass and the work is committed.',
      }),
      open('Reviewer', 'Reads the changes of partial refunds and looks for mistakes that cost money.', 'A review by the other provider', 'Opens a reviewer on Gemini'),
      ask('Reviewer', {
        message: `Read what changed for partial refunds in src/payments and src/orders, and say what could cost the shop money.
Run no commands. A customer gets back what was paid for the items, and the shipping only when everything comes back.`,
        summary: 'Asks what could cost the shop money',
        reason: 'A fresh look by the other provider',
        does: [...read('src/payments/refunds.js', 'src/payments/refunds.test.js', 'src/orders/totals.js'), thinks(8)],
        says: 'I found nothing that costs the shop money: no item can be paid back twice, and the parts of the discount add up to the cent. The shipping is paid back once, with the last item.',
      }),
      ask('Small jobs', {
        message: `Write a release note of two sentences for customers.
Facts: customers can send back single items of an order within 30 days. They get back what they paid for these items. The shipping is paid back only when everything comes back.`,
        summary: 'Asks for a release note for customers',
        reason: 'Short texts are its job',
        does: [],
        says: '',
      }),
      thinks(1),
    ],
    'Customers can now send back some items of an order and get back exactly what they paid for them. The shipping is paid back when everything comes back. The branch is ready to merge.',
  );

  /* ---------- faster search ---------- */

  lead(
    'Search lead',
    [
      thinks(1),
      {
        agents: [
          agent('Measure the search', 6, ['bench/search.js'], '20 searches in 20,000 orders take more than two seconds, so each one takes over 100 ms.', 'node bench/search.js'),
          agent('Read the search code', 13, ['src/search/search.js', 'src/search/words.js', 'src/store.js'], 'searchOrders builds the text of every order again for each search, and compares each word of it with each word that was typed.'),
          agent('Look for the same mistake', 16, ['src/stock/reorder.js', 'src/customers/history.js', 'src/customers/customers.js', 'src/import/nightly.js'], 'soldLately in src/stock/reorder.js goes through all orders for each item, and ordersOf does so for each customer. Neither is slow today.'),
        ],
      },
      thinks(1),
      open('Search implementer', 'Writes the code of the faster order search.', 'This task needs its implementer', 'Opens the implementer of the faster search'),
      ask('Search implementer', {
        message: `Make the order search fast. Today searchOrders builds the text of every order again for each search.
An index of the words would be enough. Ask "Code guide" which functions change orders, because the index has to follow them. Run npm test and node bench/search.js, and commit.`,
        summary: 'Asks for a search with an index',
        reason: 'It is the implementer of this task',
        does: [
          thinks(1),
          ask('Code guide', {
            message: 'Which functions change an order or a customer? A search index has to follow each of them.',
            summary: 'Asks which functions change orders',
            reason: 'It has read the code of orders and customers',
            does: [...read('src/store.js'), thinks(2)],
            says: 'Every change of an order ends in store.saveOrder: placeOrder, shipOrder, cancelOrder, recordPayment and refundOrder, also from the nightly import. Customers change through store.saveCustomer, and a new name must be found in their old orders too.',
          }),
          ...read('src/search/search.js', 'src/search/words.js'),
          ...writes('faster-search'),
          { run: 'npm test' },
          { run: 'node bench/search.js' },
          commits('Find orders with an index of their words'),
        ],
        says: 'The search now looks its words up in an index that follows every saved order and customer. 20 searches took seconds before and take a few milliseconds now; all tests pass and the work is committed.',
      }),
      thinks(1),
    ],
    '20 searches in 20,000 orders took more than two seconds, and take a few milliseconds now. The search built the text of every order again each time; an index does that once. The branch is ready to merge.',
  );

  /* ---------- the order page ---------- */

  lead(
    'Page lead',
    [
      thinks(1),
      {
        agents: [
          agent('Read the order page', 12, ['src/pages/order.js', 'src/html.js', 'src/format.js'], 'orderPage shows the lines, the discount, the shipping and the total. It has no form, and every amount goes through formatPrice.'),
          agent("Read the page's tests", 8, ['src/pages/order.test.js', 'src/sample.js'], 'The tests check the text of the page with the sample order 1042. They need no browser.'),
        ],
      },
      thinks(1),
      ask('Page implementer', {
        message: `Let customers pick the items they send back on the order page, and show how much they will get.
The page has no form yet, and its tests check its text. Ask "Code guide" what an order line looks like and in which unit prices are. Write it with tests, run npm test and commit.`,
        summary: 'Asks for a choice of items to send back',
        reason: 'It is the implementer of this task',
        does: [
          thinks(1),
          ask('Code guide', {
            message: 'What does a line of an order look like, and in which unit are its prices? The order page has to show what a customer gets back.',
            summary: 'Asks what an order line holds and in which unit prices are',
            reason: 'It has read the code of orders',
            does: [...read('src/orders/totals.js', 'src/server.js'), thinks(1)],
            says: 'A line has a sku, a name, a quantity and the price of one piece, in whole cents. What a customer gets back is not that price: the API also sends `paid` for each line, which is after the discount.',
          }),
          ...read('src/pages/order.js', 'src/sample.js'),
          ...writes('order-page-returns'),
          { run: 'npm test' },
          commits('Let customers choose the items they send back'),
        ],
        says: 'On the order page customers now choose the items they send back, and see how much they get for them. All tests pass and the work is committed.',
      }),
      open('Page reviewer', 'Reads the order page as a customer would.', 'A review by the other provider', 'Opens a reviewer on Gemini'),
      ask('Page reviewer', {
        message: `Read the order page in src/pages/order.js and say whether a customer would understand it.
Run no commands. New is that customers choose the items they send back, and see how much they will get.`,
        summary: 'Asks whether a customer would understand the page',
        reason: 'A fresh look by the other provider',
        does: [...read('src/pages/order.js', 'src/pages/order.test.js', 'README.md'), thinks(8)],
        says: 'Yes, a customer would understand it: each item has its own choice, and one button shows what comes back. The page says in plain words when the shipping is paid back too.',
      }),
      thinks(1),
    ],
    'On the order page, customers now pick the items they send back and see how much they will get. A review found the page easy to understand.',
  );

  /* ---------- the help page ---------- */

  lead(
    'Help lead',
    [
      {
        agents: [
          agent('Read the tone of our pages', 10, ['STYLE.md', 'pages/refund-times.md', 'pages/cancel-an-order.md'], 'The answer comes first, sentences are short, and steps are a numbered list. A page speaks to "you".'),
          agent('Find what we say about returns today', 13, ['pages/returns.md', 'pages/refund-times.md', 'pages/delivery-costs.md'], 'pages/returns.md says that only whole orders can be sent back, within 30 days, and that the shipping is paid back.'),
        ],
      },
      open('Help writer', 'Writes the help page for sending back some items.', 'This task needs its writer', 'Opens the writer of the help page'),
      ask('Help writer', {
        message: `Write pages/return-some-items.md for customers who want to send back only part of an order, in at most 120 words.
Keep the tone of STYLE.md. Ask "Code guide" how many days customers have and what happens to the shipping. Then commit.`,
        summary: 'Asks for a help page about sending back some items',
        reason: 'It is the writer of this task',
        does: [
          thinks(1),
          ask('Code guide', {
            message: 'How many days do customers have to send items back, and what happens to the shipping? It is for a help page.',
            summary: 'Asks how long returns are possible, and about the shipping',
            reason: 'It has read the code of orders and payments',
            does: [...read('src/orders/returns.js'), thinks(2)],
            says: 'Customers have 30 days after the order was shipped. The shipping is paid back only when the whole order comes back.',
          }),
          ...read('STYLE.md', 'pages/returns.md'),
          ...writes('help-page'),
          { run: 'npm test' },
          commits('Add a help page for sending back some items'),
        ],
        says: 'The page pages/return-some-items.md is written in our tone, with the 30 days and the rule for the shipping. It is linked from the index and committed.',
      }),
      ...read('pages/return-some-items.md'),
      thinks(1),
    ],
    `The help page "${TASKS['help-page'].name}" is ready: it says how to send back some items, until when, and what is paid back.`,
  );

  /* ---------- the terminal ---------- */

  lead(
    'Nightly import',
    [
      thinks(1),
      {
        agents: [
          agent('Read the import log', 8, ['data/import.log'], 'All 14 orders of shop-de were left out on 22 December, each because an amount could not be read, such as "1.204,50".'),
          agent('Read the importer', 13, ['src/import/nightly.js', 'src/import/amounts.js', 'src/import/nightly.test.js'], 'parseAmount in src/import/amounts.js takes only amounts such as "1204.50". All others are refused, and the order is left out.'),
          agent('Look at the orders left out', 10, ['data/left-out.json'], 'All 14 orders are from the German shop, and all their amounts have a comma before the cents.'),
        ],
      },
      thinks(1),
    ],
    'The German shop writes amounts such as "1.204,50", and parseAmount in src/import/amounts.js takes only "1204.50". The smallest fix is to let it read the German form too, for that shop only.',
  );
  return orders;
}

// A chat on the local model runs without a screen (fake-claude.mjs), where each message has a list of what comes: the notes of its
// show, and the last one again.
export const localTurns = (model: string, notes: string[]) =>
  [...notes, ...Array.from({ length: 3 }, () => notes.at(-1)!)].map((text) => [
    { echo: true },
    { sleep: 5_000 },
    { out: { type: 'assistant', parent_tool_use_id: null, message: { model, content: [{ type: 'text', text }] } } },
    { out: { type: 'result', subtype: 'success', is_error: false, result: text, total_cost_usd: 0, usage: { input_tokens: 900, output_tokens: 40 }, modelUsage: { [model]: { contextWindow: 65_536 } } } },
  ]);

// What the app asks an Ollama: which models it has, and which are loaded.
export async function serveOllama(model: string): Promise<{ url: string; close(): void }> {
  const { fetch: answer } = createFakeOllama({ tags: [{ name: model, size: 2_800_000_000 }], ps: [{ name: model, context_length: 65_536 }] });
  const server = createServer((req, res) => {
    void answer(`http://ollama${req.url}`).then(async (r) => res.writeHead(r.status, { 'content-type': 'application/json' }).end(await r.text()));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => (server.closeAllConnections(), void server.close()) };
}

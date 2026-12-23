# Shop API

The server of the online shop. It keeps orders, payments, stock and customers, answers searches of the support team,
and takes over the orders of the country shops every night.

    npm start        starts the server on port 4000
    npm test         runs all tests
    npm run bench    measures the search in 20,000 orders

There are no dependencies. Node 22.16 or newer is enough.

## Where things are

| Folder | What it does |
|---|---|
| `src/orders` | places, ships and cancels orders, and works out what they cost |
| `src/payments` | records payments and pays money back |
| `src/stock` | reserves items, puts them back, and says what to order again |
| `src/customers` | keeps names and addresses, and what each customer bought |
| `src/search` | finds orders by number, customer, item or status |
| `src/import` | takes over the orders of the country shops at 02:00 |

## Rules that hold everywhere

- Money is a whole number of cents. No amount is ever a float.
- An order is never changed in place. Make a copy with the change and save it with `store.saveOrder`.
- Items go back into stock through `putBack` in `src/stock/stock.js`, and nowhere else.

## Returns

Customers can send an order back for 30 days after it was shipped. We take back whole orders only: the customer gets
everything back that was paid, with the shipping.

## Search

Each word that is typed must be the start of a word in the order, so `berg lam` finds the desk lamp that Mara Berg
bought. The newest orders come first. The search asks an index of words, which is made at the first search and follows
the store through `store.onSave`.

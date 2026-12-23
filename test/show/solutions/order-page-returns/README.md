# Web shop

The pages that customers see: their cart, their orders, and one order in detail. Each page is a function that takes
data and returns HTML. There is no framework, and every page works without scripts in the browser.

    npm start    shows the pages with sample data on http://127.0.0.1:4100
    npm test     runs all tests

- `src/pages` has one file for each page, with its test beside it.
- `src/html.js` puts values into HTML and escapes them. Never build HTML with plain strings.
- `src/sample.js` has sample data in the shape that the Shop API sends. The server uses it while you work on a page.
- `styles/shop.css` is the only stylesheet.

The Shop API works out all totals and discounts. Pages show its numbers and use `formatPrice` for every amount. The one
exception is `src/returns.js`: it shows customers what they will get back before they send anything.

## How we write

Say what happens and what the customer can do next. Use short sentences, and no words that only we understand:
"we are packing it", not "status: paid".

import { html } from './html.js';

export function layout(title, content) {
  const page = html`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title}</title>
    <link rel="stylesheet" href="/shop.css">
  </head>
  <body>
    <header class="top">
      <nav>
        <a href="/orders">My orders</a>
        <a href="/cart">Cart</a>
      </nav>
    </header>
    <main>
      <h1>${title}</h1>
      ${content}
    </main>
  </body>
</html>
`;
  return String(page);
}

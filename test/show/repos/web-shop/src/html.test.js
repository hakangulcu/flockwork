import assert from 'node:assert/strict';
import { test } from 'node:test';
import { html } from './html.js';

test('texts are escaped, pieces of HTML are not', () => {
  const names = ['Mug & saucer', '<b>Lamp</b>'];
  const list = html`<ul>${names.map((name) => html`<li>${name}</li>`)}</ul>`;
  assert.equal(String(list), '<ul><li>Mug &#38; saucer</li><li>&#60;b&#62;Lamp&#60;/b&#62;</li></ul>');
});

test('what is missing leaves nothing behind', () => {
  assert.equal(String(html`<p>${null}${undefined}${false}${0}</p>`), '<p>0</p>');
});

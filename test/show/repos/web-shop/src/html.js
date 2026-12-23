// Puts values into HTML. Texts are escaped; pieces made by `html` itself, and lists of them, go in as they are.
export function html(strings, ...values) {
  return new Html(strings.reduce((text, string, i) => text + toHtml(values[i - 1]) + string));
}

class Html {
  constructor(text) {
    this.text = text;
  }
  toString() {
    return this.text;
  }
}

function toHtml(value) {
  if (value instanceof Html) return value.text;
  if (Array.isArray(value)) return value.map(toHtml).join('');
  if (value === null || value === undefined || value === false) return '';
  return String(value).replace(/[&<>"']/g, (sign) => `&#${sign.charCodeAt(0)};`);
}

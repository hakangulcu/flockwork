// The keys in the list of chats: up and down go along its rows, right opens one or goes to the first in it, left shuts it or goes to
// what holds it. A row is marked data-tree-row; what opens it is the button with the class "chev" right before it.
// One that has left (aria-disabled) is passed over, but he can go on from it when it left while he was on it.
export function treeKeys(e: React.KeyboardEvent<HTMLElement>, nav: HTMLElement | null, filter: HTMLElement | null | undefined): void {
  if (!nav) return;
  const target = e.target as HTMLElement;
  const rowEl = target.closest<HTMLElement>('[data-tree-row]');
  const rows = [...nav.querySelectorAll<HTMLElement>('[data-tree-row]')].filter((r) => r === rowEl || r.getAttribute('aria-disabled') !== 'true');
  if (!rows.length) return;
  if (target.matches('input.filter')) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      rows[0]?.focus();
    }
    return;
  }
  if (!rowEl) return;
  const idx = rows.indexOf(rowEl);
  if (idx < 0) return;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    rows[Math.min(rows.length - 1, idx + 1)]?.focus();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (idx === 0) filter?.focus();
    else rows[idx - 1]?.focus();
  } else if (e.key === 'Home') {
    e.preventDefault();
    rows[0]?.focus();
  } else if (e.key === 'End') {
    e.preventDefault();
    rows[rows.length - 1]?.focus();
  } else if (e.key === 'ArrowRight') {
    const chev = rowEl.previousElementSibling as HTMLButtonElement | null;
    if (chev?.classList.contains('chev')) {
      e.preventDefault();
      if (chev.getAttribute('aria-expanded') === 'false') chev.click();
      else rows.find((r) => r.dataset.treeParent === rowEl.dataset.treeId)?.focus();
    } else {
      const child = rows.find((r) => r.dataset.treeParent === rowEl.dataset.treeId);
      if (child) {
        e.preventDefault();
        child.focus();
      }
    }
  } else if (e.key === 'ArrowLeft') {
    const chev = rowEl.previousElementSibling as HTMLButtonElement | null;
    if (chev?.classList.contains('chev') && chev.getAttribute('aria-expanded') === 'true') {
      e.preventDefault();
      chev.click();
    } else if (rowEl.dataset.treeParent) {
      const parent = rows.find((r) => r.dataset.treeId === rowEl.dataset.treeParent);
      if (parent) {
        e.preventDefault();
        parent.focus();
      }
    }
  }
}

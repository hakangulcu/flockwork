// The row of tabs keeps the open one in sight when it gets another width, until he scrolls it or goes along it with the keys. It gets
// narrower while he scrolls too: beside it stands what waits in the tabs that are out of sight. Another window begins anew.
export function keepInSight(row: HTMLElement, follows: { current: boolean }, bring: () => void, look: () => void): () => void {
  let wide = innerWidth;
  const sized = new ResizeObserver(() => {
    if (innerWidth !== wide) follows.current = true;
    wide = innerWidth;
    if (follows.current) bring();
    look();
  });
  const his = () => void (follows.current = false);
  sized.observe(row);
  row.addEventListener('scroll', look, { passive: true });
  row.addEventListener('wheel', his, { passive: true });
  row.addEventListener('focusin', his);
  return () => {
    sized.disconnect();
    row.removeEventListener('scroll', look);
    row.removeEventListener('wheel', his);
    row.removeEventListener('focusin', his);
  };
}

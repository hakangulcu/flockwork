// The dots of who works breathe together (breath.css, work.css, chat/chat.css). A dot that came at a moment of its own would change
// between the others, and each change is a new picture of the whole window: with one start for all, one picture serves them all.
// Nothing runs here while they breathe. No dot, a hidden window or "Reduce motion": no picture.
import './breath.css';

const BREATHS = new Set(['cw-breathes', 'k-on']);

export function breatheTogether(page: Document): void {
  page.addEventListener('animationstart', (e) => {
    if (!BREATHS.has(e.animationName)) return;
    // The ring is a part of its dot (::after), and only the subtree has it.
    for (const a of (e.target as Element).getAnimations({ subtree: true })) if (BREATHS.has((a as CSSAnimation).animationName)) a.startTime = 0;
  });
}

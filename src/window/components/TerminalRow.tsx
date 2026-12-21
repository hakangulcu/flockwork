// "Terminal" in Setup: how the chats' real screens look. It counts at once for every screen that is open.
import { useState } from 'react';
import { SIZES, USUAL, fontProblem, setLook, useLook } from '../state/look';

export function TerminalRow() {
  const look = useLook();
  const [font, setFont] = useState(look.font);
  const problem = fontProblem(look.font);
  return (
    <div>
      <h3 style={{ marginTop: 18 }}>Terminal</h3>
      <div className="look">
        <label>
          Font
          <input
            placeholder="The usual one"
            spellCheck={false}
            value={font}
            onChange={(e) => {
              setFont(e.target.value);
              setLook({ font: e.target.value });
            }}
          />
        </label>
        <div className="seg" role="group" aria-label="Font size">
          <button type="button" aria-label="Smaller" disabled={look.size <= SIZES.min} onClick={() => setLook({ size: look.size - 1 })}>
            −
          </button>
          <button type="button" aria-label={`Size ${look.size}: back to ${USUAL.size}`} onClick={() => setLook({ size: USUAL.size })}>
            {look.size}
          </button>
          <button type="button" aria-label="Larger" disabled={look.size >= SIZES.max} onClick={() => setLook({ size: look.size + 1 })}>
            +
          </button>
        </div>
        <div className="seg" role="group" aria-label="Colours">
          {(['dark', 'light'] as const).map((theme) => (
            <button type="button" key={theme} aria-pressed={look.theme === theme} onClick={() => setLook({ theme })}>
              {theme === 'dark' ? 'Dark' : 'Light'}
            </button>
          ))}
        </div>
      </div>
      <p className="note" style={{ margin: '6px 0' }}>
        {problem && <span role="status">{problem} </span>}
        For the chats' real screens. On a screen, <kbd>⌘+</kbd>, <kbd>⌘−</kbd> and <kbd>⌘0</kbd> change the size too. The CLI chooses its own colours: in Claude Code with{' '}
        <code>/theme</code>.
      </p>
    </div>
  );
}

// "Terminal" in Setup: how the chats' real screens look. It counts at once for every screen that is open.
import { useState } from 'react';
import { SIZES, USUAL, fontProblem, setLook, useLook } from '../state/look';
import { Button, Field, IconButton, Input, Segments } from './parts';

export function TerminalRow() {
  const look = useLook();
  const [font, setFont] = useState(look.font);
  const problem = fontProblem(look.font);
  return (
    <div>
      <h3 className="head">Terminal</h3>
      <div className="look">
        <Field>
          Font
          <Input
            placeholder="The usual one"
            spellCheck={false}
            value={font}
            onChange={(e) => {
              setFont(e.target.value);
              setLook({ font: e.target.value });
            }}
          />
        </Field>
        <div className="size" role="group" aria-label="Font size">
          <IconButton type="button" icon="minus" label="Smaller" disabled={look.size <= SIZES.min} onClick={() => setLook({ size: look.size - 1 })} />
          <Button type="button" aria-label={`Size ${look.size}: back to ${USUAL.size}`} onClick={() => setLook({ size: USUAL.size })}>
            {look.size}
          </Button>
          <IconButton type="button" icon="plus" label="Larger" disabled={look.size >= SIZES.max} onClick={() => setLook({ size: look.size + 1 })} />
        </div>
        <Segments
          label="Colours"
          value={look.theme}
          onChoose={(theme) => setLook({ theme })}
          options={[
            { value: 'dark', label: 'Dark' },
            { value: 'light', label: 'Light' },
          ]}
        />
      </div>
      <p className="note">
        {problem && <span role="status">{problem} </span>}
        For the chats' real screens. On a screen, <kbd>⌘+</kbd>, <kbd>⌘−</kbd> and <kbd>⌘0</kbd> change the size too. The CLI chooses its own colours: in Claude Code with{' '}
        <code>/theme</code>.
      </p>
    </div>
  );
}

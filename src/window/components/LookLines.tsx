// Look in Settings: the window, light or dark, and how the chats' real screens look. It counts at once for all that is open.
import { useState } from 'react';
import { NEXT, setEarlier } from '../state/pages';
import { SIZES, USUAL, fontProblem, setLook, useLook } from '../state/look';
import { setTheme, useTheme } from '../state/theme';
import { Choose, Drop } from './choose';
import { Line } from './line';
import { Button, Field, IconButton, Input } from './parts';

export function LookLines() {
  const look = useLook();
  const [font, setFont] = useState(look.font);
  const problem = fontProblem(look.font);
  return (
    <>
      <Line setting="theme" words="Colours of the window">
        <Choose
          menu="Colours"
          value={useTheme()}
          onChoose={setTheme}
          options={[
            { value: 'mac', label: 'Same as the Mac' },
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
          ]}
        />
      </Line>
      <Line setting="pages" words="Home, All projects and the map" about="The earlier look stays for some days: the places, groups and folded tasks of your map show there. The window loads again, your chats go on.">
        <Choose
          menu="Pages"
          value={NEXT ? 'new' : 'earlier'}
          onChoose={(v) => setEarlier(v === 'earlier')}
          options={[
            { value: 'new', label: 'New look' },
            { value: 'earlier', label: 'Earlier look' },
          ]}
        />
      </Line>
      <Line
        setting="terminal"
        words="Text in terminals"
        hint="For the chats' real screens."
        about={
          <>
            For the chats' real screens. On a screen, <kbd>⌘+</kbd>, <kbd>⌘−</kbd> and <kbd>⌘0</kbd> change the size too.
          </>
        }
        below={problem && <p className="note" role="status">{problem}</p>}
      >
        <Drop shown={`${look.size} px, ${look.font.trim() || 'SF Mono'}`}>
          {() => (
            <div className="pick-form">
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
              <div className="size" role="group" aria-label="Size of the text">
                <span>Size</span>
                <IconButton type="button" icon="minus" label="Smaller" disabled={look.size <= SIZES.min} onClick={() => setLook({ size: look.size - 1 })} />
                <Button type="button" title={`Back to ${USUAL.size}`} aria-label={`Size ${look.size}: back to ${USUAL.size}`} onClick={() => setLook({ size: USUAL.size })}>
                  {look.size}
                </Button>
                <IconButton type="button" icon="plus" label="Larger" disabled={look.size >= SIZES.max} onClick={() => setLook({ size: look.size + 1 })} />
              </div>
            </div>
          )}
        </Drop>
      </Line>
      <Line
        setting="terminalTheme"
        words="Colours of terminals"
        about={
          <>
            The CLI chooses its own colours on top of it: in Claude Code with <code>/theme</code>.
          </>
        }
      >
        <Choose
          menu="Colours of terminals"
          value={look.theme}
          onChoose={(theme) => setLook({ theme })}
          options={[
            { value: 'dark', label: 'Dark' },
            { value: 'light', label: 'Light' },
          ]}
        />
      </Line>
    </>
  );
}

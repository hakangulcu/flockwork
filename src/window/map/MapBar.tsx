// What stands under the map: the line with the list of chats and the last message, and in the corner of the map itself what
// arranges and zooms it.
import type { RefObject } from 'react';
import { Icon } from '../components/icons';
import { LastSaid } from '../components/messages';
import { Button, IconButton } from '../components/parts';
import type { Model } from '../model';

// `overlay`: how much of its right end the side panel covers.
export function MapBar({ model, view, tree, log, overlay, onTree, onLog }: { model: Model; view: string; tree: boolean; log: boolean; overlay: number; onTree(): void; onLog(): void }) {
  return (
    <footer className="map-bar" style={overlay ? { paddingRight: overlay } : undefined}>
      <Button className="to-tree" aria-pressed={tree} title={`${tree ? 'Hide' : 'Show'} the list of all chats (⌘F finds one)`} onClick={onTree}>
        Chats
      </Button>
      <button className="last-said" aria-expanded={log} title={`${log ? 'Hide' : 'Show'} what the chats wrote to each other`} onClick={onLog}>
        <LastSaid model={model} view={view} />
        <Icon name={log ? 'down' : 'up'} />
      </button>
    </footer>
  );
}

// percent: how large the map shows; the map itself writes it there with every step of a zoom. covered: by the side panel, at
// the right. Without onNewGroup and onTidy: nothing there can be grouped or moved.
export function MapTools({ percent, covered, onNewGroup, onTidy, onZoom, onFull }: { percent: RefObject<HTMLButtonElement | null>; covered: number; onNewGroup?: () => void; onTidy?: () => void; onZoom(by: number | null): void; onFull(): void }) {
  return (
    <div className="map-tools" style={{ marginRight: covered }} onClick={(e) => e.stopPropagation()}>
      {onTidy && (
        <div role="group" aria-label="Arrange">
          {onNewGroup && (
            <Button title="An empty group: drag tasks into it by their titles" onClick={onNewGroup}>
              New group
            </Button>
          )}
          <Button title="Puts all of it in the order of the app again. Groups stay." onClick={onTidy}>
            Tidy up
          </Button>
        </div>
      )}
      <div role="group" aria-label="Zoom">
        <IconButton icon="minus" label="Zoom out" title="Zoom out (⌘−)" onClick={() => onZoom(1 / 1.25)} />
        <Button ref={percent} className="percent" title="Full size" onClick={onFull} />
        <IconButton icon="plus" label="Zoom in" title="Zoom in (⌘+)" onClick={() => onZoom(1.25)} />
        <Button title="All of the map (⌘0)" onClick={() => onZoom(null)}>
          Fit
        </Button>
      </div>
    </div>
  );
}

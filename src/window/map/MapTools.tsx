// In the corner of the map: the list of all chats, what arranges the map, and the zoom.
import type { RefObject } from 'react';
import { Button, IconButton } from '../components/parts';

interface Props {
  percent: RefObject<HTMLButtonElement | null>; // how large the map shows: the map itself writes it with every step of a zoom
  covered: number; // by the side panel, at the right
  list: boolean; // the list of all chats is open
  onList?: () => void;
  onNewGroup?: () => void; // without these: nothing there can be grouped or moved, or there is no room
  onTidy?: () => void;
  onZoom(by: number | null): void; // null: all of the map
  onFull(): void;
}

export function MapTools({ percent, covered, list, onList, onNewGroup, onTidy, onZoom, onFull }: Props) {
  return (
    <div className="map-tools" style={{ marginRight: covered }} onClick={(e) => e.stopPropagation()}>
      {onList && (
        <div className="to-list">
          <Button aria-pressed={list} title={`${list ? 'Hide' : 'Show'} the list of all chats (⌘F finds one)`} onClick={onList}>
            Chats
          </Button>
        </div>
      )}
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

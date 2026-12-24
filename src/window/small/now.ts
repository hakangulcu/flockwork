// Whether the window is the small one: the app beside the editor (SmallWindow.tsx). Its width alone says so.
import { createContext } from 'react';
import { SMALL_BELOW } from '../../shared/small';

// inner: the width of the page, in whole pixels of a page that is zoomed.
export const isSmall = (inner: number, zoom = 1): boolean => (inner + 1) * zoom <= SMALL_BELOW;

// True for all of the whole window while the small one shows: it stays behind it as it was, asks nothing and draws nothing.
export const Behind = createContext(false);

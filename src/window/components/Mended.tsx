// What cannot be drawn takes only its own part of the window away: the tabs stay, and the user can show it again. The error
// goes where every other one of the window goes, to the app's log.
import { Component, type ReactNode } from 'react';
import { Actions, Button, Empty } from './parts';

// at: what shows there. Another page or project is tried at once. onAgain: he tries it again, so what may have broken it goes first.
export class Mended extends Component<{ at: string; onBroken(is: boolean): void; onAgain?(): void; children: ReactNode }, { broken: boolean }> {
  override state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  override componentDidCatch(error: unknown) {
    this.props.onBroken(true);
    reportError(error);
  }
  override componentDidUpdate(was: { at: string }, { broken }: { broken: boolean }) {
    if (this.state.broken && was.at !== this.props.at) this.setState({ broken: false });
    if (broken && !this.state.broken) this.props.onBroken(false);
  }
  override render() {
    if (!this.state.broken) return this.props.children;
    return (
      <Empty role="alert" title="This part of the window could not be drawn">
        <p>Your chats go on working.</p>
        <Actions>
          <Button kind="filled" onClick={() => (this.props.onAgain?.(), this.setState({ broken: false }))}>
            Show it again
          </Button>
        </Actions>
      </Empty>
    );
  }
}

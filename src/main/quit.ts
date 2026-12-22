// What the app asks before it quits or restarts.

export interface QuitQuestion {
  message: string;
  detail: string;
  buttons: [go: string, stay: string];
  defaultId: 0 | 1;
}

// chats: so many have work that the quit stops. unsaved: changes in Settings that nobody saved. null: nothing would be lost.
export function quitQuestion({ chats, unsaved, restart }: { chats: number; unsaved: boolean; restart: boolean }): QuitQuestion | null {
  const leave = restart ? 'restart' : 'quit';
  if (chats > 0) {
    return {
      message: `Stop the work in ${chats} ${chats === 1 ? 'chat' : 'chats'} and ${leave}?`,
      detail:
        `Chats can be continued when ${restart ? 'the app is back' : 'you open the app again'}. A !command that runs is ended for good.` +
        (unsaved ? ' What you changed in Settings is not saved yet and would be lost.' : ''),
      buttons: [`Stop and ${leave}`, 'Cancel'],
      defaultId: 0,
    };
  }
  if (!unsaved) return null;
  return {
    message: `${restart ? 'Restart' : 'Quit'} without saving Settings?`,
    detail: 'What you changed there is not saved yet and would be lost.',
    buttons: [`${restart ? 'Restart' : 'Quit'} without saving`, 'Cancel'],
    defaultId: 1,
  };
}

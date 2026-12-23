// What a new user does first: an account that can run a chat, a folder to work in, then a chat.
import type { Model } from '../../model';

export type Step = 'install' | 'signin' | 'project' | 'chat';

export function firstStep(model: Model): Step {
  if (!model.usableAccounts.length) return model.accounts.some((a) => a.provider !== 'local' && a.installed !== false) ? 'signin' : 'install';
  return model.ownProjects.length ? 'chat' : 'project';
}

// What a new chat waits for: also where there are projects already, no folder helps while no account can run it.
export const beforeNewChat = (model: Model): Step => (model.offline ? (model.ownProjects.length ? 'chat' : 'project') : firstStep(model));
export const ACCOUNT_FIRST = {
  install: 'First install Claude Code or the Antigravity CLI: a chat runs through one of them.',
  signin: 'First sign in to an account: a chat runs on it.',
};

// The first steps show in place of a page as long as nothing at all is there to be shown on it.
export const isNew = (model: Model): boolean => !model.chats.length && !model.offline && firstStep(model) !== 'chat';

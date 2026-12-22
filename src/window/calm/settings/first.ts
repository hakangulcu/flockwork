// What a new user does first: an account that can run a chat, a folder to work in, then a chat.
import type { Model } from '../../model';

export type Step = 'install' | 'signin' | 'project' | 'chat';

export function firstStep(model: Model): Step {
  if (!model.usableAccounts.length) return model.accounts.some((a) => a.provider !== 'local' && a.installed !== false) ? 'signin' : 'install';
  return model.ownProjects.length ? 'chat' : 'project';
}

// The first steps show in place of a page as long as nothing at all is there to be shown on it.
export const isNew = (model: Model): boolean => !model.chats.length && !model.offline && firstStep(model) !== 'chat';

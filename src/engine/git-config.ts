// Settings that the app gives to git for one process, by its environment: no file of the user and no repository is written.
//
// After a commit, a merge or a fetch git tidies up its store by itself, in the background. In git 2.54 that part does not hold the
// lock, so several chats that commit into one repository can make it delete commits (mended in 2.55.0).

// What sets these too, after those that `env` has already. Later ones win.
export function gitConfig(settings: readonly (readonly [key: string, value: string])[], env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const first = Number(env.GIT_CONFIG_COUNT) || 0;
  const added = settings.flatMap(([key, value], i) => [[`GIT_CONFIG_KEY_${first + i}`, key], [`GIT_CONFIG_VALUE_${first + i}`, value]]);
  return { ...Object.fromEntries(added), GIT_CONFIG_COUNT: String(first + settings.length) };
}

// For the engine's own git: it never tidies up. Older ones know only gc.auto.
export const NEVER_TIDIES = [['maintenance.auto', 'false'], ['gc.auto', '0']] as const;

// The git that a chat finds.
export interface ChatsGit {
  version: string | null; // null: it did not say
  userSays: boolean; // the user's own config says whether it tidies up by itself, or how: that stays
}
export const USER_SAYS = '^(maintenance\\.auto(detach)?|gc\\.autodetach)$';

// For the git that a chat or a command of the user's calls: 2.54 tidies up in the foreground, where the lock holds. No other
// version is told so: an older one can take minutes for it, and a later one is mended.
let inFront = false;
export const chatsUseGit = (git?: ChatsGit): void => void (inFront = !!git && !git.userSays && /^2\.54\b/.test(git.version ?? ''));
export const chatGitConfig = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => (inFront ? gitConfig([['maintenance.autoDetach', 'false']], env) : {});

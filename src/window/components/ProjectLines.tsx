// A project in Settings: where its new tasks start from, and what each of their worktrees gets.
import { useEffect, useState } from 'react';
import type { Project } from '../../shared/protocol';
import { literal } from '../literal';
import { clock, shortPath, type Model } from '../model';
import { shown } from '../requestAbout';
import { OTHER_FOLDER, ownAsk, type TrustAsk } from '../trust';
import { RequestButton } from './AllowButton';
import { BranchPicker } from './BranchPicker';
import type { Run } from './chat';
import { Line } from './line';
import { Actions, Button, Input, Textarea } from './parts';

export type ProjectDraft = ReturnType<typeof useProjectDraft>;

// Nothing counts before it is saved.
export function useProjectDraft(p: Project | undefined, run: Run) {
  const saved = { base: p?.baseBranch ?? '', setup: p?.setupCommand ?? '', files: p?.copyFiles.join('\n') ?? '' };
  const [d, setDraft] = useState(saved);
  const savedKey = JSON.stringify(saved);
  useEffect(() => setDraft(saved), [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const files = d.files.split('\n').map((f) => f.trim()).filter(Boolean);
  return {
    d,
    set: (patch: Partial<typeof d>) => setDraft({ ...d, ...patch }),
    dirty: !!p && !p.found && (d.base.trim() !== p.baseBranch || (d.setup.trim() || null) !== p.setupCommand || files.join('\n') !== p.copyFiles.join('\n')),
    reset: () => setDraft(saved),
    async save(): Promise<boolean> {
      if (!p || !d.base.trim()) return false;
      try {
        await run({ type: 'update_project', projectId: p.id, baseBranch: d.base.trim(), setupCommand: d.setup.trim() || null, copyFiles: files }, 'Project settings saved');
        return true;
      } catch {
        return false;
      }
    },
  };
}

export function ProjectLines({ p, draft: { d, set }, run }: { p: Project; draft: ProjectDraft; run: Run }) {
  return (
    <>
      <Line setting="baseBranch" words="They start from" about={`Each new task gets its own branch, made from the newest ${d.base} (the remote's, if there is one). The New task dialog can choose another.`} error={d.base.trim() ? null : 'Name the branch they start from.'}>
        <BranchPicker run={run} from={{ projectId: p.id }} value={d.base} onChange={(base) => set({ base })} />
      </Line>
      <Line
        setting="setupCommand"
        words="First, this command runs in the new worktree"
        about="With your login shell. What it prints goes to the task's log, and the chats of the task start after it."
      >
        <Input aria-label="Setup command" placeholder="None, e.g. npm ci" value={d.setup} onChange={(e) => set({ setup: e.target.value })} />
      </Line>
      <Line
        setting="copyFiles"
        words="These files are copied into it"
        about="Paths inside the repository, one on each line. Useful for files that git ignores."
        below={<Textarea rows={2} aria-label="Files to copy" placeholder={'None, one path per line, e.g.\n.env'} value={d.files} onChange={(e) => set({ files: e.target.value })} />}
      />
    </>
  );
}

// His trust in it. The button only opens the question (Trust.tsx), as a task or a chat does. It is taken back at once, without Save.
export function TrustLine({ p, model, run, onTrust }: { p: Project; model: Model; run: Run; onTrust(ask: TrustAsk): void }) {
  if (p.tooWide) return <p className="note">Its folder holds your home folder, so it cannot be trusted as a whole. You answer each chat in its terminal.</p>;
  if (!p.trusted) {
    const ask = ownAsk(model, p);
    const waits = `${p.otherFolder ? `${OTHER_FOLDER} ` : ''}Until you trust it, the app starts no task in it. It also does not look at its branches for what nobody told you, even when that look is on in Settings > Chats. A chat or a task that needs your trust asks you for it as well.`;
    return (
      <Line words={p.otherFolder ? 'You do not trust this project any more' : 'You have not trusted this project'} about={waits} hint={waits}>
        <RequestButton requestKey={`${p.id}:ask`} disabled={!ask} onPress={() => ask && onTrust(ask)}>
          Trust
        </RequestButton>
      </Line>
    );
  }
  const { at } = p.trusted;
  const since = `${new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, ${clock(at, Date.parse(at))}`;
  const means = `Since ${since}. Files in ${literal(shown(p.repoPath))} can run code without asking you. If you take it back, the app answers no more for you, and what runs in the folder of Switches ends. Claude Code and Antigravity remember by themselves the folders they know, and do not ask there again.`;
  return (
    <Line words="You trust this project" about={means} hint={means}>
      <RequestButton requestKey={`${p.id}:trust`} onPress={() => void run({ type: 'trust_project', projectId: p.id, on: false }, `${p.name} is not trusted any more. Chats that run go on.`).catch(() => {})}>
        Take it back
      </RequestButton>
    </Line>
  );
}

// A folder that shows only while a chat is open in it.
export function FoundLines({ p, run, onRemove }: { p: Project; run: Run; onRemove(): void }) {
  return (
    <>
      <p className="note">
        {shortPath(p.repoPath)} is here because a chat is open in this folder, and it leaves with the last one. Make it a project to have tasks and chats in it. That changes nothing in the folder.
      </p>
      <Actions>
        <Button kind="filled" onClick={() => void run({ type: 'create_project', name: p.name, repoPath: p.repoPath, baseBranch: p.baseBranch }, `Added ${p.name}`).catch(() => {})}>
          Make it a project
        </Button>
        <Button title="Its chats leave the map, and new ones in this folder do not show" onClick={onRemove}>
          Do not show it
        </Button>
      </Actions>
    </>
  );
}

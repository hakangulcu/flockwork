// Which editor and which terminal a task or a chat opens in: a line for each kind the user has more than one of.
import type { Model } from '../model';
import type { Run } from './chat';
import { Choose } from './choose';
import { Line } from './line';

export function OpenWithLines({ model, run }: { model: Model; run: Run }) {
  const w = model.app.openWith;
  if (!w) return null;
  return ([['editor', 'Branches, chats and changed files open in this editor', w.editors, w.editor], ['terminal', 'Branches and chats open in this terminal', w.terminals, w.terminal]] as const).map(
    ([kind, words, all, now]) =>
      all.length > 1 && (
        <Line key={kind} setting="set_open_with" words={words}>
          <Choose menu={kind === 'editor' ? 'Editor' : 'Terminal'} value={now} options={all.map((x) => ({ value: x.id as string | null, label: x.name }))} onChoose={(program) => void (program && run({ type: 'set_open_with', kind, program }).catch(() => {}))} />
        </Line>
      ),
  );
}

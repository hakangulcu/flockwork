// What stands below the line "Switches" in Settings: for each project whose folder would go with Save, or stayed after it.
import { useState } from 'react';
import type { MixState } from '../../shared/protocol';
import type { Run } from '../components/chat';
import { Button } from '../components/parts';
import { literal } from '../literal';
import { effectiveRules, shortPath, type Model } from '../model';
import type { RuleDraft } from '../ruleDraft';
import { sameScope } from '../state/reducer';
import { Parts } from './parts';
import { TakeAway } from './TakeAway';
import { inFiles, type Part } from './words';

// stays: they are off, and the app did not take the folder away: he says what becomes of it. saved, draft: whether they are on there.
export function leftOf(mix: MixState, product: string, saved: boolean, draft: boolean): { words: Part[]; stays: boolean } | null {
  if (!mix.folder) return null;
  if (saved) {
    if (draft) return null;
    const runs = mix.run?.is === 'running' || mix.run?.is === 'waits';
    return { words: [`When you save, ${runs ? `${product} stops and the folder of Switches goes` : `the folder of Switches for ${product} goes`}. No task and no branch is touched.`], stays: false };
  }
  if (mix.doing === 'merge') return { words: [`${product} merges now. The folder of Switches goes after that.`], stays: false };
  if (mix.doing) return null;
  const stays = `The folder of Switches for ${product} stays`;
  if (mix.loses.length) return { words: [`${stays}: `, { b: inFiles(mix.loses) }, ` ${mix.loses.length === 1 ? 'is' : 'are'} only there.`], stays: true };
  return { words: [mix.problem ? `${stays}: it is not as the app left it.` : `${stays}.`], stays: true };
}

export function LeftFolders({ model, rules, run }: { model: Model; rules: RuleDraft; run: Run }) {
  const { scope, d } = rules;
  const drafted = [...model.app.rules.filter((r) => !sameScope(r.scope, scope)), d];
  return model.ownProjects
    .filter((p) => scope.level === 'app' || (scope.level === 'project' && scope.projectId === p.id))
    .map((p) => {
      const mix = model.app.mixes?.find((m) => m.projectId === p.id);
      const left = mix && leftOf(mix, literal(p.name), effectiveRules(model.app.rules, p.id, null).switches, effectiveRules(drafted, p.id, null).switches);
      if (!left) return null;
      if (left.stays) return <Stays key={p.id} mix={mix} product={literal(p.name)} words={left.words} run={run} />;
      return (
        <p key={p.id} className="mx-then">
          <Parts of={left.words} />
        </p>
      );
    });
}

function Stays({ mix, product, words, run }: { mix: MixState; product: string; words: Part[]; run: Run }) {
  const [away, setAway] = useState(false);
  const [error, setError] = useState('');
  const bridge = globalThis.window?.orchestrator;
  return (
    <div className="mx-stays">
      <p title={literal(mix.problem?.replaceAll('`', '') ?? mix.loses.join('\n')) || undefined}>
        <Parts of={words} />
        <span title={literal(mix.folder!)}>{literal(shortPath(mix.folder!))}</span>
        {error && <em role="alert">{error}</em>}
      </p>
      {bridge && (
        <Button type="button" onClick={() => void bridge.openProduct(mix.projectId, 'folder').catch(() => setError('It did not open in Finder.'))}>
          Open in Finder
        </Button>
      )}
      <Button type="button" onClick={() => setAway(true)}>
        Take it away…
      </Button>
      {away && <TakeAway mix={mix} product={product} send={(body) => run(body, false)} onClose={() => setAway(false)} />}
    </div>
  );
}

// Whether a project has the page of Switches: what he set for it, else for the whole app, and else yes. The earlier look has none.
import type { Id } from '../../shared/protocol';
import { effectiveRules, type Model } from '../model';
import { NEXT } from '../state/pages';

export function switchesOn(model: Model, projectId: Id | null): boolean {
  const project = model.project(projectId ?? undefined);
  return NEXT && !!project && !project.found && effectiveRules(model.app.rules, projectId, null).switches;
}

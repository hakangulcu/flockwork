import { trails } from '../../data/trails.js';

export const allTrails = () => trails;

export function trailOf(id) {
  const trail = trails.find((t) => t.id === id);
  if (!trail) throw new Error(`There is no trail ${id}`);
  return trail;
}

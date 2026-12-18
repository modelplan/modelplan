// SPDX-License-Identifier: MIT

interface Effort {
  effort: string;
  ability?: number | null;
  cost?: number | null;
  star?: boolean;
}

/** D640/D515: a published recommendation wins; otherwise use the highest
 * ability with a cost, breaking an ability tie by lower cost. */
export function displayEffort<T extends Effort>(model: { efforts: readonly T[]; recommended: string }) {
  const available = model.efforts.filter(effort => effort.ability != null && effort.cost != null);
  const star = available.find(effort => effort.star || effort.effort === model.recommended);
  if (star) return { effort: star, isStar: true };
  const top = available.reduce<T | null>((best, effort) => !best || effort.ability! > best.ability! ||
    (effort.ability === best.ability && effort.cost! < best.cost!) ? effort : best, null);
  return { effort: top, isStar: false };
}

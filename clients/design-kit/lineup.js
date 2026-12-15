// SPDX-License-Identifier: MIT
// Reference computation for lineup-v1. Clients render the published verdicts.
export const LINEUP_TIE = 0.815;

// Derived star trade-off vertices, as [absolute cost weight, log2 cost weight].
const RECORDED_VERTICES = [
  [6.4679370512770085, 0],
  [11.76568659006831, 0],
  [4.314913973539281, 2.8864247910996044],
];
const DISPLAY_VERTICES = [
  [5.2713686967907645, 0],
  [9.589034570905683, 0],
  [3.516654888434513, 2.3524362047461826],
];

function compare(a, b) {
  return a.cost - b.cost || b.ability - a.ability || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function bestValue(frontier, tie) {
  const vertices = tie === 1 ? RECORDED_VERTICES : DISPLAY_VERTICES;
  const regrets = frontier.map(() => 0);
  for (const [a, b] of vertices) {
    const utilities = frontier.map(({ ability, cost }) => ability - a * cost - b * Math.log2(cost));
    const maxUtility = Math.max(...utilities);
    utilities.forEach((utility, i) => {
      if (utility < maxUtility) regrets[i] = Math.max(regrets[i], maxUtility - utility);
    });
  }
  // The frontier is already ordered by cost, ability and ID for equal regret.
  return frontier[regrets.indexOf(Math.min(...regrets))];
}

export function lineup(members, tie = LINEUP_TIE) {
  if (new Set(members.map(({ id }) => id)).size !== members.length) {
    throw new Error("duplicate_lineup_model");
  }

  const rows = [];
  const incomplete = [];
  for (const { id, ability, cost } of members) {
    if (Number.isFinite(ability) && Number.isFinite(cost) && cost > 0) {
      rows.push({ id, ability, cost, costRelative: 0, tags: [], dominatedBy: null });
    } else {
      incomplete.push({ id, status: "incomplete", tags: [], dominatedBy: null });
    }
  }
  if (rows.length < 2) return null;

  const sorted = [...rows].sort(compare);
  const base = sorted[0];
  const maxAbility = Math.max(...rows.map(({ ability }) => ability));
  const strongest = sorted.find(({ ability }) => ability >= maxAbility - tie);
  for (const row of rows) {
    row.costRelative = row.cost / base.cost;
    const dominator = sorted.find((other) =>
      (other.cost < row.cost && other.ability >= row.ability - tie) ||
      (other.cost === row.cost && other.ability > row.ability),
    );
    if (dominator) {
      const kind = Math.abs(dominator.ability - row.ability) <= tie ? "equivalent" : "weaker";
      row.dominatedBy = { id: dominator.id, kind };
    }
  }
  const frontier = sorted.filter(({ dominatedBy }) => !dominatedBy);
  const best = bestValue(frontier, tie);
  base.tags.push("cheapest");
  strongest.tags.push("strongest");
  if (best) best.tags.push("best_value");
  for (const row of rows) {
    if (row.dominatedBy) {
      row.tags.push(row.dominatedBy.kind === "equivalent" ? "equivalent_costlier" : "dominated");
    }
  }

  return {
    method: "lineup-v1",
    tie,
    baseline: base.id,
    frontier: frontier.map(({ id }) => id),
    steps: frontier.slice(1).map((to, i) => ({
      from: frontier[i].id,
      to: to.id,
      abilityDelta: to.ability - frontier[i].ability,
      costRatio: to.cost / frontier[i].cost,
    })),
    members: [...rows, ...incomplete],
  };
}

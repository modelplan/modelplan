// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import fixture from "../../cli/internal/lineup/testdata/lineup-v1.json" with { type: "json" };
import { lineup } from "./lineup.js";

for (const { name, members, expect } of fixture.cases) {
  test(`shared Go/JS fixture: ${name}`, () => {
    assert.deepEqual(lineup(members, fixture.tie), expect);
  });
}

const tags = (members) => Object.fromEntries(lineup(members).members.map(({ id, tags }) => [id, tags]));

test("the star trade-off can pick the cheapest, a middle or the strongest model", () => {
  const zhipu = tags([
    { id: "glm-5.3", ability: 32.1, cost: 4.55 },
    { id: "glm-5.3-flash", ability: 27.6, cost: 0.46 },
  ]);
  assert.deepEqual(zhipu["glm-5.3"], ["strongest"]);
  assert.deepEqual(zhipu["glm-5.3-flash"], ["cheapest", "best_value"]);

  const anthropic = tags([
    { id: "fable", ability: 55.2, cost: 3.97 },
    { id: "haiku", ability: 31.9, cost: 0.46 },
    { id: "opus", ability: 48.1, cost: 2.5 },
    { id: "sonnet", ability: 41.7, cost: 1.39 },
  ]);
  assert.deepEqual(anthropic.fable, ["strongest"]);
  assert.deepEqual(anthropic.sonnet, ["best_value"]);

  const google = tags([
    { id: "neon", ability: 55.1, cost: 2.09 },
    { id: "hydrogen", ability: 40.7, cost: 0.92 },
  ]);
  assert.deepEqual(google.neon, ["strongest", "best_value"]);
});

test("only frontier models can win best value", () => {
  assert.deepEqual(tags([
    { id: "a", ability: 40, cost: 1 },
    { id: "twin", ability: 40.5, cost: 1.05 },
    { id: "b", ability: 30, cost: 3 },
  ]), { a: ["cheapest", "strongest", "best_value"], twin: ["equivalent_costlier"], b: ["dominated"] });
});

test("equal regret follows cost, descending ability and ID order", () => {
  assert.deepEqual(tags([
    { id: "b", ability: 40, cost: 1 },
    { id: "a", ability: 40, cost: 1 },
  ]), { b: [], a: ["cheapest", "strongest", "best_value"] });
});

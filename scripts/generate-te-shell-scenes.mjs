// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const material = new URL('../desktop/official-visuals/te-shell/', import.meta.url);
const source = new URL('deck-scene.source.json', material);
const paths = 'Sources/ModelPlanTEShellVisuals/Scenes/';
const license = 'LicenseRef-ModelPlan-Visuals-1.0';

export const METAL_SCENE_OUTPUTS = {
  silverScene: fileURLToPath(new URL(paths + 'silver.scene.json', material)),
  blackScene: fileURLToPath(new URL(paths + 'black.scene.json', material)),
};

function section16Radius(radii, { WALL89, SEAL89, PRINT89 }) {
  const [outside] = radii;
  const cuts = [0, WALL89, WALL89 + SEAL89, WALL89 + SEAL89 + PRINT89];
  assert.ok(radii.length === cuts.length && radii.every((radius, i) =>
    Number.isFinite(radius) && radius > 0 && Math.abs(radius - (outside - cuts[i])) < 1e-8
  ), 'TE LCD radii must follow the four section 16 contours');
  return outside;
}

function largeLCD(wells, count) {
  const openings = [];
  for (let i = 0; i < count * 4; i += 4) {
    const material = wells[i + 2], glass = wells[i + 3];
    if (material === 7 && glass >= 3.5) openings.push(i);
  }
  assert.equal(openings.length, 1, 'the Deck scene must have exactly one large LCD opening');
  return openings[0];
}

/** The D26 capture with the approved hull finish on top; later layers win. */
function finishValues(captured, theme, kind) {
  const layers = [captured, captured.finishes[theme], captured.hull, captured.hull.finishes[theme]].map(layer => layer[kind]);
  return Object.assign({}, ...layers);
}

export function buildMetalScenes(shared, prototypeSHA256) {
  const captured = JSON.parse(readFileSync(source, 'utf8'));
  assert.equal(captured.prototypeSHA256, prototypeSHA256, 'Metal geometry and TE parameters come from different snapshots');
  const { WALL89, SEAL89, PRINT89, CAST89, SLOT89 } = shared.shaderConstants;
  const [edge0, edge1] = shared.light89Smoothstep;
  const sharedValues = {
    'light.edge0': edge0,
    'light.edge1': edge1,
    'lcd.wall': WALL89,
    'lcd.seal': SEAL89,
    'lcd.print': PRINT89,
    'pocket.cast': CAST89,
    'pocket.slot': SLOT89,
  };
  assert.ok(Object.values(sharedValues).every(Number.isFinite), 'missing TE scene parameter');
  const outer = section16Radius(shared.lcdRadii, shared.shaderConstants);
  const { source: hullSource, pageSHA256, finishesSHA256, deckSHA256, referenceSHA256, surfaces } = captured.hull;
  const outputs = {};
  for (const theme of ['silver', 'black']) {
    const uniforms = finishValues(captured, theme, 'uniforms');
    const wells = uniforms.uWP.slice();
    const lcd = largeLCD(wells, uniforms.uNW[0]);
    assert.equal(wells[lcd], null, 'large LCD radius belongs to the shared parameter table');
    wells[lcd] = outer;
    uniforms.uWP = wells;

    const material = finishValues(captured, theme, 'params');
    const changes = Object.fromEntries(['glance', 'widget', 'window'].map(surface => [surface, surfaces[surface][theme]]));
    for (const values of Object.values(changes)) for (const [name, value] of Object.entries(values)) {
      assert.notEqual(value, material[name], name + ' repeats the Deck value');
    }
    for (const name of Object.keys(sharedValues)) assert.equal(material[name], null, name + ' belongs to the shared parameter table');
    const scene = {
      'SPDX-License-Identifier': license,
      generated: 'desktop/shared/te/params/generate.mjs',
      theme,
      source: captured.source,
      prototypeSHA256,
      hull: { source: hullSource, pageSHA256, finishesSHA256, deckSHA256, referenceSHA256 },
      browser: captured.browser,
      size: captured.size,
      pixels: captured.pixels,
      dpr: captured.dpr,
      uniforms: Object.fromEntries(Object.keys(uniforms).sort().map(key => [key, uniforms[key]])),
      params: { ...material, ...sharedValues },
      // What Glance, the edge widget and the Settings windows change in those params.
      surfaces: changes,
    };
    outputs[theme + 'Scene'] = JSON.stringify(scene, null, 1) + '\n';
  }
  return outputs;
}

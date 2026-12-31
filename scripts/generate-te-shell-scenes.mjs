// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const material = new URL('../desktop/official-visuals/te-shell/', import.meta.url);
const source = new URL('deck-scene.source.json', material);
const paths = 'Sources/ModelPlanTEShellVisuals/Scenes/';
const license = 'LicenseRef-ModelPlan-Visuals-1.0';

export const METAL_SCENE_OUTPUTS = {
  aluminium: fileURLToPath(new URL('Sources/ModelPlanTEShellVisuals/TEAluminium.generated.swift', material)),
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

// The strip, shadows and CPU fallbacks also work without Metal or a scene bundle.
function appKit(hull) {
  // Facing of each outward normal in drawing coordinates, clockwise from the top.
  const [x, y] = hull.uniforms.uLight;
  const fade = hull.params['edge.rimTransition'], min = hull.params['edge.rimMin'];
  const rimGain = [-y, x, y, -x].map(facing => {
    const t = Math.max(0, Math.min(1, (facing + fade) / (2 * fade)));
    return min + (1 - min) * t * t * (3 - 2 * t);
  });
  const lines = [
    '// SPDX-License-Identifier: ' + license,
    '// Generated from deck-scene.source.json. Do not edit by hand.',
    'import AppKit', '',
    'public struct TEAluminium: Sendable {',
    '  public struct Shadow: Sendable {',
    '    public let x, y, sigma, alpha: CGFloat',
    '  }',
    '  public let top, middle, bottom, glass, grip, rim, blackLit, lip, grey: NSColor',
    '  public let key, contact, ambient: Shadow',
    `  public static let rimGain: [CGFloat] = [${rimGain.join(', ')}]`,
    `  public static let pressedFace: CGFloat = ${hull.pressedOverlay.face}`,
    `  public static let pressedLip: CGFloat = ${hull.pressedOverlay.lip}`,
    `  public static let pressedDepth: CGFloat = ${hull.pressedOverlay.depth}`,
    '  public static func finish(dark: Bool) -> Self { dark ? black : silver }',
  ];
  for (const [theme, { uniforms: u, params: p, shadow, widgetGrip }] of Object.entries(hull.finishes)) {
    // Swift's memberwise initializer follows the stored property order.
    const fields = {
      top: u.uTop, middle: u.uMiddle, bottom: u.uBottom, glass: u.uGlass,
      grip: widgetGrip, rim: u.uRim, blackLit: u.uBlackLit, lip: u.uLip,
    };
    const color = ([r, g, b], alpha = 1) => `NSColor(srgbRed: ${r} / 255, green: ${g} / 255, blue: ${b} / 255, alpha: ${alpha})`;
    const cast = ([x, y, sigma, alpha]) => `Shadow(x: ${x}, y: ${y}, sigma: ${sigma}, alpha: ${alpha})`;
    const key = ['x', 'y', 'sigma'].map(k => hull.params['shadow.key.' + k]);
    const opacity = { rim: p['edge.rimAlpha'], lip: p['lip.alpha'] };
    lines.push(`  private static let ${theme} = TEAluminium(`,
      ...Object.entries(fields).map(([k, rgb]) => `    ${k}: ${color(rgb, opacity[k])},`),
      `    grey: ${color(u.uGreyTop.map((v, i) => (v + u.uGreyBottom[i]) / 2))},`,
      `    key: ${cast([...key, p['shadow.key.alpha']])},`,
      `    contact: ${cast(shadow[0])}, ambient: ${cast(shadow[1])})`);
  }
  return [...lines, '}', ''].join('\n');
}

export function buildMetalScenes(shared, prototypeSHA256, deckPrint) {
  const captured = JSON.parse(readFileSync(source, 'utf8'));
  assert.equal(captured.prototypeSHA256, prototypeSHA256, 'Metal geometry and TE parameters come from different snapshots');
  const { WALL89, SEAL89, PRINT89, SLOT89 } = shared.shaderConstants;
  const [edge0, edge1] = shared.light89Smoothstep;
  const sharedValues = {
    'light.edge0': edge0,
    'light.edge1': edge1,
    'lcd.wall': WALL89,
    'lcd.seal': SEAL89,
    'lcd.print': PRINT89,
    'pocket.slot': SLOT89,
    // Approved silver picture, bare plate deviation at 1x divided by its native 2x deviation.
    'grain.scale1x': 1.96 / 3.24,
  };
  assert.ok(Object.values(sharedValues).every(Number.isFinite), 'missing TE scene parameter');
  const outer = section16Radius(shared.lcdRadii, shared.shaderConstants);
  const { source: hullSource, pageSHA256, finishesSHA256, deckSHA256, referenceSHA256 } = captured.hull;
  const outputs = { aluminium: appKit(captured.hull) };
  for (const theme of ['silver', 'black']) {
    const finish = captured.hull.finishes[theme];
    const uniforms = { ...captured.uniforms, ...captured.hull.uniforms, ...finish.uniforms };
    uniforms.uTrackLine = deckPrint[theme].rangeLine;
    const wells = uniforms.uWP.slice();
    const lcd = largeLCD(wells, uniforms.uNW[0]);
    assert.equal(wells[lcd], null, 'large LCD radius belongs to the shared parameter table');
    wells[lcd] = outer;
    uniforms.uWP = wells;

    const material = { ...captured.hull.params, ...finish.params };
    for (const name of Object.keys(sharedValues)) assert.ok(!Object.hasOwn(material, name), name + ' belongs to the shared parameter table');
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
      params: { ...sharedValues, ...material },
    };
    outputs[theme + 'Scene'] = JSON.stringify(scene, null, 1) + '\n';
  }
  return outputs;
}

// SPDX-License-Identifier: MIT
// The six scripted interactions of the fidelity harness (D815). Targets are part ids from desktop/cockpit/tools/te-proto-diff-parts.json,
// so the same script runs on the prototype and the TE skin. trace steps record the canonical trace (lit lamps, pressed keys, selected
// effort, small-LCD text, time-slider position); frame:true marks the step after which pixel frames are taken at FRAME_TIMES.
export const FRAME_TIMES = [0, 40, 80, 160];
const T = label => ({ op: 'trace', label });

export const SCENARIOS = [
  { id: 'press-release', fixture: 'normal', title: 'press and release a subscription key', frameCrop: 'key-sub-2',
    steps: [T('rest'), { op: 'down', part: 'key-sub-2', frame: true }, T('down'), { op: 'advance', ms: 40 }, { op: 'up' }, T('up'), { op: 'advance', ms: 200 }, T('settled')] },
  { id: 'press-cancel', fixture: 'normal', title: 'press a key, then the pointer is cancelled', frameCrop: 'key-sub-2',
    steps: [T('rest'), { op: 'down', part: 'key-sub-2', frame: true }, T('down'), { op: 'cancel' }, { op: 'advance', ms: 200 }, T('after-cancel')] },
  { id: 'right-click', fixture: 'normal', title: 'right-click a subscription key', frameCrop: 'key-sub-2',
    steps: [T('rest'), { op: 'click', part: 'key-sub-2', button: 'right', frame: true }, { op: 'advance', ms: 200 }, T('after-right-click')] },
  { id: 'page-turn', fixture: 'multi-page', title: 'turn the subscription key page', frameCrop: 'key-next',
    steps: [T('rest'), { op: 'click', part: 'key-next', frame: true }, { op: 'advance', ms: 300 }, T('page-2'), { op: 'click', part: 'key-next' }, { op: 'advance', ms: 300 }, T('page-1-again')] },
  { id: 'knob-drag-hold', fixture: 'normal', title: 'drag the knob across two detents, hold to compare, release', frameCrop: 'knob',
    steps: [T('rest'), { op: 'down', part: 'knob', frame: true }, { op: 'moveBy', dy: -30 }, T('one-detent'), { op: 'moveBy', dy: -30 }, T('two-detents'), { op: 'up' }, { op: 'advance', ms: 300 }, T('released'),
      { op: 'down', part: 'knob' }, { op: 'advance', ms: 400 }, T('held'), { op: 'up' }, { op: 'advance', ms: 300 }, T('hold-released')] },
  { id: 'time-slider', fixture: 'normal', title: 'drag the time tape between its events and release', frameCrop: 'time-slider', range: '7d',
    // L-02: this position is outside the snap radius of each event in the normal scenario.
    steps: [T('rest'), { op: 'tapeDown', at: 0.1, frame: true }, { op: 'tapeTo', at: 61.4 / 168 }, T('dragging'), { op: 'up' }, T('released'), { op: 'advance', ms: 500 }, T('settled')] },
  // fixture states (D815 review macrevb-1798-2): each state the prototype can show runs on both sides and its rest state is compared as a result;
  // stale has no prototype state, so it runs as a scenario that reports the gap.
  ...['pending-consent', 'read-failed', 'stale', 'warning', 'exhausted'].map(fixture => ({ id: 'state-' + fixture, fixture, restIsResult: true,
    title: 'the ' + fixture + ' state: lamps at rest, then select the first plan', steps: [T('rest'), { op: 'click', part: 'key-sub-1' }, { op: 'advance', ms: 200 }, T('selected')] })),
];

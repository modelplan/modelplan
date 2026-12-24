// SPDX-License-Identifier: MIT
// Markdown and HTML reports of a fidelity run (D815): every difference between the prototype and the skin, with images.
const cell = v => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const esc = v => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function comparedStates(r) {
  return r.scenarios.map(s => {
    const labels = Object.keys(s.traces?.proto ?? {}).filter(label => Object.hasOwn(s.traces?.skin ?? {}, label));
    return [s.id, s.fixture, labels.join(', ') || 'No paired traces'];
  });
}

export function renderMarkdown(r) {
  const L = ['# TE prototype fidelity report', '',
    '- submitted revision: ' + r.meta.revision,
    '- prototype snapshot SHA-256: ' + r.meta.snapshot + (r.meta.tokensMatchSnapshot === false ? ' (params.json was extracted from ANOTHER snapshot)' : ''),
    '- finish: ' + r.meta.theme + ', frames at ' + r.meta.frameTimes.join('/') + ' ms of virtual time, rendered ' + r.meta.when, ''];
  L.push('## Compared states', '', '| scenario | fixture | paired trace states |', '|---|---|---|');
  for (const row of comparedStates(r)) L.push('| ' + row.map(cell).join(' | ') + ' |');
  L.push('');
  const traceRows = r.scenarios.flatMap(s => s.rows);
  L.push('## Interaction trace differences (' + traceRows.length + ')', '');
  if (!traceRows.length) L.push('None.', '');
  else { L.push('| scenario | step | aspect | prototype | skin | note |', '|---|---|---|---|---|---|'); for (const d of traceRows) L.push('| ' + [d.scenario, d.step, d.aspect, d.proto, d.skin, d.note].map(cell).join(' | ') + ' |'); L.push(''); }
  const restRows = r.scenarios.flatMap(s => s.rest ?? []);
  L.push('## Fixture differences at rest (' + restRows.length + ', context: the two sides start from similar, not identical, data)', '');
  if (!restRows.length) L.push('None.', '');
  else { L.push('| scenario | aspect | prototype | skin |', '|---|---|---|---|'); for (const d of restRows) L.push('| ' + [d.scenario, d.aspect, d.proto, d.skin].map(cell).join(' | ') + ' |'); L.push(''); }
  L.push('## Frames (pixel diff of the interacting part)', '');
  const frames = r.scenarios.flatMap(s => s.frames.map(f => ({ ...f, scenario: s.id })));
  if (!frames.length) L.push('None.', '');
  else {
    L.push('| scenario | t (ms) | part | differing pixels | share | prototype | skin | diff |', '|---|---|---|---|---|---|---|---|');
    for (const f of frames) L.push('| ' + [f.scenario, f.t, f.crop, f.diffPixels + ' / ' + f.total, (f.ratio * 100).toFixed(2) + '%' + (f.over ? ' OVER' : ''), '![](' + f.images.proto + ')', '![](' + f.images.skin + ')', '![](' + f.images.diff + ')'].map(cell).join(' | ') + ' |');
    L.push('');
  }
  L.push('## Design token mismatches (' + r.tokens.length + ')', '');
  if (!r.tokens.length) L.push('None.', '');
  else { L.push('| finish | part | kind | property | prototype | skin |', '|---|---|---|---|---|---|'); for (const d of r.tokens) L.push('| ' + [d.theme, d.part, d.kind, d.prop, d.proto, d.impl].map(cell).join(' | ') + ' |'); L.push(''); }
  L.push('## Prototype gaps', '');
  if (!r.gaps.length) L.push('None.', ''); else { for (const g of r.gaps) L.push('- ' + g.scenario + ': ' + g.note); L.push(''); }
  L.push('## Not compared', ''); if (!r.missing?.length) L.push('None.', ''); else { for (const m of r.missing) L.push('- ' + cell(m)); L.push(''); }
  L.push('## Errors', ''); if (!r.errors.length) L.push('None.', ''); else { for (const e of r.errors) L.push('- ' + cell(e)); L.push(''); }
  return L.join('\n');
}

export function renderHTML(r) {
  const table = (head, rows) => rows.length ? '<table><tr>' + head.map(h => '<th>' + esc(h) + '</th>').join('') + '</tr>' + rows.map(x => '<tr>' + x.map(c => '<td>' + c + '</td>').join('') + '</tr>').join('') + '</table>' : '<p>None.</p>';
  const trace = r.scenarios.flatMap(s => s.rows).map(d => [d.scenario, d.step, d.aspect, d.proto, d.skin, d.note].map(esc));
  const frames = r.scenarios.flatMap(s => s.frames.map(f => [esc(s.id), f.t, esc(f.crop), (f.ratio * 100).toFixed(2) + '%' + (f.over ? ' <b>OVER</b>' : ''),
    ...['proto', 'skin', 'diff'].map(k => '<img src="' + esc(f.images[k]) + '" height="60">')]));
  return '<!doctype html><meta charset="utf-8"><title>TE prototype fidelity report</title><style>body{font:14px system-ui;margin:24px}table{border-collapse:collapse;margin:8px 0 24px}td,th{border:1px solid #ccc;padding:4px 8px;vertical-align:top}img{image-rendering:pixelated;background:#eee}</style>' +
    '<h1>TE prototype fidelity report</h1><p>submitted revision ' + esc(r.meta.revision) + ', snapshot SHA-256 ' + esc(r.meta.snapshot) + (r.meta.tokensMatchSnapshot === false ? ' (params.json was extracted from ANOTHER snapshot)' : '') + ', finish ' + esc(r.meta.theme) + ', ' + esc(r.meta.when) + '</p>' +
    '<h2>Compared states</h2>' + table(['scenario', 'fixture', 'paired trace states'], comparedStates(r).map(row => row.map(esc))) +
    '<h2>Interaction trace differences (' + trace.length + ')</h2>' + table(['scenario', 'step', 'aspect', 'prototype', 'skin', 'note'], trace) +
    '<h2>Fixture differences at rest (' + r.scenarios.flatMap(s => s.rest ?? []).length + ')</h2>' + table(['scenario', 'aspect', 'prototype', 'skin'], r.scenarios.flatMap(s => s.rest ?? []).map(d => [d.scenario, d.aspect, d.proto, d.skin].map(esc))) + '<h2>Frames</h2>' + table(['scenario', 't (ms)', 'part', 'share', 'prototype', 'skin', 'diff'], frames) +
    '<h2>Design token mismatches (' + r.tokens.length + ')</h2>' + table(['finish', 'part', 'kind', 'property', 'prototype', 'skin'], r.tokens.map(d => [d.theme, d.part, d.kind, d.prop, d.proto, d.impl].map(esc))) +
    '<h2>Prototype gaps</h2>' + (r.gaps.length ? '<ul>' + r.gaps.map(g => '<li>' + esc(g.scenario + ': ' + g.note) + '</li>').join('') + '</ul>' : '<p>None.</p>') +
    '<h2>Not compared</h2>' + (r.missing?.length ? '<ul>' + r.missing.map(m => '<li>' + esc(m) + '</li>').join('') + '</ul>' : '<p>None.</p>') +
    '<h2>Errors</h2>' + (r.errors.length ? '<ul>' + r.errors.map(e => '<li>' + esc(e) + '</li>').join('') + '</ul>' : '<p>None.</p>');
}

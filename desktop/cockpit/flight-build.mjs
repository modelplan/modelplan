// SPDX-License-Identifier: MIT
// The official build verifies the supplied module before adapting it for the
// Deck. Fail on a changed export instead of silently losing a drawing rule.
function replaceOnce(source, from, to) {
  if (source.split(from).length !== 2) throw Error('Unexpected launch flight export: ' + from);
  return source.replace(from, () => to);
}

export function deckFlight(source) {
  // The approved .69 range has 14 divisions at 0.05 intervals. Keep the
  // original spacing for short ranges and include each labelled tick once.
  source = replaceOnce(source,
    'let M=[],E=s.tmax>3?4:20;for(let x=0;x<=s.tmax*E;x++){let _=x/E;M.push([m(a(_)),g.includes(_)])}',
    `const step = Math.max(.05, s.tmax / 14);
    const M = g.map(value => [m(a(value)), true]);
    for (let index = 1; index <= 14; index++) {
      const value = index * step;
      if (value >= s.tmax) break;
      if (g.every(tick => Math.abs(tick - value) >= step / 2)) M.push([m(a(value)), false]);
    }
    M.push([m(a(0)), false]);`);
  // The trail is a separate cone behind the nozzle flame. Its interpolated
  // facing factor can stay positive at the silhouette between two vertices.
  source = replaceOnce(source, 'vR=abs(dot(normalize(normalMatrix*normal),vec3(0.,0.,1.)));',
    'vR=dot(normalize(normalMatrix*normal),vec3(0.,0.,1.));');
  source = replaceOnce(source, 'clamp(${s},0.,1.)', 'clamp(${s==="vR"?"abs(vR)":s},0.,1.)');
  return replaceOnce(source, 'float a=(glow+smoke)*k*pow(vR,1.4);',
    'float a=(glow+smoke)*k*pow(vR,1.4)*smoothstep(0.,.35,vR);');
}

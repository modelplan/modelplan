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
  source = replaceOnce(source, 'float a=(glow+smoke)*k*pow(vR,1.4);',
    'float a=(glow+smoke)*k*pow(vR,1.4)*smoothstep(0.,.35,vR);');
  return interactiveRest(source);
}

// Expose the flight's own settled course to the picker. Only the interactive
// draw supplies a camera. The countdown and return keep the recorded path.
function interactiveRest(source) {
  // The picker supports ten at rest. Only the countdown needs nine seats.
  source = replaceOnce(source, 'function bd(i,t=1){if(i.length>9)',
    'function bd(i,t=1,limit=9){if(i.length>limit)');
  source = replaceOnce(source, 'bd(i.models,i.costUnit)', 'bd(i.models,i.costUnit,i.restOnly?10:9)');
  source = replaceOnce(source, 'for(let z of[uo+le.back/2,Ri,2.4,.7,-.5])',
    'for(let z of i.restOnly ? [Ri] : [uo+le.back/2,Ri,2.4,.7,-.5])');
  source = replaceOnce(source, 'function c(u,f=u){let m=u>Pl',
    'function c(u,f=u,view){let m=u>Pl');
  source = replaceOnce(source, 'Z.rotation.set(-V*hd,L*hd,0,"YXZ")',
    `if (view) {
      L += view.yaw;
      V += view.pitch;
    }
    Z.rotation.set(-V*hd,L*hd,0,"YXZ")`);
  source = replaceOnce(source, ',Z.projectionMatrixInverse.copy(Z.projectionMatrix).invert();let bt=',
    `;if (view) {
      const { left, right, top, bottom } = view.insets;
      const fit = Math.min((view.width - left - right) / Ai, (view.height - top - bottom) / ri);
      const scale = Math.min(1, fit / view.scale);
      const shift = new re().makeScale(scale, scale, 1);
      shift.setPosition((left - right) / (Ai * view.scale), (bottom - top) / (ri * view.scale), 0);
      Z.projectionMatrix.premultiply(shift);
      if (view.center) {
        const { x, y, w, h } = view.center;
        const zoom = Math.min(3, ri * .55 / h);
        const close = new re().makeScale(zoom, zoom, 1);
        close.setPosition(zoom * (1 - (2*x+w)/Ai), zoom * ((2*y+h)/ri - 1), 0);
        Z.projectionMatrix.premultiply(close);
      }
    }
    Z.projectionMatrixInverse.copy(Z.projectionMatrix).invert();let bt=`);
  source = replaceOnce(source, 'function A(F,z){let L=l.frame(F,z);return L.body=',
    'function A(F,z,view){let L=l.frame(F,z,view);return L.body=');
  source = replaceOnce(source, 'draw:A,clear:b,fade',
    `draw:A,
    rest(view) {
      const camera = { ...view, width: e.w, height: e.h, scale: r.k };
      if (view.focus) {
        const index = l.models.findIndex(model => model.id === view.focus);
        const hull = l.hulls(l.frame(Ri, Ri, camera))[index];
        if (hull) camera.center = hull;
      }
      const pose = A(Ri, Ri, camera);
      const plates = l.nameLayout(pose).names.map(({x,y,w,h}, index) => ({
        id: l.models[index].id, name: l.models[index].name,
        x: r.x + r.k*x, y: r.y + r.k*y, w: r.k*w, h: r.k*h
      }));
      return { hulls: this.boxes(pose), plates, yaw: pose.yaw, zoom: camera.center ? 1 : 0 };
    },
    clear:b,fade`);
  return source + `
export function createRestScene(options) {
  const scene = Bd({ ...options, restOnly: true });
  return { ready: scene.ready(), draw: view => scene.rest(view), dispose: scene.dispose };
}
`;
}

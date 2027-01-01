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
  // The bloom pass adds RGB while preserving the original alpha. A transparent
  // window needs coverage for the light outside the flame as well.
  source = replaceOnce(source, 'gl_FragColor = vec4(rgb, clamp(c.a, 0.0, 1.0)) * open;',
    `float coverage = max(c.a, max(rgb.r, max(rgb.g, rgb.b)));
          gl_FragColor = vec4(rgb, clamp(coverage, 0.0, 1.0)) * open;`);
  // The launch trail is a separate cone. Retire it as the plates appear,
  // leaving the nozzle flames and the fuel-specific soot in the settled view.
  source = replaceOnce(source, 'b.visible=Z>0,Z||(T.visible=!1)',
    'b.material.uniforms.k.value *= 1 - q.names, b.visible=Z>0&&q.names<1,Z||(T.visible=!1)');
  return interactiveRest(plateLayout(source));
}

function plateLayout(source) {
  // Measure the text at its actual projected position. The original plate
  // offsets are useful during flight but cease to fit after a camera change.
  source = replaceOnce(source, 'let z=(k,[Z,U],st="center",ot=A0)=>{r.textAlign=st,r.fillStyle=ot,r.fillText(k,Z,U+5)}',
    `const axis = [];
    let z=(k,[Z,U],st="center",ot=A0)=>{
      r.textAlign=st;
      r.fillStyle=ot;
      r.fillText(k,Z,U+5);
      const width = r.measureText(k).width;
      const x = st === "right" ? Z-width : st === "left" ? Z : Z-width/2;
      axis.push({x,y:U-9,w:width,h:18});
    }`);
  source = replaceOnce(source, 'of l(M).names)',
    'of (M.layout = l(M,axis)).names)');
  source = replaceOnce(source, 'nameLayout:u=>M0(u,h)',
    'nameLayout:(u,axis=[])=>placePlates(u,M0(u,h),axis)');
  return source + '\n' + placePlates.toString();
}

function placePlates(pose, layout, axis) {
  const { names, hulls } = layout;
  const obstacles = [...axis, ...hulls];
  const placed = [];
  const view = pose.view;
  const left = view ? (view.insets.left - (view.width - Ai*view.scale)/2) / view.scale : 0;
  const fits = plate => plate.x >= left && plate.x + plate.w <= Ai &&
    plate.y >= 0 && plate.y + plate.h <= ri &&
    !obstacles.some(other => td(plate, other, 4)) && !placed.some(other => td(plate, other, 4));
  for (const [index, plate] of names.entries()) {
    const hull = hulls[index];
    if (!fits(plate)) {
      const nearby = x0(plate, hull, hulls.filter(other => other !== hull),
        [...axis, ...placed], { left, right: Ai, top: 0, bottom: ri });
      if (nearby && fits({ ...plate, ...nearby })) {
        Object.assign(plate, nearby);
      } else {
        // A dense group can exhaust the short leader candidates. Use the
        // closest free position in the visible field, including above it.
        let best, distance = Infinity;
        for (let y = 0; y <= ri - plate.h; y += 8) {
          for (let x = left; x <= Ai - plate.w; x += 8) {
            const delta = Math.hypot(x + plate.w/2 - hull.nx, y + plate.h/2 - hull.ny);
            if (delta >= distance || !fits({ x, y, w: plate.w, h: plate.h })) continue;
            best = { x, y, at: 0 };
            distance = delta;
          }
        }
        if (best) Object.assign(plate, best);
      }
      plate.tie = plate.at === null ? null : Al(plate, hull, [...placed, ...hulls.filter(other => other !== hull)], plate.at, -1);
    }
    placed.push(plate);
  }
  // The same text painter subsequently draws the names. Keep just the axes.
  return { ...layout, axis: axis.slice() };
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
  source = replaceOnce(source, 'return{t:u,home:m?y:0,beats:',
    'return{view,t:u,home:m?y:0,beats:');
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
      const plates = pose.layout.names.map(({x,y,w,h}, index) => ({
        id: l.models[index].id, name: l.models[index].name,
        x: r.x + r.k*x, y: r.y + r.k*y, w: r.k*w, h: r.k*h
      }));
      return { hulls: this.boxes(pose), plates, yaw: pose.yaw, zoom: camera.center ? 1 : 0,
        axis: pose.layout.axis.map(({x,y,w,h}) => ({
          x: r.x + r.k*x, y: r.y + r.k*y, w: r.k*w, h: r.k*h
        })) };
    },
    clear:b,fade`);
  return source + `
export function createRestScene(options) {
  const scene = Bd({ ...options, restOnly: true });
  return { ready: scene.ready(), draw: view => scene.rest(view), dispose: scene.dispose };
}
`;
}

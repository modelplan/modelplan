// SPDX-License-Identifier: MIT
// Metal Shading Language source of the TE Deck shell material (see the header comment inside the source).
// Compiled at run time with fast math off, so the maths matches the WebGL2 prototype's highp floats.

enum TEShellShader {
  static let vertexFunction = "teShellVertex"
  static let fragmentFunction = "teShellFragment"
  static let source = #"""
// SPDX-License-Identifier: MIT
// TE Deck shell material, Metal port of the frozen D26 prototype shader (d26-proto.html, window.FRAG26, recorderScene path).
// Ported line by line; every constant and branch matches the WebGL2 source so the two render the same pixels.
// Lighting math originally ported from oyn (MIT, Copyright (c) 2026 govizlora, github.com/govizlora/oyn):
//  - rounded-rect field, studio finish, ceramic lamps / glaze / rim reflection, soft shadows (recorder-studio, ceramic effects)
// See LICENSE-oyn.txt next to this package.
#pragma METAL fp math_mode(safe)
#pragma METAL fp contract(off)
#include <metal_stdlib>
using namespace metal;

// Uniform block. Every value the prototype sets with gl.uniform* has a slot here; TEShellUniforms.swift packs it.
struct TEUniforms {
  float4 canvas;   // xy uCanvas (CSS px), z uDpr, w uRecK
  float4 frame;    // xy uOrigin, zw uDevice
  float4 plate;    // x uPlateR, y uPlateRR, z uKPF, w uNight
  float4 counts;   // x uNB, y uNW, z uFlat, w uMxFlush
  float4 modes;    // x uCalib, y uPlateOyn, z uDebugGrain, w uGrain
  float4 finish;   // xyz uFinish820 (plate shadow, glazing, key seat), w uGrainAmt
  float4 recLamp;  // xyz uRecLamp
  float4 recPlate; // xyz uRecPlate
  float4 plateTop; // xyz uPlateTop
  float4 plateK;   // x uPlateGrain, y uPlateLift, z uRigK, w uPlateOff
  float4 sheen;    // x uSheen, y uSheenW, z uChamfer, w uDish
  float4 sheenDA;  // xy uSheenDir, zw uSheenAt
  float4 knob;     // uKnob: cx, cy, angle, press
  float4 thumb;    // uThumb
  float4 cap;      // x uCapCrown, y uCapGloss, z uCapRough, w uRecKeyShadow
  float4 win;      // uWin
  float4 misc;     // x uWinR, y uDishR
  float4 col[16];  // uCol (rgb)
  float4 B[24];    // uB: raised parts x, y, w, h (CSS px)
  float4 BP[24];   // uBP: corner, height, material, stroke
  float4 W[24];    // uW: openings
  float4 WP[24];   // uWP: corner, depth, material, glass inset
};

struct Ctx { constant TEUniforms* u; int gCal; float2 glFrag; };

#define MAXB 24
#define MAXW 24
#define uCanvas (C.u->canvas.xy)
#define uDpr (C.u->canvas.z)
#define uRecK (C.u->canvas.w)
#define uOrigin (C.u->frame.xy)
#define uDevice (C.u->frame.zw)
#define uPlateR (C.u->plate.x)
#define uPlateRR (C.u->plate.y)
#define uKPF (C.u->plate.z)
#define uNight (C.u->plate.w>.5)
#define uNB (int(C.u->counts.x))
#define uNW (int(C.u->counts.y))
#define uFlat (int(C.u->counts.z))
#define uMxFlush (int(C.u->counts.w))
#define uCalib (int(C.u->modes.x))
#define uPlateOyn (int(C.u->modes.y))
#define uDebugGrain (int(C.u->modes.z))
#define uGrain (int(C.u->modes.w))
#define uFinish820 (C.u->finish.xyz)
#define uGrainAmt (C.u->finish.w)
#define uRecLamp (C.u->recLamp.xyz)
#define uRecPlate (C.u->recPlate.xyz)
#define uPlateTop (C.u->plateTop.xyz)
#define uPlateGrain (C.u->plateK.x)
#define uPlateLift (C.u->plateK.y)
#define uRigK (C.u->plateK.z)
#define uPlateOff (C.u->plateK.w)
#define uSheen (C.u->sheen.x)
#define uSheenW (C.u->sheen.y)
#define uChamfer (C.u->sheen.z)
#define uDish (C.u->sheen.w)
#define uSheenDir (C.u->sheenDA.xy)
#define uSheenAt (C.u->sheenDA.zw)
#define uKnob (C.u->knob)
#define uThumb (C.u->thumb)
#define uCapCrown (C.u->cap.x)
#define uCapGloss (C.u->cap.y)
#define uCapRough (C.u->cap.z)
#define uRecKeyShadow (C.u->cap.w)
#define uWin (C.u->win)
#define uWinR (C.u->misc.x)
#define uDishR (C.u->misc.y)
#define uCol (C.u->col)
#define uB (C.u->B)
#define uBP (C.u->BP)
#define uW (C.u->W)
#define uWP (C.u->WP)

// GLSL semantics that MSL spells differently.
static inline float gmod(float x, float y) { return x - y * floor(x / y); }
static inline float3 mix3(float3 a, float3 b, float t) { return mix(a, b, float3(t)); }
static inline float3 clamp3(float3 x, float lo, float hi) { return clamp(x, float3(lo), float3(hi)); }

// ceramic/effects/lights.ts
struct Lamps { float3 key; float3 edge; float3 angular; float power; float room; float keyScale; };
static Lamps ceramicLamps(float2 offset, float2 heights, float3 radii, float power, float room, float keyScale) {
  float3 key = float3(offset, max(heights.x, .0001)); float3 edge = float3(offset, max(heights.y, .0001));
  float2 d2 = float2(dot(key, key), dot(edge, edge)); float3 r2 = radii * radii;
  float3 ang = r2 / (float3(d2.x, d2.x, d2.y) + r2);
  Lamps L; L.key = key * rsqrt(d2.x); L.edge = edge * rsqrt(d2.y); L.angular = ang; L.power = power; L.room = room; L.keyScale = keyScale;
  return L;
}
static float reflectedStudio(float3 n, Lamps L, float cv) {
  float3 ray = reflect(float3(0, 0, -1), n);
  float3 ang = L.angular;
  float3 kd = ray - L.key; float3 ed = ray - L.edge;
  float3 sep = .5 * float3(dot(kd, kd), dot(kd, kd), dot(ed, ed));
  float2 t = float2(-n.y, n.x);
  float2 proj = float2(dot(kd.xy, t), dot(ed.xy, t));
  float2 par = .5 * proj * proj / max(dot(t, t), .00000001);
  float3 parx = float3(par.x, par.x, par.y);
  float3 w = ang + .002; float3 fw = w + cv;
  float3 img = exp(-parx / w - (sep - parx) / fw) * ang * rsqrt(w * fw);
  float key = 25. * L.power * L.keyScale * dot(float2(.84, .16), img.xy) * (dot(n, L.key) > 0. ? 1. : 0.);
  float dz = ray.z - L.edge.z;
  float edgeImg = length(ray.xy) * img.z * exp(-3. * dz * dz);
  float ext = max(sqrt(ang.z), .0001);
  float exposed = smoothstep(-ext, ext, dot(n, L.edge));
  float edge = 14. * L.power * edgeImg * (1. - L.edge.z * L.edge.z) * sqrt(ang.z) * exposed;
  float horizon = exp(-3.6 * ray.z * ray.z);
  return key + edge + 1.65 * horizon * L.room;
}
// ceramic/effects/glaze.ts (hdr off)
static float tCos(float c) { return sqrt(max(0., 1. - (1. - c * c) / (1.5 * 1.5))); }
static float gFres(float c, float ct) { float s = (c - 1.5 * ct) / (c + 1.5 * ct); float q = (1.5 * c - ct) / (1.5 * c + ct); return .5 * (s * s + q * q); }
static float4 glaze(float4 pigment, float3 n, Lamps L, float4 substrate, float cv) {
  float vc = clamp(n.z, 0., 1.); float ec = tCos(vc); float f = gFres(vc, ec);
  float rad = f * reflectedStudio(n, L, cv);
  float lightness = dot(pigment.rgb, float3(.2126, .7152, .0722));
  float od = mix(5.8, 3.5, lightness);
  float c = clamp(rad, 0., 1.); float4 refl = float4(float3(c), c);
  float through = pigment.w * (1. - f) * (1. - f) * exp(-od / ec);
  return refl + substrate * ((1. - refl.a) * (1. - through));
}
// ceramic/effects/shadow.ts
static float normalCDF(float x) { float a = abs(x); float t = 1. / (1. + .2316419 * a);
  float tail = .39894228 * exp(-.5 * a * a) * t * (.31938153 + t * (-.35656378 + t * (1.78147794 + t * (-1.82125598 + t * 1.33027443))));
  return x >= 0. ? 1. - tail : tail; }
static float gInt(float lo, float hi, float p, float s) { return max(0., normalCDF((hi - p) / s) - normalCDF((lo - p) / s)); }
constant float GL_NODES[8] = {-.96028986, -.79666648, -.52553241, -.18343464, .18343464, .52553241, .79666648, .96028986};
constant float GL_WTS[8] = {.10122854, .22238103, .31370665, .36268378, .36268378, .31370665, .22238103, .10122854};
static float roundedCoverage(float2 p, float2 b, float r, float blur) {
  float sigma = max(blur, .35);
  float xc = gInt(-b.x, b.x, p.x, sigma);
  float rect = xc * gInt(-b.y, b.y, p.y, sigma);
  if (r <= 0. || abs(p.x) < b.x - r - 4. * sigma || abs(p.y) < b.y - r - 4. * sigma) return rect;
  float res = xc * gInt(-b.y + r, b.y - r, p.y, sigma);
  for (int side = 0; side < 2; side++) {
    float bl = side == 1 ? b.y - r : -b.y; float bh = side == 1 ? b.y : -b.y + r;
    float lo = max(bl, p.y - 4. * sigma); float hi = min(bh, p.y + 4. * sigma);
    if (hi <= lo) continue;
    float mid = (lo + hi) * .5; float span = (hi - lo) * .5;
    for (int j = 0; j < 8; j++) {
      float y = mid + span * GL_NODES[j]; float dy = abs(y) - (b.y - r);
      float ext = b.x - r + sqrt(max(0., r * r - dy * dy)); float v = (y - p.y) / sigma;
      res += GL_WTS[j] * span * .39894228 / sigma * exp(-.5 * v * v) * gInt(-ext, ext, p.x, sigma);
    }
  }
  return clamp(res, 0., 1.);
}
static float hash1(float2 p) { return fract(sin(dot(p, float2(12.9898, 78.233))) * 43758.5453); }

// recorder studio finish (oyn apps/docs/recorder, MIT)
constant float RMS = .4; constant float RDECK = 39.; constant float RKEYTOP = 55.45;
#define RSOFT (100. * uRecLamp.z / 455.)
constant float2 RC = float2(252.2, 0.);
static float2 rW(thread Ctx& C, float2 p) { return (p - uDevice * .5) * uRecK + RC; }
static float rbox(float2 p, float2 h, float rad) { float2 q = abs(p) - h + rad; return length(max(q, float2(0))) + min(max(q.x, q.y), 0.) - rad; }
static float2 runit(float2 v) { return v / max(length(v), .0001); }
static float2 edgeDir(float2 p, float2 h, float rad) { float2 q = abs(p) - h + rad;
  return sign(p) * (max(q.x, q.y) > 0. ? runit(max(q, float2(0))) : (q.x > q.y ? float2(1, 0) : float2(0, 1))); }
static float pixelGrain(thread Ctx& C) { float2 p = floor(C.glFrag); float3 p3 = fract(float3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z) - .5; }
static float hashGrain(float2 p) { return fract(sin(dot(floor(p * 2.3), float2(12.9898, 78.233))) * 43758.54) - .5; }
constant float CHS[9] = {1.26323, 1.26324, 1.1228, .44712, .44709, .44712, .44712, .44712, 0.};
static float chassisAngle(float inward) { float c = clamp(inward * 8., 0., 7.999); int i = int(c); return mix(CHS[i], CHS[i + 1], fract(c)); }
static float lipAngle(float inward, float rad) { float c = clamp(1. - inward / rad, 0., 1.); return asin(c); }

static float3 studio(thread Ctx& C, float3 tint, float gloss, float rough, float2 slope, float2 world, float z, bool shaped, float skyResp, float fill) {
  float3 L = normalize(float3(uRecLamp.xy - world, uRecLamp.z - z));
  float3 V = float3(0, 0, 1); float3 H = normalize(L + V);
  float3 N = normalize(float3(slope, 1.));
  float nl = max(0., dot(N, L));
  float2 err = H.xy / max(.16, H.z) - N.xy / max(.16, N.z);
  float2 spread = float2(rough + .24, rough); float spec = exp(-.95 * dot(err / spread, err / spread));
  if (C.gCal == 2) {
    float3 Lc = normalize(float3(uRecLamp.xy - RC, uRecLamp.z - z)); float3 Hc = normalize(Lc + float3(0, 0, 1));
    float2 ec = Hc.xy / max(.16, Hc.z) / spread; float sc0 = exp(-.95 * dot(ec, ec));
    float3 cc = tint + uRigK * (tint * .18 * (nl - max(0., Lc.z)) + gloss * (spec - sc0));
    if (shaped && skyResp > 0.) {
      float sky = clamp((255. - world.y) / 500., 0., 1.), skyc = clamp((255. - RC.y) / 500., 0., 1.);
      cc += uRigK * skyResp * (.045 * (clamp((200. - world.y) / 400., 0., 1.) - clamp((200. - RC.y) / 400., 0., 1.)) * tint
          - (.059 * (1. - sky) + .020 * clamp((world.x + 150.) / 640., 0., 1.)) + (.059 * (1. - skyc) + .020 * clamp((RC.x + 150.) / 640., 0., 1.)));
    }
    float3 sf1 = normalize(float3(-.30, -.42, 1.)); cc += fill * tint * .067 * max(0., dot(N, sf1));
    return cc;
  }
  if (C.gCal == 1) {
    float2 e0 = H.xy / max(.16, H.z) / spread; float s0 = exp(-.95 * dot(e0, e0));
    float3 cc = tint + tint * .18 * (nl - max(0., L.z)) + gloss * (spec - s0);
    float3 sf0 = normalize(float3(-.30, -.42, 1.)); cc += fill * tint * .067 * max(0., dot(N, sf0));
    return cc;
  }
  float3 c = tint * (.91 + .18 * nl) + gloss * spec;
  float sky = clamp((255. - world.y) / 500., 0., 1.);
  if (shaped) { c += .019 * (1. - min(1., skyResp)) * sky * max(N.z, 0.); c -= skyResp * (.059 * (1. - sky) + .020 * clamp((world.x + 150.) / 640., 0., 1.)); }
  float3 sf = normalize(float3(-.30, -.42, 1.)); c += fill * tint * .067 * max(0., dot(N, sf));
  return c;
}
static float shadedKeySide(float2 n) { return 1. - smoothstep(-.65, .65, n.x + n.y); }
static float rimReflection(float4 finish, float sd, float pw, float2 grad, float2 toLight, float fp) {
  if (sd > fp * .5) return 0.;
  Lamps L = ceramicLamps(toLight, float2(64., 4.), float3(4., 32., 128.), 1.5, 1., finish.a);
  if (sd < -pw - fp * .5) return glaze(finish, float3(0, 0, 1), L, float4(0), 0.).a;
  float st = 0., cov = 0.;
  for (int i = 0; i < 6; i++) { float dist = sd + ((float(i) + .5) / 6. - .5) * fp; if (dist > 0.) continue; cov += 1.;
    float e = clamp(1. + dist / pw, 0., 1.); float2 sh = float2(1.5 * e * e, sqrt(1. - e * e * e));
    st += glaze(finish, normalize(float3(grad * sh.x, sh.y)), L, float4(0), 0.).a; }
  return st / max(1., cov);
}
static float blurredOutline(float2 p, float2 h, float corner, float sigma) { float sd = rbox(p, h, corner); float ext = 4. * sigma;
  if (sd < -ext) return 1.; if (sd >= ext) return 0.; return roundedCoverage(p, h, corner, sigma); }
static float solidShade(thread Ctx& C, float2 p, float2 h, float corner, float2 ray, float bottom, float top, float lightAbove) {
  if (top <= 0.) return 0.; float blocked = 0.;
  for (int j = 0; j <= 5; j++) { float dz = RMS * mix(max(0., bottom), top, float(j) / 5.); float2 q = p + ray * dz;
    float sigma = max(.5, dz * RSOFT / lightAbove); blocked = max(blocked, blurredOutline(q, h, corner, sigma)); if (blocked == 1.) return 1.; }
  return blocked;
}
static float recTravel(float4 pr) {
  float gain = pr.z == 1. ? .86 : pr.z == 2. ? .70 : pr.z == 4. ? .78 : .82;
  return 16.45 * gain * max(pr.w, 0.);
}
static float recKeyShade(thread Ctx& C, float2 world, float receiver) {
  float lightAbove = uRecLamp.z - RMS * receiver; float2 ray = (uRecLamp.xy - world) / lightAbove; float vis = 0.;
  for (int i = 0; i < MAXB; i++) { if (i >= uNB) break; float4 b = uB[i]; float4 pr = uBP[i]; if (pr.x < 0.) continue;
    float2 c = rW(C, b.xy + b.zw * .5); float2 h = b.zw * .5 * uRecK; float corner = min(abs(pr.x), min(b.z, b.w) * .5) * uRecK;
    float top = pr.z < 0. ? 12. : 16.45 - recTravel(pr);
    float dz = RDECK + top - receiver; if (dz <= .01) continue;
    float2 q = world - c; if (rbox(q, h, corner) > 60.) continue;
    if (pr.z >= 0.) continue;
    float castP = pr.z < 0. ? 0. : clamp(pr.w, 0., 1.);
    float extent = uRecK * (1. - .68 * castP);
    vis = max(vis, (1. - .80 * castP) * solidShade(C, q, h, corner, ray, 0., dz, lightAbove) * (1. - smoothstep(4.6 * extent, 6.3 * extent, rbox(q, h, corner)))); }
  return vis;
}
static float keyPlateShade(thread Ctx& C, float2 world) { float s = 0.;
  for (int j = 0; j < MAXB; j++) { if (j >= uNB) break; float4 bb = uB[j]; float4 pj = uBP[j]; if (pj.z < 0. || pj.x < 0.) continue;
    float2 c = rW(C, bb.xy + bb.zw * .5); float2 hh = bb.zw * .5 * uRecK; float cr = min(abs(pj.x) * uRecK, min(hh.x, hh.y));
    float2 rel = world - c; float dp = rbox(rel, hh, cr) / uRecK - 2.; if (dp < -2.5 || dp > 8.) continue;
    float dir = smoothstep(-.2, .6, dot(edgeDir(rel, hh, cr), -runit(uRecLamp.xy - world)));
    float wgt = int(pj.z) == 5 ? .12 : 1.;
    s = max(s, wgt * dir * exp(-max(dp, 0.) / 2.2) * (1. - uKPF * clamp(pj.w, 0., 1.) * smoothstep(-.5, 1.5, dp))); }
  return s; }
constant float KBED = .67;
static float disKeyDist(thread Ctx& C, float2 world) { float dg = 1e5;
  for (int j = 0; j < MAXB; j++) { if (j >= uNB) break; float4 bb = uB[j]; float4 pj = uBP[j]; if (pj.z < 0. || pj.x < 0.) continue; if (int(pj.z) != 5) continue;
    float2 hh = bb.zw * .5 * uRecK; dg = min(dg, max(rbox(world - rW(C, bb.xy + bb.zw * .5), hh, min(abs(pj.x) * uRecK, min(hh.x, hh.y))), 0.)); }
  return dg; }
static float2 pocketSection(float z, float drop, float lip, float foot) {
  if (z < lip) { float y = lip - z; float x = sqrt(max(0., z * (2. * lip - z))); return float2(x, x / max(.001, y)); }
  float y = max(0., z - (drop - foot)); float x = sqrt(max(0., (foot - y) * (foot + y))); return float2(lip + foot - x, x / max(.001, y)); }
static float pocketShadow(thread Ctx& C, float2 q, float2 h, float corner, float rise, float drop, float lip, float foot, float2 toLamp) {
  float above = uRecLamp.z - RMS * RDECK + rise; float2 ray = toLamp / above; float spread = RSOFT / above; float blocked = 0.;
  if (rise > .001) { for (int i = 1; i <= 10; i++) { float t = float(i) * .1; float dz = rise * t;
    float wall = rbox(q + ray * dz, h, corner) + pocketSection(rise * (1. - t), drop, lip, foot).x; float blur = max(.001, dz * spread);
    blocked = max(blocked, smoothstep(-blur, blur, wall)); } }
  return blocked;
}
static float meanCoverage(float a, float b) { if (min(a, b) > 4.) return 1.; if (max(a, b) < -4.) return 0.; if (abs(b - a) < .01) return normalCDF(.5 * (a + b));
  float fa = a * normalCDF(a) + .39894228 * exp(-.5 * a * a); float fb = b * normalCDF(b) + .39894228 * exp(-.5 * b * b); return clamp((fb - fa) / (b - a), 0., 1.); }

static float3 plateLit(thread Ctx& C, float3 tintD24, float2 slope, float2 world, float z, float skyP, float2 p) {
  if (uNight) { return studio(C, tintD24, .125, .43, slope, world, z, true, .48, 0.); }
  if (uPlateOyn == 0) { return studio(C, tintD24, .19, .39, slope, world, z, true, skyP, 0.); }
  int keep = C.gCal; C.gCal = 0;
  float gr = pixelGrain(C) * uPlateGrain;
  float3 tc = float3(.656, .654, .651) + .045 * clamp((200. - RC.y) / 400., 0., 1.);
  float3 t = float3(.656, .654, .651) + .045 * clamp((200. - world.y) / 400., 0., 1.);
  float3 c = studio(C, t, .19, .39, slope, world, z, true, 1., 0.);
  float3 c0 = studio(C, tc, .19, .39, float2(0.), RC, z, true, 1., 0.);
  C.gCal = keep;
  return c0 + uRigK * (c - c0) + gr + uPlateOff;
}

static float4 recorderScene(thread Ctx& C, float2 p) {
  C.gCal = uCalib;
  float aa = 1. / uDpr; float aaW = aa * uRecK;
  float2 world = rW(C, p); float2 hpx = uDevice * .5;
  float2 hW = hpx * uRecK; float cornerW = (p.x > hpx.x ? uPlateRR : uPlateR) * uRecK;
  float2 lp = world - RC;
  float dW = rbox(lp, hW, cornerW);
  float cover = clamp(.5 - dW / aaW, 0., 1.);
  float2 ray = (uRecLamp.xy - world) / uRecLamp.z;
  float spreadG = RSOFT * 2.8 / uRecLamp.z;
  float blocked = 0.; float prev = 0.;
  for (int i = 0; i <= 8; i++) { float u = float(i) * .125; float height = RMS * ((RDECK - 34.) + u * 34.);
    float e = -rbox(lp + ray * height, hW, cornerW) / max(.5, height * spreadG);
    if (i > 0) blocked += .125 * meanCoverage(prev, e); prev = e; }
  float gOp = .30 * blocked;
  float4 groundC = float4(float3(.15, .14, .13) * gOp, gOp);
  (void)groundC;   // computed but unused in the prototype too (the deck draws no ground shadow)
  if (cover <= 0.) return float4(0.);
  if (uDebugGrain == 1) return float4(float3(pixelGrain(C) + .5) * cover, cover);

  float grainP = pixelGrain(C);
  float3 tint = uRecPlate + grainP * .033; float gloss = .19, rough = .39;
  float skyP = 1.;
  if (uFlat == 1) {
    float3 L0 = normalize(float3(uRecLamp.xy - RC, uRecLamp.z - RMS * RDECK)); float3 H0 = normalize(L0 + float3(0, 0, 1));
    float2 e0 = H0.xy / max(.16, H0.z) / float2(.63, .39); float s0 = exp(-.95 * dot(e0, e0));
    tint = (uRecPlate - .19 * s0) / (.91 + .18 * L0.z) + grainP * uPlateGrain; skyP = 0.;
    if (uCalib >= 1) {
      float3 lin = mix3(uPlateTop, uRecPlate, clamp(p.y / uDevice.y, 0., 1.));
      float2 gc = float2(.22 * uDevice.x, -.08 * uDevice.y); float2 gr = float2(1.5 * uDevice.x, 1.1 * uDevice.y);
      float tt = length((p - gc) / gr); float ga = (uNight ? .022 : .2) * max(0., 1. - tt / .62);
      tint = lin * (1. - ga) + ga + uPlateLift + grainP * uPlateGrain;
      if (uCalib == 2) skyP = 1.;
    }
  } else tint += .045 * 1. * clamp((200. - world.y) / 400., 0., 1.);
  float ang = .5 * (chassisAngle(max(0., -dW - aaW * .25)) + chassisAngle(max(0., -dW + aaW * .25)));
  float2 slope = edgeDir(lp, hW, cornerW) * tan(min(ang, 1.4));
  float occlusion = 1.;
  float z = RMS * RDECK;
  bool inWell = false; float3 col = float3(0.);
  float3 plateSheen = float3(0.);
  if (uFlat == 1) {
    float2 sd2 = normalize(uSheenDir); float2 nrm = float2(-sd2.y, sd2.x);
    float u = dot(p - uSheenAt, nrm) / max(uSheenW, 1.);
    float along = dot(p - uSheenAt, sd2) / max(uDevice.x, 1.);
    plateSheen += uSheen * exp(-u * u) * (1. - .35 * along * along);
    float ed = max(-dW, 0.) / uRecK;
    float facing = .55 + .45 * max(0., -dot(edgeDir(lp, hW, cornerW), normalize(float2(.55, .83))));
    plateSheen += uChamfer * (uNight ? clamp(.5 + (.5 - ed) * uDpr, 0., 1.) : exp(-ed / .9)) * facing;
  }
  for (int i = 0; i < MAXW; i++) { if (i >= uNW) break;
    float4 w = uW[i]; float4 wp = uWP[i];
    float2 cW = rW(C, w.xy + w.zw * .5); float2 h = w.zw * .5 * uRecK; float corner = min(wp.x * uRecK, min(h.x, h.y));
    float2 q = world - cW; float sd = rbox(q, h, corner);
    if (sd > aaW) continue;
    int fm = int(wp.z); float gi = wp.w;
    if (gi > 0. && gi < 1.5) {
      float3 plateC = (plateLit(C, tint, slope, world, z, skyP, p) + plateSheen);
      float3 glassC = uCol[8].xyz;
      float ty = (h.y - abs(q.y)) / uRecK;
      float topIn = (q.y + h.y) / uRecK;
      glassC *= 1. - .15 * exp(-topIn / 1.6);
      float Wt = 1.6, face = q.y < 0. ? -.6 : .6;
      float u = sqrt(clamp(ty / Wt, 0., 1.)), v = 1. - u;
      float sl = 3. * v * v / max(2. * u, .12), tilt = sl * rsqrt(1. + sl * sl), s01 = smoothstep(0., 1., ty / Wt);
      float3 lipC = plateC * (1. - .55 * s01) + float3(face * (.11 * tilt + .05 * (1. - s01)));
      float3 c3 = mix3(lipC, float3(.045), smoothstep(Wt - .4, Wt + .1, ty));
      c3 = mix3(c3, glassC, smoothstep(Wt + .4, Wt + .9, ty));
      col = mix3(plateC, c3, clamp(.5 - sd / aaW, 0., 1.));
    } else if (gi > 0. && gi < 3.5 && uMxFlush > 0) {
      float3 plateC = (plateLit(C, tint, slope, world, z, skyP, p) + plateSheen);
      float gdF = rbox(q, h - 6. * uRecK, 3. * uRecK);
      float3 scF = mix3(uCol[7].xyz, uCol[8].xyz, clamp(.5 - gdF / aaW, 0., 1.));
      float seam = 1. - smoothstep(.0, .6 * uRecK, -sd);
      float3 c2 = mix3(scF, plateC * (uNight ? 1.42 : .55), seam);
      col = mix3(plateC, c2, clamp(.5 - sd / aaW, 0., 1.));
    } else if (gi > 0. && uCalib >= 1) {
      float3 plateC = (plateLit(C, tint, slope, world, z, skyP, p) + plateSheen);
      float k1 = gi > 3.5 ? 2. * uRecK : 0., k4 = k1 + 4. * uRecK;
      float fd = rbox(q, h - k1, max(corner - k1, 0.));
      float gd = rbox(q, h - k4, 3. * uRecK);
      float3 glassC = uCol[8].xyz;
      float topIn = max(0., (q.y + (h.y - k4)) / uRecK);
      float2 uvg = q / (h - k4);
      glassC *= 1. - .15 * exp(-topIn / 1.6);
      glassC += .010 * smoothstep(-.9, .9, -(uvg.x * .55 + uvg.y));
      float3 frameC = uCol[7].xyz;
      float3 sc = mix3(frameC, glassC, clamp(.5 - gd / aaW, 0., 1.));
      if (k1 > 0.) {
        const float INW = 4.;
        float W = INW * uRecK, G = W + 1. * uRecK, t = max(-sd, 0.);
        float2 en = edgeDir(q, h, corner);
        float2 toL = runit(uRecLamp.xy - world);
        float face = dot(-en, toL);
        float u = sqrt(clamp(t / W, 0., 1.)), v = 1. - u;
        float sl = 3. * v * v / max(2. * u, .12);
        float tilt = sl * rsqrt(1. + sl * sl);
        float s01 = smoothstep(0., 1., t / W);
        float3 litW = plateC * (1. - .46 * s01) + float3(max(face, 0.) * (.11 * tilt + .05 * (1. - s01)));
        litW = min(litW, float3(.80)) + .13 * (1. - exp(-max(litW - float3(.80), float3(0.)) / .13));
        float3 shdW = plateC * (.64 - .10 * s01);
        float3 wallC = mix3(litW, shdW, smoothstep(.05, .45, -face));
        float3 gapC = float3(uNight ? .016 : .045);
        float edgeL = 1. - smoothstep(0., 1.4 * aaW, t - G);
        float3 modC = sc + float3(uFinish820.y * max(0., -face)) * edgeL;
        float3 inC = mix3(wallC, gapC, smoothstep(W - .5 * aaW, W + .5 * aaW, t));
        inC = mix3(inC, modC, smoothstep(G - .5 * aaW, G + .5 * aaW, t));
        col = mix3(plateC, inC, clamp(.5 - sd / aaW, 0., 1.));
      } else col = mix3(plateC, sc, clamp(.5 - fd / aaW, 0., 1.));
    } else if (gi > 0.) {
      float drop = RMS * 10.; float lip = min(.5, drop * .16); float foot = drop * .58; float inset = lip + foot;
      if (-sd < inset) {
        float lo = 0., hi = drop;
        for (int k = 0; k < 12; k++) { float zz = (lo + hi) * .5; if (sd + pocketSection(zz, drop, lip, foot).x < 0.) lo = zz; else hi = zz; }
        float rise = (lo + hi) * .5;
        float2 ns = -edgeDir(q, h, corner) * pocketSection(rise, drop, lip, foot).y;
        float3 wc = studio(C, tint, gloss, rough, ns, world, z - rise, true, skyP, 0.);
        col = mix3((plateLit(C, tint, slope, world, z, skyP, p) + plateSheen), wc, clamp(.5 - sd / aaW, 0., 1.));
      } else {
        float3 disp = float3(23., 25., 26.) / 255.;
        float sdd = sd + inset;
        float pxW = 1. / uRecK;
        float2 toLight = (uRecLamp.xy - world) * pxW;
        float refl = rimReflection(float4(disp, 1.), sdd * pxW, 6., edgeDir(q, h, corner), toLight, max(.1, aaW * pxW));
        float3 base = mix3(disp, float3(1.), refl);
        float roll = clamp(1. + sdd / 4., 0., 1.); float depth = drop - 1.2 * sqrt(max(0., 1. - roll * roll));
        base *= 1. - .55 * pocketShadow(C, q, h, corner, depth, drop, lip, foot, uRecLamp.xy - world);
        if (uGrain == 2 && gi < 3.5) { float2 gp = (p - w.xy) / 2.; float2 fr = fract(gp) - .5; base += uGrainAmt * (1. - smoothstep(.22, .36, length(fr))) * (.75 + .5 * hash1(floor(gp))); }
        col = base;
      }
    } else if (fm == 12) {
      float3 metal = plateLit(C, tint, slope, world, z, skyP, p) + plateSheen;
      float drop = 3. * RMS, lip = min(.5, drop * .16), foot = drop * .58;
      float inset = lip + foot;
      float enabled = smoothstep(4. * uRecK, 9. * uRecK, disKeyDist(C, world));
      float3 floorC = studio(C, tint, gloss, rough, float2(0.), world, z - drop, true, skyP, 0.);
      float shade = 0.;
      for (int j = 0; j < MAXB; j++) {
        if (j >= uNB) break;
        float4 bj = uB[j], pj = uBP[j]; if (pj.z < 0. || pj.x < 0.) continue;
        float2 rel = world - rW(C, bj.xy + bj.zw * .5), hh = bj.zw * .5 * uRecK;
        float cr = min(pj.x * uRecK, min(hh.x, hh.y));
        float d = max(0., rbox(rel, hh, cr) / uRecK);
        if (d > 7.) continue;
        int kind = int(pj.z);
        float dir = smoothstep(-.6, .6, dot(edgeDir(rel, hh, cr), float2(1.)));
        float down = clamp(pj.w, 0., 1.);
        float hair = kind == 1 ? mix(.18, .36, dir) : mix(.10, .35, dir);
        float weight = kind == 5 ? .12 : kind == 2 ? .80 : 1.;
        float contact = hair * exp(-d / .55);
        float soft = .10 * exp(-d / 2.2) * (1. - smoothstep(5., 7., d));
        shade = max(shade, weight * (contact + soft * (1. - .68 * down)));
      }
      {
        float2 kr = world - rW(C, uKnob.xy); float dk = max(0., length(kr) / uRecK - 34.);
        if (dk < 7.) { float dirK = smoothstep(-.6, .6, dot(runit(kr), float2(1.)));
          shade = max(shade, mix(.10, .35, dirK) * exp(-dk / .55) + .10 * exp(-dk / 2.2) * (1. - smoothstep(5., 7., dk)) * (1. - .68 * clamp(uKnob.w, 0., 1.))); }
      }
      float wshS = smoothstep(.05, .35, clamp(dot(edgeDir(q, h, corner), runit(uRecLamp.xy - world)), 0., 1.)) * (corner > 20. * uRecK ? .45 : 1.);
      {
        shade = max(shade, .50 * wshS * mix(.25, 1., enabled));
      }
      float3 bed = floorC * (1. - shade);
      if (-sd < inset + aaW * .5) {
        float lo = 0., hi = drop;
        for (int k = 0; k < 12; k++) { float zz = (lo + hi) * .5; if (sd + pocketSection(zz, drop, lip, foot).x < 0.) lo = zz; else hi = zz; }
        float rise = (lo + hi) * .5;
        float2 ns = -edgeDir(q, h, corner) * pocketSection(rise, drop, lip, foot).y;
        float3 wallC = studio(C, tint, gloss, rough, ns, world, z - rise, true, skyP, 0.) * (1. - .35 * rise / drop);
        wallC = mix3(metal, wallC, KBED * mix(.25, 1., enabled));
        wallC = mix3(wallC, floorC * .5, .85 * wshS * mix(.25, 1., enabled));
        bed = mix3(bed, wallC, clamp(.5 + (sd + inset) / aaW, 0., 1.));
      }
      if (i < uNB && corner < 20. * uRecK && -sd < 2. * uRecK + 2. * aaW) {
        float4 cap = uBP[i];
        if (!uNight && (cap.z == 1. || cap.z == 2.)) {
          float side = shadedKeySide(edgeDir(q, h, corner));
          float kz = RMS * (RKEYTOP - recTravel(cap));
          float3 face = studio(C, uCol[int(cap.z)].xyz, .073, .232, float2(0.), world, kz, true, 0., 0.);
          float toMouth = clamp(1. + sd / (2. * uRecK), 0., 1.);
          float3 band = face + float3((5. + 10. * toMouth) / 255.);
          band *= 1. - max(cap.w, 0.) * ((cap.z == 1. ? .085 : .068) + .16);
          bed = mix3(bed, mix3(band, bed, .035), side);
        }
      }
      if (uNight) {
        float2 en = edgeDir(q, h, corner);
        float light = clamp(dot(-en, runit(uRecLamp.xy - world)), 0., 1.);
        float tooth = clamp(-sd / (2. * uRecK), 0., 1.);
        float force = (i < uNB) ? max(uBP[i].w, 0.) : 0.;
        float level = mix(.42, .18, tooth) + .76 * light * (1. - smoothstep(.12, .98, tooth));
        float3 recess = metal * level + float3(.094 * light * pow(1. - tooth, 2.));
        if (i < uNB && uBP[i].z == 1.) {
          float3 baseKey = studio(C, uCol[1].xyz, .073, .232, float2(0.), world, z, true, 0., 0.);
          float3 band = baseKey + float3((9.0 + 9.0 * (1. - tooth)) / 255.);
          recess = mix3(recess, band, shadedKeySide(en));
        }
        bed = mix3(bed, recess * (1. - .20 * force * smoothstep(.35 * inset, inset, -sd)), mix(.44, 1., enabled));
      }
      col = mix3(metal, bed, clamp(.5 - sd / aaW, 0., 1.));
      col *= 1. - uFinish820.x * keyPlateShade(C, world);
    } else if (fm == 9) {
      float3 metal = plateLit(C, tint, slope, world, z, skyP, p) + plateSheen;
      float depth = max(0., -sd / uRecK);
      float wall = 1. - smoothstep(1.05, 1.65, depth);
      float2 wn = edgeDir(q, h, corner);
      float facing = clamp(.5 - .35 * (wn.x + wn.y), 0., 1.);
      float base = 0., contact = 0.;
      {
        float2 tq = world - rW(C, uThumb.xy + uThumb.zw * .5);
        float2 th = uThumb.zw * .5 * uRecK;
        float dist = max(0., rbox(tq, th, 3. * uRecK) / uRecK);
        float side = clamp(.5 + .35 * dot(edgeDir(tq, th, 3. * uRecK), float2(1.)), 0., 1.);
        base = 13. + wall * (8. + 24. * facing);
        contact = (21. + 12. * side) * (1. - smoothstep(.16, 1.00, dist))
               + (3. + 10. * side) * (1. - smoothstep(.25, 2.35, dist));
      }
      float3 res = metal - float3((base + contact * (1. - .70 * wall)) / 255.);
      if (uNight) res = uCol[9].xyz + (metal - uRecPlate) * .35 + float3((wall * (11. - 26. * facing) - .38 * contact * (1. - .70 * wall)) / 255.);
      col = mix3(metal, res, clamp(.5 - sd / aaW, 0., 1.));
    } else {
      float bev = 1.5; float roll = 1. - smoothstep(0., bev, -sd);
      float2 ns = -.85 * edgeDir(q, h, corner) * roll;
      float3 ft = fm == 11 ? uCol[11].xyz : tint;
      float rgh = fm == 11 ? .43 : rough, gls = fm == 11 ? .06 : gloss;
      float3 wc = studio(C, ft, gls, rgh, ns, world, z - RMS * 3., true, fm == 11 ? 0. : 1., 0.);
      float lipS = rbox(q - ray * 2.25 * uRecLamp.z / uRecLamp.z, h, corner);
      wc *= 1. - .23 * smoothstep(-1., 1.3, lipS);
      col = mix3((plateLit(C, tint, slope, world, z, skyP, p) + plateSheen), wc, clamp(.5 - sd / aaW, 0., 1.));
    }
    inWell = true; break;
  }
  if (!inWell) {
    occlusion *= 1. - uRecKeyShadow * recKeyShade(C, world, RDECK);
    occlusion *= 1. - uFinish820.x * keyPlateShade(C, world);
    col = (plateLit(C, tint, slope, world, z, skyP, p) + plateSheen) * occlusion;
  }
  // raised parts
  for (int i = 0; i < MAXB; i++) { if (i >= uNB) break;
    float4 pr = uBP[i]; if (pr.z < 0.) continue;
    float4 b = uB[i]; float2 c = rW(C, b.xy + b.zw * .5); float2 h = b.zw * .5 * uRecK; float corner = min(abs(pr.x) * uRecK, min(h.x, h.y));
    float2 q = world - c; float sd = rbox(q, h, corner);
    if (sd > aaW) continue;
    bool thumb = pr.x < 0.;
    float press = max(pr.w, 0.), hov = max(-pr.w, 0.);
    int mraw = int(pr.z); bool dsh = mraw >= 20; int m = dsh ? mraw - 20 : mraw;
    float3 kt; float kg, kr, gr, rv; float lipR = 1.33;
    if (thumb) { kt = uCalib >= 1 ? uCol[14].xyz : uCol[2].xyz; kg = .098; kr = .258; gr = 0.; rv = 0.; }
    else { kt = uCol[m].xyz; kg = .073; kr = .232; gr = .003; rv = .024; }
    lipR = thumb ? .55 : min(m == 2 ? 1. : 1.33, 1.85 * aaW);
    bool dis = m == 5; if (dis) kt = uNight ? uCol[5].xyz : (uCalib >= 1 ? mix3(tint, uCol[2].xyz, .3) : uCol[2].xyz);
    float g = hashGrain(q);
    float3 tt = kt + g * gr; float rr2 = kr + g * rv;
    float travel = thumb ? 0. : (dis ? 4. : recTravel(pr));
    float kz = RMS * (thumb ? RDECK : (RDECK + 16.45 - travel));
    if (!thumb) lipR *= 1. - .18 * press;
    float an = .5 * (lipAngle(max(0., -sd - aaW * .25), lipR) + lipAngle(max(0., -sd + aaW * .25), lipR));
    float2 ks = dis ? float2(0.) : edgeDir(q, h, corner) * tan(min(an, 1.4));
    if (dsh && uDish != 0.) {
      float opening = min(h.x, h.y) * .70; float barrel = max(h.x, h.y) - min(h.x, h.y);
      float R = opening * uDishR;
      float2 nn = h.x > h.y ? q - float2(clamp(q.x, -barrel, barrel), 0.) : q - float2(0., clamp(q.y, -barrel, barrel));
      float dist = length(nn); float inside = 1. - smoothstep(opening - .55, opening + .55, dist);
      float t = min(dist, opening + .55);
      ks -= uDish * inside * runit(nn) * (t / sqrt(max(1., R * R - t * t)));
    }
    float3 kc = studio(C, tt, kg, rr2, ks, world, kz, true, 0., hov);
    if (m == 4) {
      float2 wq = q - uWin.xy * uRecK; float2 wh = uWin.zw * uRecK; float wr = uWinR * uRecK; float wd = rbox(wq, wh, wr);
      if (wd < aaW) { float rl = 1. - smoothstep(0., 1.5, -wd);
        float3 wc = studio(C, uCol[10].xyz, .073, .232, -.85 * edgeDir(wq, wh, wr) * rl, world, kz - 1., true, 0., 0.);
        wc *= 1. - .23 * smoothstep(-1., 1.3, rbox(wq - runit(uRecLamp.xy - world) * 1.5, wh, wr));
        kc = mix3(kc, wc, clamp(.5 - wd / aaW, 0., 1.)); }
    }
    {
      float2 en = edgeDir(q, h, corner);
      float rim = clamp(1.5 + sd / aaW, 0., 1.);
      if (thumb) kc += 2. / 255. * (1. - smoothstep(.3, .8, -sd / uRecK)) * max(0., -en.y);
      else if (!dis) {
        if (m == 1 || m == 2) {
          float glint = rimReflection(float4(0.), sd, lipR, en, normalize(float3(uRecLamp.xy - world, uRecLamp.z - kz)).xy * 120., max(.1, aaW));
          kc = mix3(kc, float3(.99, .99, .985), .5 * glint * (1. - .65 * press));
        }
        float lit = clamp(-(en.y + .50 * en.x), 0., 1.);
        kc += rim * lit * (m == 2 ? 6. : 2.) * (1. - .60 * press) / 255.;
        if ((m == 1 || m == 2) && sd > -lipR) {
          float3 face = studio(C, tt, kg, rr2, float2(0.), world, kz, true, 0., hov);
          float3 delta = max(kc - face, float3(0.));
          float3 roll = delta / (1. + delta * (255. / 5.));
          kc = mix3(kc, face + roll, shadedKeySide(en));
        }
        float seat = 1. - smoothstep(.1, 1.60, -sd / uRecK);
        if (uNight) {
          float l = max(0., dot(en, runit(uRecLamp.xy - world)));
          float bevel = clamp(.5 + (sd + .5 * uRecK) / aaW, 0., 1.);
          kc += bevel * (m == 1 ? .016 : .045) * (.26 + .74 * l) * (1. - .7 * press);
        }
        kc *= 1. - press * ((m == 1 ? .085 : m == 2 ? .068 : m == 4 ? .032 : .044) + uFinish820.z * seat);
      }
    }
    col = mix3(col, kc, clamp(.5 - sd / aaW, 0., 1.));
    break;
  }
  // knob
  float2 kc0 = rW(C, uKnob.xy); float2 kq = world - kc0; float rho = length(kq) / uRecK; float2 rad = runit(kq);
  float dB = (rho - 34.) * uRecK;
  if (dB < aaW) {
    float press = uKnob.w;
    float3 pig = uCol[12].xyz;
    if (rho > 29.) {
      float pitch = 6. * 0.017453292519943295;
      float a = atan2(kq.x, -kq.y), n = floor(a / pitch + .5);
      bool major = abs(n) <= 20. && gmod(abs(n), 10.) < .5;
      float halfW = major ? .65 : .34, inner = major ? 29.75 : 31.5;
      float across = abs(a - n * pitch) * rho;
      float line = clamp((halfW - across) / aa + .5, 0., 1.) - clamp((-halfW - across) / aa + .5, 0., 1.);
      float span = clamp((rho - inner) / aa + .5, 0., 1.) * clamp((33.5 - rho) / aa + .5, 0., 1.);
      if (uNight) pig = mix3(pig, float3(.81, .82, .84), (major ? .86 : .36) * line * span);
      else pig *= 1. - (major ? .40 : .16) * line * span;
    }
    float ra = .5 * (chassisAngle(max(0., -dB - aaW * .25)) + chassisAngle(max(0., -dB + aaW * .25)));
    float3 cc = studio(C, pig + grainP * (uCalib >= 1 ? uPlateGrain : .033), .19, .39, rad * tan(min(ra, 1.4)), world, RMS * (RDECK + 12.), true, uCalib >= 1 ? 0. : 1., 0.);
    float la = uRecLamp.z - RMS * (RDECK + 12.);
    float castMask = solidShade(C, kq, float2(23. * uRecK), 23. * uRecK, (uRecLamp.xy - world) / la, 0., 3.05 * (1. - .8 * press), la);
    float seat = 1. - smoothstep(0., 1.15, max(0., rho - 23.));
    if (uNight) cc += .145 * clamp(.5 + (dB + .75 * uRecK) / aaW, 0., 1.) * (.48 + .52 * max(0., dot(rad, runit(uRecLamp.xy - world))));
    cc *= 1. - .145 * (1. - .68 * press) * castMask - .05 * seat;
    float dC = (rho - 23.) * uRecK;
    if (dC < aaW) {
      float3 cp = uCol[6].xyz;
      float ca2 = .5 * (lipAngle(max(0., -dC - aaW * .25), 1.33) + lipAngle(max(0., -dC + aaW * .25), 1.33));
      float2 cs = rad * tan(min(ca2, 1.4));
      float crownR = 23. * uRecK * 4.; float t = min(length(kq), 23. * uRecK);
      cs += uCapCrown * rad * (t / sqrt(max(1., crownR * crownR - t * t)));
      float ckz = RMS * (RDECK + 18. - 6. * press);
      float3 capc = studio(C, cp, uCapGloss, uCapRough, cs, world, ckz, true, 0., 0.);
      float gl = rimReflection(float4(0.), dC, 1.33, rad, normalize(float3(uRecLamp.xy - world, uRecLamp.z - ckz)).xy * 120., max(.1, aaW));
      float side = dot(kq / (23. * uRecK), runit(uRecLamp.xy - kc0));
      float shoulder = smoothstep(17., 22.75, rho);
      float satin = side * (.023 + .014 * shoulder) - .012 * shoulder;
      capc += float3(satin) + grainP * .006; capc *= 1. - .032 * press;
      capc = mix3(capc, float3(.99, .99, .985), .48 * gl * (1. - press));
      cc = mix3(cc, capc, clamp(.5 - dC / aaW, 0., 1.));
    }
    col = mix3(col, cc, clamp(.5 - dB / aaW, 0., 1.));
  }
  col = clamp3(col, 0., 1.);
  return float4(col * cover, cover);
}

struct TEVertexOut { float4 position [[position]]; };

vertex TEVertexOut teShellVertex(uint vid [[vertex_id]]) {
  // One triangle that covers the target, as the prototype's (-1,-1), (3,-1), (-1,3).
  float2 v = float2(vid == 1 ? 3. : -1., vid == 2 ? 3. : -1.);
  TEVertexOut o; o.position = float4(v, 0., 1.); return o;
}

// Metal's [[position]] is top-left with pixel centres at +.5; WebGL's gl_FragCoord is bottom-left. The prototype flips
// y itself (uCanvas.y * uDpr - gl_FragCoord.y), so feed it the GL value: rows then land where WebGL put them.
fragment float4 teShellFragment(TEVertexOut in [[stage_in]], constant TEUniforms& U [[buffer(0)]]) {
  Ctx C; C.u = &U; C.gCal = 0;
  float heightPx = U.canvas.y * U.canvas.z;
  C.glFrag = float2(in.position.x, heightPx - in.position.y);
  float2 fc = float2(C.glFrag.x, heightPx - C.glFrag.y) / uDpr;
  float2 p = fc - uOrigin;
  return recorderScene(C, p);
}
"""#
}

// SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0
// Copyright (c) 2026 ModelPlan. All rights reserved.
// The official TE Deck shell material (D822): the Metal port of the frozen D26 v2 prototype shader (D845) with the
// approved aluminium hull (uMetal), and its scene files (geometry uniforms and the material parameter table, D833). Portions of the lighting maths are derived from oyn
// (MIT, Copyright (c) 2026 govizlora); that notice is in desktop/native/ModelPlanTEShell/LICENSE-oyn.txt and those portions keep their MIT grant.
import Foundation
import ModelPlanResourceLookup
import ModelPlanTEMarks

public enum TEShellVisuals {
  public static func ringMarkURL(finish: String, points: Int, main: Bundle = .main) -> URL? {
    TEBrandMarks.ringURL(finish: finish, points: points, main: main)
  }

  public static let vertexFunction = "teShellVertex"
  public static let fragmentFunction = "teShellFragment"
  public static let themes = ["silver", "black"]

  /// URL of a bundled scene file (uniforms + params) for a theme.
  public static func sceneURL(_ theme: String, main: Bundle = .main) -> URL? {
    guard themes.contains(theme) else { return nil }
    return ResourceLookup.file("ModelPlanTEShellVisuals", path: "Scenes/\(theme).scene.json", appURL: main.bundleURL, module: .module)
  }

  /// Names of the shader's material parameters, in buffer order (P[0], P[1], ...). Values live in the scene files.
  public static let parameterNames: [String] = [
    "studio.minZ",
    "studio.spreadX",
    "studio.specFalloff",
    "studio.fillX",
    "studio.fillY",
    "studio.diffuse",
    "studio.sky.top",
    "studio.sky.span",
    "studio.sky.tint",
    "studio.sky.tintTop",
    "studio.sky.tintSpan",
    "studio.sky.dim",
    "studio.sky.side",
    "studio.sky.sideX",
    "studio.sky.sideSpan",
    "studio.fill",
    "studio.ambient",
    "studio.sky.lift",
    "light.edge0",
    "light.edge1",
    "lcd.wall",
    "lcd.seal",
    "lcd.print",
    // Retired: shadows follow the height of the part (cast5, shade5, keyZ5). pocket.cast keeps its scene value; no shader code reads it.
    "pocket.cast",
    "pocket.slot",
    "pocket.depth",
    "lcd.fall0",
    "lcd.fall1",
    "lcd.lipDecay",
    "lcd.wallBase",
    "lcd.wallLit",
    "lcd.wallFall",
    "lcd.wallFallLit",
    "lcd.lipBase",
    "lcd.lipGlow",
    "lcd.night.wallBase",
    "lcd.night.wallLit",
    "lcd.night.wallFall",
    "lcd.night.lip",
    "lcd.sealLevel",
    "lcd.printLevel",
    "lcd.printMix",
    "pocket.root0",
    "pocket.root1",
    "pocket.visible",
    "pocket.shadowBase",
    "pocket.shadowFall",
    "pocket.shadowRoot",
    "pocket.litBase",
    "pocket.litFall",
    "pocket.litRoot",
    "pocket.litGlow",
    "pocket.night.shadowBase",
    "pocket.night.shadowFall",
    "pocket.night.litBase",
    "pocket.night.litFall",
    "pocket.night.litGlow",
    "key.shinePress",
    "travel.dark",
    "travel.grey",
    "travel.model",
    "travel.other",
    // Retired, cast.disabledWeight to cast.fade1 (seven values): the old per-key shadow length, weight and fade. Scene value kept; no shader code reads them.
    "cast.disabledWeight",
    "cast.ringWeight",
    "cast.pressReach",
    "cast.lengthBase",
    "cast.lengthSide",
    "cast.fade0",
    "cast.fade1",
    "plate.gloss",
    "plate.rough",
    "plate.alu.sky",
    "plate.grainRaw",
    "plate.flatSpreadX",
    "plate.flatSpreadY",
    "plate.glow.x",
    "plate.glow.y",
    "plate.glow.rx",
    "plate.glow.ry",
    "plate.glow.amount",
    "plate.glow.reach",
    "cell.fall0",
    "cell.fall1",
    "cell.base",
    "cell.lit",
    "cell.fall",
    "cell.glow",
    "cell.gasket",
    "cell.gasketAt",
    "cell.glassAt",
    "smallLcd.seam",
    "smallLcd.seamLevel",
    "lcd.glassSheen",
    "porcelain.gloss",
    "porcelain.rough",
    "slot.wall0",
    "slot.wall1",
    "slot.floor",
    "slot.wallShade",
    "slot.wallLit",
    // Retired, slot.contact to slot.soft1 (eight values): the old slider contact shadows. Scene value kept; no shader code reads them.
    "slot.contact",
    "slot.contactSide",
    "slot.contact0",
    "slot.contact1",
    "slot.soft",
    "slot.softSide",
    "slot.soft0",
    "slot.soft1",
    "slot.wallContact",
    "slot.night.metal",
    "slot.night.wall",
    "slot.night.wallLit",
    "slot.night.contact",
    "thumb.gloss",
    "thumb.rough",
    "porcelain.grain",
    "porcelain.roughGrain",
    "key.disabledMix",
    "key.shoulderDisabled",
    "key.shoulderThumb",
    "window.lit",
    "window.shade",
    "window.edge0",
    "window.edge1",
    "key.seat0",
    "key.seat1",
    "key.pressDark",
    "key.pressGrey",
    "key.pressModel",
    "key.pressOther",
    "knob.night.tick.r",
    "knob.night.tick.g",
    "knob.night.tick.b",
    // Retired, knob.castLength to knob.seat (seven values): the old knob cap shadow and the old seat weight. Scene value kept; no shader code reads them.
    "knob.castLength",
    "knob.castPress",
    "knob.castFade0",
    "knob.castFade1",
    "knob.cast",
    "knob.castPressKeep",
    "knob.seat",
    "cap.press",
    "hull.crossFall",
    "hull.stripAt",
    "hull.stripCross",
    "hull.grain.coarse",
    "hull.grain.tilt",
    "hull.grain.base",
    "hull.grain.lobe",
    "hull.grain.glint",
    "hull.grain.glintMean",
    "hull.edge.reach",
    "hull.edge.lit",
    "hull.edge.shade",
    "mill.catch0",
    "mill.catch1",
    "mill.ridgeShare",
    "mill.flankBase",
    "mill.flankLit",
    "mill.ridgeBase",
    "mill.ridgeLit",
    "mill.ridgeLift",
    "lcd.mill.widthScale",
    "lcd.mill.width",
    "lcd.mill.gain",
    "pocket.mill.width",
    "pocket.mill.gain",
    "pocket.night.bedMax",
    "hull.cut.litFrom",
    "hull.cut.litTo",
    "hull.cut.litWidth",
    "hull.cut.litGainDark",
    "hull.cut.fadeAbove",
    "hull.cut.fadeStrength",
    "hull.cut.fadeRun",
    "shadow.projection.pixelCoverage",
    "shadow.projection.penumbra",
    "shadow.key.thumbHeight",
    "shadow.key.ringHeight",
    "shadow.key.lowHeight",
    "shadow.key.capHeight",
    "shadow.key.maxTravel",
    "shadow.key.contactInside",
    "shadow.key.contactOutside",
    "shadow.key.contactGain",
    "shadow.key.contactFalloff",
    "shadow.glass.height",
    "shadow.glass.gain",
    "shadow.slider.thumbHeight",
    "shadow.slider.lipHeight",
    "shadow.slider.contactGain",
    "shadow.slider.contactFrom",
    "shadow.slider.contactTo",
    "shadow.slider.projectedGain",
    "shadow.knob.capHeight",
    "shadow.knob.pressTravel",
    // The Deck's aluminium, silver and black.
    "deck.grain.cell",
    "deck.grain.neighbours",
    "deck.grain.norm",
    "deck.grain.dark",
    "deck.lamp.from",
    "deck.lamp.toFull",
    "deck.lamp.offFull",
    "deck.edge.turn",
    "deck.edge.line",
    "deck.edge.cut",
    "deck.edge.softRun",
    "deck.edge.falloff",
    "deck.edge.cutLit",
    "deck.edge.near",
    "deck.edge.far",
    "deck.edge.cutDark",
    "deck.edge.softDark",
    "deck.edge.lineOff",
    "deck.edge.lineLit",
    "deck.screen.turn",
    "deck.screen.lip",
    "deck.screen.lipOff",
    "deck.screen.lipLit",
    "deck.screen.wall",
    "deck.screen.wallLit",
    "deck.slot.width",
    "deck.slot.top",
    "deck.slot.root",
    "deck.slot.disabledMix",
    "deck.slot.knobMix",
    "deck.shoulder.from",
    "deck.shoulder.width",
    "deck.shoulder.up",
    "deck.shoulder.lift",
    "deck.shoulder.down",
    "deck.key.grain",
    "deck.key.grainFrom",
    "deck.shadow.inside",
    "deck.shadow.root",
    "deck.shadow.rootRun",
    "deck.shadow.ringPress",
    "deck.tick.major",
    "deck.tick.minor",
    "deck.tick.wallWidth",
    "deck.tick.depth",
    "deck.tick.majorDepth",
    "deck.tick.wall",
    "deck.tick.fill",
    "deck.tick.fillInset",
    "deck.ring.plateShare",
    "deck.ring.bow",
    "deck.ring.capShadow",
    "deck.ring.contact",
    "deck.ring.contactRun",
    "deck.ring.gap",
    "deck.ring.gapTone",
    "deck.ring.lip",
    "deck.ring.bevel",
    "deck.ring.up",
    "deck.ring.down",
    "deck.cap.shoulder",
    "deck.cap.round",
    "deck.cap.model",
    "deck.cap.grain",
    "deck.cap.crestAt",
    "deck.cap.crestWidth",
    "deck.cap.crest",
    "deck.cap.up",
    "deck.cap.down",
    "deck.cap.pale",
    "deck.pointer.depth",
    "deck.pointer.shade",
    "deck.pointer.r",
    "deck.pointer.g",
    "deck.pointer.b",
  ]

  /// Metal Shading Language source; compiled at run time with fast math off.
  public static let shaderSource = #"""
// SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0
// Copyright (c) 2026 ModelPlan. Portions derived from oyn remain MIT (desktop/native/ModelPlanTEShell/LICENSE-oyn.txt).
// TE Deck shell material: Metal port of the frozen D26 v2 prototype shader (d26-final-v2.html, D845), the
// recorderScene path with light89 and the section 16 LCD edge, plus the approved aluminium that replaced the D26 plate.
// The Deck draws the deck* functions; Glance and the edge widget (uCompactPlate > 0) keep anodised, mill, lcd89, pocket89
// and keyPlateShade with the scene's "compact" uniforms. Ported line by line; every light,
// shadow and material constant is a parameter (P[i], see TEShellParams.swift and the scene file's "params"), so tuning
// never edits this file (D833). Geometry constants (knob radii, tick layout, world scale) stay in the source.
// Lighting math originally ported from oyn (MIT, Copyright (c) 2026 govizlora, github.com/govizlora/oyn); see LICENSE-oyn.txt.
#pragma METAL fp math_mode(safe)
#pragma METAL fp contract(off)
#include <metal_stdlib>
using namespace metal;

// Uniform block. Every value the prototype sets with gl.uniform* has a slot here; TEShellUniforms.swift packs it.
struct TEUniforms {
  float4 canvas;   // xy uCanvas (CSS px), z uDpr, w uRecK
  float4 frame;    // xy uOrigin, zw uDevice
  float4 plate;    // x uPlateR, y uPlateRR, z uKPF (retired), w uNight
  float4 counts;   // x uNB, y uNW, z uFlat, w uMxFlush
  float4 modes;    // x uCalib, y uPlateOyn (retired), z uDebugGrain, w uGrain
  float4 finish;   // xyz uFinish820 (plate shadow, glazing, key seat), w uGrainAmt
  float4 recLamp;  // xyz uRecLamp
  float4 recPlate; // xyz uRecPlate
  float4 plateTop; // xyz uPlateTop
  float4 plateK;   // x uPlateGrain, y uPlateLift, z uRigK, w uPlateOff (retired)
  float4 sheen;    // x uSheen, y uSheenW (Glance and widget), z uChamfer (retired), w uDish
  float4 sheenDA;  // xy uSheenDir, zw uSheenAt (both retired)
  float4 knob;     // uKnob: cx, cy, angle, press
  float4 thumb;    // uThumb
  float4 cap;      // x uCapCrown, y uCapGloss, z uCapRough (both retired), w uRecKeyShadow
  float4 win;      // uWin
  float4 misc;     // x uWinR, y uDishR, z uCompactPlate (reference reflection height, 0 for Deck)
  float4 alu;      // uMetal: half-angle slope width of the hull, softbox gain (8-bit levels), then edge cut width (pt) and cut strength (Glance and widget)
  float4 col[16];  // uCol (rgb)
  float4 B[24];    // uB: raised parts x, y, w, h (CSS px)
  float4 BP[24];   // uBP: corner, height, material, stroke
  float4 W[24];    // uW: openings
  float4 WP[24];   // uWP: corner, depth, material, glass inset
};

struct Ctx { constant TEUniforms* u; constant float* k; int gCal; float2 glFrag; };
#define P (C.k)

#define MAXB 24
#define MAXW 24
#define uCanvas (C.u->canvas.xy)
#define uDpr (C.u->canvas.z)
#define uRecK (C.u->canvas.w)
#define uOrigin (C.u->frame.xy)
#define uDevice (C.u->frame.zw)
#define uPlateR (C.u->plate.x)
#define uPlateRR (C.u->plate.y)
#define uNight (C.u->plate.w>.5)
#define uNB (int(C.u->counts.x))
#define uNW (int(C.u->counts.y))
#define uFlat (int(C.u->counts.z))
#define uMxFlush (int(C.u->counts.w))
#define uCalib (int(C.u->modes.x))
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
#define uSheen (C.u->sheen.x)
#define uSheenW (C.u->sheen.y)
#define uDish (C.u->sheen.w)
#define uKnob (C.u->knob)
#define uThumb (C.u->thumb)
#define uCapCrown (C.u->cap.x)
#define uRecKeyShadow (C.u->cap.w)
#define uWin (C.u->win)
#define uWinR (C.u->misc.x)
#define uDishR (C.u->misc.y)
#define uCompactPlate (C.u->misc.z)
#define uMetal (C.u->alu)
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


// ---------------------------------------------------------------------------------------------------------------
// recorder studio finish (oyn apps/docs/recorder, MIT) + the frozen D26 unified light (light89, b14-owner-89/90/98 B)
// Every light, shadow and material constant reads P[i] (TEShellParams in the scene file). Geometry constants stay here.
constant float RMS = .4; constant float RDECK = 39.;
#define RSOFT (100. * uRecLamp.z / 455.)
constant float2 RC = float2(252.2, 0.);
static float2 rW(thread Ctx& C, float2 p) { return (p - uDevice * .5) * uRecK + RC; }
static float rbox(float2 p, float2 h, float rad) { float2 q = abs(p) - h + rad; return length(max(q, float2(0))) + min(max(q.x, q.y), 0.) - rad; }
static float2 runit(float2 v) { return v / max(length(v), .0001); }
static float2 edgeDir(float2 p, float2 h, float rad) { float2 q = abs(p) - h + rad;
  return sign(p) * (max(q.x, q.y) > 0. ? runit(max(q, float2(0))) : (q.x > q.y ? float2(1, 0) : float2(0, 1))); }
static float pixelGrain(thread Ctx& C) { float2 p = floor(C.glFrag); float3 p3 = fract(float3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z) - .5; }
static float hashGrain(float2 p) { return fract(sin(dot(floor(p * 2.3), float2(12.9898, 78.233))) * 43758.54) - .5; }

static float3 studio(thread Ctx& C, float3 tint, float gloss, float rough, float2 slope, float2 world, float z, bool shaped, float skyResp, float fill) {
  float3 L = normalize(float3(uRecLamp.xy - world, uRecLamp.z - z));
  float3 V = float3(0, 0, 1); float3 H = normalize(L + V);
  float3 N = normalize(float3(slope, 1.));
  float nl = max(0., dot(N, L));
  float2 err = H.xy / max(P[0], H.z) - N.xy / max(P[0], N.z);
  float2 spread = float2(rough + P[1], rough); float spec = exp(-P[2] * dot(err / spread, err / spread));
  float3 fillDir = normalize(float3(P[3], P[4], 1.));
  if (C.gCal == 2) {
    float3 Lc = normalize(float3(uRecLamp.xy - RC, uRecLamp.z - z)); float3 Hc = normalize(Lc + float3(0, 0, 1));
    float2 ec = Hc.xy / max(P[0], Hc.z) / spread; float sc0 = exp(-P[2] * dot(ec, ec));
    float3 cc = tint + uRigK * (tint * P[5] * (nl - max(0., Lc.z)) + gloss * (spec - sc0));
    if (shaped && skyResp > 0.) {
      float sky = clamp((P[6] - world.y) / P[7], 0., 1.), skyc = clamp((P[6] - RC.y) / P[7], 0., 1.);
      cc += uRigK * skyResp * (P[8] * (clamp((P[9] - world.y) / P[10], 0., 1.) - clamp((P[9] - RC.y) / P[10], 0., 1.)) * tint
          - (P[11] * (1. - sky) + P[12] * clamp((world.x + P[13]) / P[14], 0., 1.)) + (P[11] * (1. - skyc) + P[12] * clamp((RC.x + P[13]) / P[14], 0., 1.)));
    }
    cc += fill * tint * P[15] * max(0., dot(N, fillDir));
    return cc;
  }
  if (C.gCal == 1) {
    float2 e0 = H.xy / max(P[0], H.z) / spread; float s0 = exp(-P[2] * dot(e0, e0));
    float3 cc = tint + tint * P[5] * (nl - max(0., L.z)) + gloss * (spec - s0);
    cc += fill * tint * P[15] * max(0., dot(N, fillDir));
    return cc;
  }
  float3 c = tint * (P[16] + P[5] * nl) + gloss * spec;
  float sky = clamp((P[6] - world.y) / P[7], 0., 1.);
  if (shaped) { c += P[17] * (1. - min(1., skyResp)) * sky * max(N.z, 0.); c -= skyResp * (P[11] * (1. - sky) + P[12] * clamp((world.x + P[13]) / P[14], 0., 1.)); }
  c += fill * tint * P[15] * max(0., dot(N, fillDir));
  return c;
}
// Unified light (b14-owner-89/90): the studio softbox collimated at the instrument centre. +x right, +y down, logical px.
static float2 sun89(thread Ctx& C) { return runit(uRecLamp.xy - RC); }
static float facing89(thread Ctx& C, float2 n) { return dot(n, sun89(C)); }
static float light89(thread Ctx& C, float2 n) { return smoothstep(P[18], P[19], facing89(C, n)); }
static float shade89(thread Ctx& C, float2 n) { return light89(C, -n); }
static float cover89(thread Ctx& C, float d) { return clamp(.5 + d * uDpr, 0., 1.); }
#define WALL89 P[20]
#define SEAL89 P[21]
#define PRINT89 P[22]
// pocket.cast (parameter 23) is retired: shadows follow the height of the part.
#define SLOT89 P[24]
#define DEPTH89 P[25]
// Blasted and anodised aluminium hull with milled edges, as Glance and the edge widget draw it. p is the panel point (top left, y down).
// Two local microfacet slopes, fixed in panel coordinates.
static float2 blastSlopes(float2 cell) {
  float3 v = fract(cell.xyx * float3(.1031, .1030, .0973));
  v += dot(v, v.yzx + 33.33);
  return fract((v.xx + v.yz) * v.zy) - .5;
}
static float3 anodised(thread Ctx& C, float2 p, float2 world) {
  float referenceHeight = uCompactPlate > 0. ? uCompactPlate : uDevice.y;
  // Align the reflection to the reference's top edge while geometry stays in panel points.
  world.y += .5 * (uDevice.y - referenceHeight) * uRecK;
  float3 L = normalize(uRecLamp - float3(world, RMS * RDECK));
  float2 H = L.xy / (1. + L.z);
  float2 axis = sun89(C);
  float a = dot(axis, H), b = dot(float2(-axis.y, axis.x), H);
  float w = uMetal.x;
  float spec = exp(-(a * a + P[141] * b * b) / (w * w));
  // Finite softbox: broad diffuse lobe plus the blurred return of its long side. uSheenW is a half-angle slope here, not a length.
  float stripe = (a - P[142]) / uSheenW;
  float soft = exp(-stripe * stripe - P[143] * b * b);
  spec += uSheen * soft;
  float2 cell = floor(2. * p);
  float2 slopes = blastSlopes(cell) + P[144] * blastSlopes(floor(cell * .5) + 17.);
  float tilt = dot(slopes, runit(H));
  float grain = P[145] * tilt * (P[146] + P[147] * sqrt(spec)) + P[148] * (tilt * tilt - P[149]);
  float3 base = mix3(uPlateTop, uRecPlate, clamp(p.y / referenceHeight, 0., 1.));
  return base + float3(spec * uMetal.y / 255. + grain * uPlateGrain);
}
// Signed bevel profile, integrated over a sample. n points to the cut face, d into the cut.
static float3 mill(thread Ctx& C, float3 base, float2 n, float d, float width, float gain) {
  float front = dot(n, sun89(C));
  float catchLight = smoothstep(P[153], P[154], front);
  float t = clamp(.5 + (P[155] * width - d) * uDpr, 0., 1.);
  float band = clamp(.5 + (width - d) * uDpr, 0., 1.);
  float3 flank = base * P[156] + float3(P[157] * catchLight);
  float3 ridge = base * P[158] + float3(P[159] * catchLight + P[160]);
  return mix3(base, mix3(ridge, flank, t), gain * band);
}
// Screen module (owner-98 B): narrow milled bevel, shadowed foot, printed glass margin. Contours t = 0 / wall / +seal / +print.
static float3 lcd89(thread Ctx& C, float3 plate, float2 outer, float t, float3 glass) {
  float u = clamp(t / WALL89, 0., 1.);
  float l = light89(C, -outer);
  float fall = smoothstep(P[26], P[27], u);
  float lip = exp(-P[28] * u);
  float3 wall = plate * (P[29] + P[30] * l - (P[31] - P[32] * l) * fall);
  wall += float3(l * (P[33] + P[34] * lip) * (1. - fall));
  if (uNight) wall = plate * (P[35] + P[36] * l - P[37] * fall) + float3(l * P[38] * lip / 255.);
  wall = mill(C, wall, -outer, t, P[161] * uMetal.z + P[162], P[163] * uMetal.w);
  float3 seal = float3(P[39]) / 255.;
  float3 printC = mix(uCol[7].xyz, float3(P[40]), float3(P[41]));
  float3 inner = mix3(wall, seal, cover89(C, t - WALL89));
  inner = mix3(inner, printC, cover89(C, t - WALL89 - SEAL89));
  inner = mix3(inner, glass, cover89(C, t - WALL89 - SEAL89 - PRINT89));
  return mix3(plate, inner, cover89(C, t));
}
// The 2 px key pocket of Glance and the edge widget: one falloff, static mouth.
static float3 pocket89(thread Ctx& C, float3 plate, float2 outward, float t) {
  float u = clamp(t / SLOT89, 0., 1.);
  float bounce = shade89(C, outward);
  float root = smoothstep(P[42], P[43], u);
  float visible = exp(-P[44] * DEPTH89 * u / SLOT89);
  float3 shadow = plate * (P[45] - P[46] * u - P[47] * root);
  float3 lit = plate * (P[48] - P[49] * u - P[50] * root) + float3(P[51] * visible);
  if (uNight) {
    shadow = plate * (P[52] - P[53] * u);
    lit = plate * (P[54] - P[55] * u) + float3(P[56] * (1. - u));
  }
  float3 v = mix3(shadow, lit, bounce);
  if (uNight) v = min(v, plate * P[166]);
  return mill(C, v, -outward, t, P[164], P[165] * uMetal.w);
}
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
static float recTravel(thread Ctx& C, float4 pr) {
  float gain = pr.z == 1. ? P[58] : pr.z == 2. ? P[59] : pr.z == 4. ? P[60] : P[61];
  return 16.45 * gain * max(pr.w, 0.);
}
// Shadows follow the height of the part over the plate (parallel projection at the Deck centre, all dimensions in panel points).
// xy = projected displacement, z = half penumbra including pixel coverage.
static float3 cast5(thread Ctx& C, float height) {
  return float3((RC - uRecLamp.xy) * height / uRecLamp.z,
                P[174] / uDpr + P[175] * RSOFT * height / uRecLamp.z);
}
static float shade5(float sd, float blur) { return 1. - smoothstep(-blur, blur, sd); }
static float keyZ5(thread Ctx& C, float4 pr) {
  if (pr.x < 0.) return P[176];
  if (pr.z < 0.) return P[177];
  if (pr.z == 5.) return P[178];
  return P[179] * (1. - recTravel(C, pr) / P[180]);
}
// Glance and widget keys (b14-owner-89): one projection; never shade the pocket twice.
static float keyPlateShade(thread Ctx& C, float2 world) {
  float s = 0.;
  for (int j = 0; j < MAXB; j++) {
    if (j >= uNB) break;
    float4 b = uB[j], v = uBP[j]; if (v.x < 0.) continue;
    float2 q = world - rW(C, b.xy + b.zw * .5), h = b.zw * .5 * uRecK;
    float r = min(v.x * uRecK, min(h.x, h.y));
    float d = rbox(q, h, r) / uRecK - SLOT89; if (d < P[181] || d > P[182]) continue;
    float3 proj = cast5(C, keyZ5(C, v));
    float sd = rbox(q / uRecK - proj.xy, h / uRecK, r / uRecK);
    float projected = shade5(sd, proj.z);
    // Keep a little contact occlusion even when the cap is below the lip.
    float root = P[183] * (1. - smoothstep(0., P[184], d));
    s = max(s, max(root, projected));
  }
  return s;
}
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
// ---- The Deck's aluminium (silver and black share every function; only the scene values differ).
// Integer hash: no direction and no pattern on any GPU, -.5 to .5.
static float white23(int2 c) {
  uint n = uint(c.x + 4096) * 1597334677u ^ uint(c.y + 4096) * 3812015801u;
  n = (n ^ (n >> 15u)) * 2246822519u; n = (n ^ (n >> 13u)) * 3266489917u; n = n ^ (n >> 16u);
  return float(n >> 8u) / 16777215. - .5;
}
// Fine grain fixed to the panel: independent specks with a little of the four neighbours taken away.
static float deckGrain(thread Ctx& C, float2 p) {
  int2 c = int2(floor(p / P[195]));
  float around = white23(c + int2(1, 0)) + white23(c - int2(1, 0)) + white23(c + int2(0, 1)) + white23(c - int2(0, 1));
  return (white23(c) - P[196] * around) / P[197];
}
static float toLamp(thread Ctx& C, float2 n) { return smoothstep(P[199], P[200], facing89(C, n)); }
static float offLamp(thread Ctx& C, float2 n) { return smoothstep(P[199], P[201], -facing89(C, n)); }
static float3 deckTone(thread Ctx& C, float3 face, float2 n, float k, float up, float down) {
  return face * (1. + k * (up * toLamp(C, n) - down * offLamp(C, n)));
}
// The anodised face: one even tone, the broad lamp lobe and the grain. Drawn once per pixel, for the plate and the knob ring.
static float3 deckPlate(thread Ctx& C, float2 p, float2 world) {
  float3 L = normalize(uRecLamp - float3(world, RMS * RDECK));
  float2 H = L.xy / (1. + L.z);
  float2 axis = sun89(C);
  float a = dot(axis, H), b = dot(float2(-axis.y, axis.x), H);
  float w = uMetal.x;
  float spec = exp(-(a * a + P[141] * b * b) / (w * w));
  float tilt = deckGrain(C, p);
  float grain = P[145] * tilt * (P[146] + P[147] * sqrt(spec)) + P[148] * (tilt * tilt - P[149]);
  if (grain < 0.) grain *= P[198];
  float3 base = mix3(uPlateTop, uRecPlate, clamp(p.y / uDevice.y, 0., 1.));
  return base + float3(spec * uMetal.y / 255. + grain * uPlateGrain);
}
// How much lamp light reaches the edge here: 1 at the corner nearest the lamp, less with the distance.
static float lampReach(thread Ctx& C, float2 world, float2 h) {
  float z = uRecLamp.z - RMS * RDECK;
  float2 corner = RC + sign(uRecLamp.xy - RC) * h;
  float2 a = uRecLamp.xy - corner, b = uRecLamp.xy - world;
  return min(1., (dot(a, a) + z * z) / (dot(b, b) + z * z));
}
// Outer edge: outline, one cut, plate. One construction for both finishes; the tone turns with the lamp through the side corners.
static float3 deckEdge(thread Ctx& C, float3 plate, float2 n, float depth, float2 world, float2 h) {
  float on = smoothstep(-P[202], P[202], facing89(C, n));
  float line = cover89(C, P[203] - depth), cut = cover89(C, P[204] - depth);
  float soft = exp(-max(depth - P[204], 0.) / P[205]);
  float reach = pow(lampReach(C, world, h), P[206]);
  float3 lit = plate * (1. + P[207] * cut * (P[208] + P[209] * reach));
  float3 off = plate * (1. - max(P[210] * cut, P[211] * soft));
  return mix3(off, lit, on) * (1. - line * mix(P[212], P[213], on));
}
// Screen frame: a thin lip, then a dark wall down to the glass. The lip faces out, so only the far one is lit.
static float3 deckScreen(thread Ctx& C, float3 plate, float2 outer, float t, float3 glass) {
  float in = smoothstep(-P[214], P[214], facing89(C, -outer));
  float3 seal = float3(P[39]) / 255.;
  float3 printC = mix(uCol[7].xyz, float3(P[40]), float3(P[41]));
  float3 lip = plate * mix(P[216], P[217], in);
  float3 wall = mix3(plate * P[218] * (1. + P[219] * in), seal, smoothstep(P[215], WALL89, t));
  float3 inner = mix3(mix3(lip, wall, cover89(C, t - P[215])), seal, cover89(C, t - WALL89));
  inner = mix3(inner, printC, cover89(C, t - WALL89 - SEAL89));
  inner = mix3(inner, glass, cover89(C, t - WALL89 - SEAL89 - PRINT89));
  return mix3(plate, inner, cover89(C, t));
}
// Rounded shoulder of a key or the slider thumb, separate from the slot.
static float3 deckShoulder(thread Ctx& C, float3 face, float2 n, float d, float press, float s) {
  float k = s * (1. - smoothstep(P[225], P[226] + .5 / uDpr, d));
  return face * (1. - k * P[229] * offLamp(C, n))
    + k * (1. - P[57] * press) * toLamp(C, n) * (face * P[227] + P[228] * (1. - face));
}
// Shadow of a solid part of the given height: the projection of its whole side, not of its top face alone.
static float solidShade(thread Ctx& C, float2 q, float2 h, float r, float height) {
  float s = 0.;
  for (int j = 1; j <= 6; j++) {
    float3 proj = cast5(C, height * float(j) / 6.);
    s = max(s, shade5(rbox(q - proj.xy, h, r), proj.z));
  }
  return s;
}
// Shadow and contact shade of every key and the knob ring on the plate.
static float deckPlateShade(thread Ctx& C, float2 world) {
  float s = 0.;
  for (int j = 0; j < MAXB; j++) {
    if (j >= uNB) break;
    float4 b = uB[j], v = uBP[j]; if (v.x < 0.) continue;
    float2 q = (world - rW(C, b.xy + b.zw * .5)) / uRecK, h = b.zw * .5;
    float r = min(v.x, min(h.x, h.y));
    float sd = rbox(q, h, r), d = sd - P[220];
    if (d < P[232]) continue;
    float height = keyZ5(C, v) * (v.z < 0. ? 1. - P[235] * uKnob.w : 1.);
    // Past its longest reach a part adds nothing.
    float3 longest = cast5(C, height);
    if (d > P[234] && sd > length(longest.xy) + longest.z) continue;
    float root = P[233] * (1. - smoothstep(0., P[234], d));
    s = max(s, max(root, solidShade(C, q, h, r, height)));
  }
  return s;
}
// The knob: a flat ring with cut marks, a dark gap and the red cap with a rounded shoulder.
static float3 deckRing(thread Ctx& C, float2 p, float2 kq, float rho, float2 rad, float3 light) {
  float aa = 1. / uDpr;
  float3 pig = uCol[12].xyz;
  if (rho > 29.) {
    // A mark every 12 degrees, five of them major: a dark groove and one thin wall that faces the lamp.
    float pitch = 12. * 0.017453292519943295;
    float a = atan2(kq.x, -kq.y), n = floor(a / pitch + .5);
    bool major = abs(n) <= 10. && gmod(abs(n), 5.) < .5;
    float halfW = major ? P[236] : P[237], inner = major ? 28.85 : 30.6;
    float across = (a - n * pitch) * rho;
    float span = clamp((rho - inner) / aa + .5, 0., 1.) * clamp((32.6 - rho) / aa + .5, 0., 1.);
    float groove = clamp((halfW - across) / aa + .5, 0., 1.) - clamp((-halfW - across) / aa + .5, 0., 1.);
    float facing = facing89(C, float2(-rad.y, rad.x)), e = (facing > 0. ? -across : across) - halfW;
    float wall = clamp((P[238] - e) / aa + .5, 0., 1.) - clamp(-e / aa + .5, 0., 1.);
    pig *= 1. - P[239] * (major ? P[240] : 1.) * groove * span;
    pig *= 1. + P[241] * abs(facing) * wall * span;
    if (major) {
      float fill = clamp((halfW - P[243] - abs(across)) / aa + .5, 0., 1.) * span;
      pig = mix3(pig, float3(P[130], P[131], P[132]), P[242] * fill);
    }
  }
  float press = uKnob.w, facing = facing89(C, rad), gap = rho - 23.;
  // The same anodised metal and lamp as the plate; turning leaves only a faint bow along the lamp axis.
  float3 c = pig + P[244] * light + float3(P[245] * (facing * facing - .5));
  float under = solidShade(C, kq / uRecK, float2(23.), 23., P[193] - P[194] * press);
  c *= 1. - P[246] * under - P[247] * (1. - smoothstep(P[249], P[249] + P[248], gap));
  c = deckTone(C, c, rad, cover89(C, P[251] - (34. - rho)), P[253], P[254]);
  c = deckTone(C, c, -rad, cover89(C, P[252] - (gap - P[249])), P[253], P[254]);
  return mix3(c, uCol[12].xyz * P[250], cover89(C, P[249] - gap));
}
static float3 deckCap(thread Ctx& C, float2 p, float2 kq, float rho, float2 rad) {
  // Even face, rounded shoulder, one narrow crest where the shoulder looks into the lamp.
  float d = 23. - rho, turn = pow(clamp(1. - d / P[255], 0., 1.), P[256]);
  float3 c = uCol[6].xyz * (1. + P[257] * dot(kq / uRecK, sun89(C)) / 23. + P[258] * deckGrain(C, p));
  float x = (d - P[259]) / P[260];
  float up = toLamp(C, rad) * max(P[262] * turn, P[261] * exp(-x * x));
  c = c * (1. + up - P[263] * turn * offLamp(C, rad)) + float3(0., P[264], P[264]) * up;
  return c * (1. - P[140] * uKnob.w);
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
  // (The prototype also computes a ground shadow here that it never uses; omitted.)
  if (cover <= 0.) return float4(0.);
  if (uDebugGrain == 1) return float4(float3(pixelGrain(C) + .5) * cover, cover);

  float grainP = pixelGrain(C);
  float3 tint = uRecPlate + grainP * P[72]; float gloss = P[69], rough = P[70];
  float skyP = 1.;
  if (uFlat == 1) {
    float3 L0 = normalize(float3(uRecLamp.xy - RC, uRecLamp.z - RMS * RDECK)); float3 H0 = normalize(L0 + float3(0, 0, 1));
    float2 e0 = H0.xy / max(P[0], H0.z) / float2(P[73], P[74]); float s0 = exp(-P[2] * dot(e0, e0));
    tint = (uRecPlate - P[69] * s0) / (P[16] + P[5] * L0.z) + grainP * uPlateGrain; skyP = 0.;
    if (uCalib >= 1) {
      float3 lin = mix3(uPlateTop, uRecPlate, clamp(p.y / uDevice.y, 0., 1.));
      float2 gc = float2(P[75] * uDevice.x, P[76] * uDevice.y); float2 gr = float2(P[77] * uDevice.x, P[78] * uDevice.y);
      float tt = length((p - gc) / gr); float ga = P[79] * max(0., 1. - tt / P[80]);
      tint = lin * (1. - ga) + ga + uPlateLift + grainP * uPlateGrain;
      if (uCalib == 2) skyP = 1.;
    }
  } else tint += P[71] * 1. * clamp((P[9] - world.y) / P[10], 0., 1.);
  float occlusion = 1.;
  float z = RMS * RDECK;
  bool inWell = false; float3 col = float3(0.);
  // The hull face, computed once for the plate and for every mouth cut into it.
  float3 hull, plate = float3(0.);
  float2 rimN = edgeDir(lp, hW, cornerW);
  float depth = -dW / uRecK;
  if (uCompactPlate <= 0.) {
    plate = deckPlate(C, p, world);
    hull = deckEdge(C, plate, rimN, depth, world, hW);
  } else {
    hull = anodised(C, p, world);
    float roll = exp(-max(depth, 0.) / (P[150] * uMetal.z));
    hull += float3(roll * (P[151] * light89(C, rimN) - P[152]));
    // D910: softer lit edge on the outer hull only. The lit cut is narrower and, on the dark finish, weaker; on silver the
    // brightest part of the lit cut is eased into the display range. Roll, shadowed cuts and inner rims keep uMetal.
    float litCut = smoothstep(P[167], P[168], facing89(C, rimN));
    float cutWidth = mix(uMetal.z, P[169], litCut);
    float cutGain = uNight ? mix(uMetal.w, P[170], litCut) : uMetal.w;
    hull = mill(C, hull, rimN, depth, cutWidth, cutGain);
    if (!uNight) {
      float fade = litCut * (1. - smoothstep(cutWidth, cutWidth + P[173], depth));
      hull -= P[172] * fade * max(hull - float3(P[171]), float3(0.));
    }
  }
  float cellShadow = 0.;
  for (int i = 0; i < MAXW; i++) { if (i >= uNW) break;
    float4 w = uW[i]; float4 wp = uWP[i];
    float2 cW = rW(C, w.xy + w.zw * .5); float2 h = w.zw * .5 * uRecK; float corner = min(wp.x * uRecK, min(h.x, h.y));
    float2 q = world - cW; float sd = rbox(q, h, corner);
    int fm = int(wp.z); float gi = wp.w;
    bool cell = gi > 0. && gi < 1.5;
    if (cell && sd > 0.) {
      float3 proj = cast5(C, P[185]);
      float cast = rbox(q / uRecK - proj.xy, h / uRecK, 0.);
      cellShadow = max(cellShadow, shade5(cast, proj.z));
    }
    if (sd > aaW) continue;
    // Outside the AA footprint keep the receiver shadow right up to the mouth.
    if (fm == 12 && sd >= .499 * aaW) continue;
    if (cell) {
      // The ribs span the short edge of the widget in either orientation.
      if (sd >= .499 * aaW) continue;
      bool horizontal = uDevice.x > uDevice.y;
      float across = horizontal ? q.x : q.y;
      float span = horizontal ? h.x : h.y;
      float3 plateC = hull;
      float3 glassC = uCol[8].xyz + float3((6. / 255.) * (.5 - .5 * across / span));
      float ty = (span - abs(across)) / uRecK;
      float2 normal = horizontal ? float2(sign(across), 0.) : float2(0., sign(across));
      float lit = shade89(C, normal), f = smoothstep(P[81], P[82], ty);
      // A small glass reflection lifts the shaded inset; the lit lip already reflects the softbox.
      float reflected = (1. - lit) * (uNight ? 7. : 5.) / 255.;
      float3 lip = plateC * (P[83] + P[84] * lit - P[85] * f) + float3(lit * P[86] * (1. - f) + reflected);
      float3 gasket = mix3(lip, float3(P[87] + reflected), cover89(C, ty - P[88]));
      col = mix3(plateC, mix3(gasket, glassC, cover89(C, ty - P[89])), cover89(C, -sd / uRecK));
    } else if (gi > 0. && gi < 3.5 && uMxFlush > 0) {
      // small LCD: flush printed black surround on the glass plane, one seam
      float3 plateC = hull;
      float gdF = rbox(q, h - 6. * uRecK, 3. * uRecK);
      float3 scF = mix3(uCol[7].xyz, uCol[8].xyz, clamp(.5 - gdF / aaW, 0., 1.));
      float seam = 1. - smoothstep(.0, P[90] * uRecK, -sd);
      float3 c2 = mix3(scF, plateC * P[91], seam);
      col = mix3(plateC, c2, clamp(.5 - sd / aaW, 0., 1.));
    } else if (gi > 0. && uCalib >= 1) {
      float3 plateC = hull;
      float2 outward = edgeDir(q, h, corner);
      float3 glass = uCol[8].xyz + float3(P[92] * smoothstep(-.9, .9, dot(q / h, sun89(C))));
      col = uCompactPlate > 0. ? lcd89(C, plateC, outward, -sd / uRecK, glass) : deckScreen(C, plateC, outward, -sd / uRecK, glass);
      {
        float3 proj = cast5(C, P[185]);
        float rim = rbox(q / uRecK - proj.xy, h / uRecK, corner / uRecK);
        col *= 1. - P[186] * shade5(-rim, proj.z) * cover89(C, -sd / uRecK);
      }
    } else if (gi > 0.) {
      // legacy display pocket (uCalib 0; not used by D26)
      float drop = RMS * 10.; float lip = min(.5, drop * .16); float foot = drop * .58; float inset = lip + foot;
      if (-sd < inset) {
        float lo = 0., hi = drop;
        for (int k = 0; k < 12; k++) { float zz = (lo + hi) * .5; if (sd + pocketSection(zz, drop, lip, foot).x < 0.) lo = zz; else hi = zz; }
        float rise = (lo + hi) * .5;
        float2 ns = -edgeDir(q, h, corner) * pocketSection(rise, drop, lip, foot).y;
        float3 wc = studio(C, tint, gloss, rough, ns, world, z - rise, true, skyP, 0.);
        col = mix3(hull, wc, clamp(.5 - sd / aaW, 0., 1.));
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
      float3 metal = hull;
      // Keys are the common prefix of uB and uW. The socket is the last well.
      bool knob = corner > 20. * uRecK;
      float t = -sd / uRecK;
      if (uCompactPlate > 0.) col = mix3(metal, pocket89(C, metal, edgeDir(q, h, corner), t), cover89(C, t));
      else if (t >= SLOT89 + aa) col = metal;   // under the opaque part
      else {
        // One slot of the same width and tone on every side of the part.
        float in = t - SLOT89 + P[220];
        float3 mouth = metal * (1. - uFinish820.x * deckPlateShade(C, world));
        float3 bed = metal * mix(P[221], P[222], clamp(in / P[220], 0., 1.));
        if (knob) bed = mix3(mouth, bed, P[224]);
        else if (int(uBP[i].z) == 5) bed = mix3(mouth, bed, P[223]);
        col = mix3(mouth, bed, cover89(C, in));
      }
    } else if (fm == 9) {
      // range track and thumb
      float3 metal = hull;
      float depth = max(0., -sd / uRecK);
      float wall = 1. - smoothstep(P[95], P[96], depth);
      float2 wn = edgeDir(q, h, corner);
      float facing = light89(C, wn);
      float base = 0., contact = 0.;
      {
        float2 tq = world - rW(C, uThumb.xy + uThumb.zw * .5);
        float2 th = uThumb.zw * .5 * uRecK;
        float dist = max(0., rbox(tq, th, 3. * uRecK) / uRecK);
        // No secondary shadow under the opposite wall.
        base = P[97] + wall * (P[98] + P[99] * facing);
        float3 slide = cast5(C, P[187]), lip = cast5(C, P[188]);
        float under = shade5(rbox(tq / uRecK - slide.xy, th / uRecK, 3.), slide.z);
        float inside = shade5(-rbox(q / uRecK - lip.xy, h / uRecK, corner / uRecK), lip.z);
        contact = P[189] * (1. - smoothstep(P[190], P[191], dist)) + P[192] * max(under, inside);
      }
      float3 res = metal - float3((base + contact * (1. - P[108] * wall)) / 255.);
      if (uNight) res = uCol[9].xyz + (metal - uRecPlate) * P[109] + float3((wall * (P[110] - P[111] * facing) - P[112] * contact * (1. - P[108] * wall)) / 255.);
      col = mix3(metal, res, clamp(.5 - sd / aaW, 0., 1.));
    } else {
      // knob socket (legacy material 11 / plain; D26 draws the socket as material 12)
      float bev = 1.5; float roll = 1. - smoothstep(0., bev, -sd);
      float2 ns = -.85 * edgeDir(q, h, corner) * roll;
      float3 ft = fm == 11 ? uCol[11].xyz : tint;
      float rgh = fm == 11 ? .43 : rough, gls = fm == 11 ? .06 : gloss;
      float3 wc = studio(C, ft, gls, rgh, ns, world, z - RMS * 3., true, fm == 11 ? 0. : 1., 0.);
      float lipS = rbox(q - ray * 2.25 * uRecLamp.z / uRecLamp.z, h, corner);
      wc *= 1. - .23 * smoothstep(-1., 1.3, lipS);
      col = mix3(hull, wc, clamp(.5 - sd / aaW, 0., 1.));
    }
    inWell = true; break;
  }
  if (!inWell) {
    occlusion *= 1. - uFinish820.x * (uCompactPlate > 0. ? keyPlateShade(C, world) : deckPlateShade(C, world));
    // Most of the glass shade is inside its lip. The ribs receive the faint cast.
    col = hull * occlusion * (1. - P[186] * uFinish820.x * cellShadow / 3.);
  }
  // Glance and the edge widget draw their controls over this plate.
  if (uCompactPlate > 0.) return float4(clamp3(col, 0., 1.) * cover, cover);
  // raised parts
  for (int i = 0; i < MAXB; i++) { if (i >= uNB) break;
    float4 pr = uBP[i]; if (pr.z < 0.) continue;
    float4 b = uB[i]; float2 c = rW(C, b.xy + b.zw * .5); float2 h = b.zw * .5 * uRecK; float corner = min(abs(pr.x) * uRecK, min(h.x, h.y));
    float2 q = world - c; float sd = rbox(q, h, corner);
    if (sd > aaW) continue;
    bool thumb = pr.x < 0.;
    float press = max(pr.w, 0.), hov = max(-pr.w, 0.);
    int mraw = int(pr.z); bool dsh = mraw >= 20; int m = dsh ? mraw - 20 : mraw;
    float3 kt; float kg, kr, gr, rv;
    if (thumb) { kt = uCalib >= 1 ? uCol[14].xyz : uCol[2].xyz; kg = P[113]; kr = P[114]; gr = 0.; rv = 0.; }
    else { kt = uCol[m].xyz; kg = P[93]; kr = P[94]; gr = P[115]; rv = P[116]; }
    bool dis = m == 5;
    if (dis) kt = uNight ? uCol[5].xyz : mix3(tint, uCol[2].xyz, P[117]);
    float g = hashGrain(q);
    float3 tt = kt + g * gr; float rr2 = kr + g * rv;
    float travel = thumb ? 0. : (dis ? 4. : recTravel(C, pr));
    float kz = RMS * (thumb ? RDECK : (RDECK + 16.45 - travel));
    float2 en = edgeDir(q, h, corner);
    float3 kc = studio(C, tt, kg, rr2, float2(0.), world, kz, true, 0., hov);
    kc = deckShoulder(C, kc, en, -sd / uRecK, press, dis ? P[118] : thumb ? P[119] : 1.);
    if (!thumb && kt.g > P[231]) kc *= 1. + P[230] * deckGrain(C, p);
    if (m == 4) { // model key window (D24 content), a shallow pocket in the porcelain
      float2 wq = q - uWin.xy * uRecK; float2 wh = uWin.zw * uRecK; float wr = uWinR * uRecK; float wd = rbox(wq, wh, wr);
      if (wd < aaW) {
        float lit = shade89(C, edgeDir(wq, wh, wr));
        float3 wc = studio(C, uCol[10].xyz, P[93], P[94], float2(0.), world, kz - 1., true, 0., 0.);
        wc += float3((lit * P[120] - P[121]) / 255.) * (1. - smoothstep(P[122], P[123], -wd / uRecK));
        kc = mix3(kc, wc, cover89(C, -wd / uRecK));
      }
    }
    if (!thumb && !dis) {
      float seat = 1. - smoothstep(P[124], P[125], -sd / uRecK);
      kc *= 1. - press * ((m == 1 ? P[126] : m == 2 ? P[127] : m == 4 ? P[128] : P[129]) + uFinish820.z * seat);
    }
    col = mix3(col, kc, clamp(.5 - sd / aaW, 0., 1.));
    break;
  }
  // knob (D24 geometry)
  float2 kc0 = rW(C, uKnob.xy); float2 kq = world - kc0; float rho = length(kq) / uRecK; float2 rad = runit(kq);
  float dB = (rho - 34.) * uRecK;
  if (dB < aaW) {
    float3 base = mix3(uPlateTop, uRecPlate, clamp(p.y / uDevice.y, 0., 1.));
    float capCover = clamp(.5 - (rho - 23.) / aa, 0., 1.);
    float3 cc = capCover < 1. ? deckRing(C, p, kq, rho, rad, plate - base) : float3(0.);
    if (capCover > 0.) cc = mix3(cc, deckCap(C, p, kq, rho, rad), capCover);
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
// y itself, so the port gets the GL value: rows and the per-pixel grain land where WebGL put them.
// Optional control ink over the recorder material. The base render uses the same shader with an empty overlay.
struct TEOverlay {
  float4 flags; // lamp count, signed focus inset (negative is light ink), knob needle present, focus radius
  float4 focus;
  float4 lamps[48]; // two float4s per lamp: centre and radius, then core, glow colour and glow opacity
};

// Each field occupies complete float4 lanes in TEShellDynamicUniforms.lampInk.
struct TELampGlowInk {
  float4 color;
  float4 disk;
  float4 coverage[2];
};
struct TELampLensInk {
  float4 start, middle, end, center, rim, edge;
};
struct TELampInk {
  float4 radii[2];
  TELampGlowInk glow[4]; // orange far/near, then white far/near
  TELampLensInk lens[10]; // silver and black rows in grey/dark/light/model/tier order
  float4 tierOrange[3], tierWhite[3];
  float4 rasterKnots[2], orangeRaster[2], whiteRaster[2];
  float4 coreRaster;
  float4 tierLitGeometry[2]; // orange and white highlight offset (xy) and radius scale (z)
  float4 tierShadeRadii[2], tierShadeCoverage[2];
  float4 tierSilverOff, tierBlackOff; // base RGB and inset shadow opacity
  float4 tierEdges; // silver and black shadow Y offsets, then white rim width and opacity
  float4 pointerInk;
};

static float sampleProfile(float r, constant float* radii, constant float* coverage) {
  for (int j = 1; j < 8; ++j) {
    if (r <= radii[j]) {
      float u = clamp((r - radii[j-1]) / (radii[j] - radii[j-1]), 0., 1.);
      return mix(coverage[j-1], coverage[j], u);
    }
  }
  return coverage[7];
}

static float3 rampColor(float distance, float4 a, float4 b, float4 c) {
  float3 color = mix3(a.rgb, b.rgb, clamp((distance - a.w) / (b.w - a.w), 0., 1.));
  return mix3(color, c.rgb, clamp((distance - b.w) / (c.w - b.w), 0., 1.)) / 255.;
}

// The Settings chassis shares the Metal grain and the control-ink pass with the deck.
struct TEWindowInk {
  float4 plate; // enabled, radius, edge width, grain amplitude
  float4 key; // key radius, seam width, highlight height, highlight opacity
  float4 shade; // shadow offset, blur, opacity, pressed inset depth
  float4 top, middle, bottom, edgeTop, edgeBottom;
  float4 face, seam, pressed, pressedTop;
  float4 lampOn, lampOff, glow[2];
};

static float4 windowScene(thread Ctx& C, float2 p, constant TEWindowInk& W) {
  float2 halfSize = uDevice * .5;
  float coverage = cover89(C, -rbox(p - halfSize, halfSize, W.plate.y));
  if (coverage <= 0.) return float4(0.);
  float y = saturate(p.y / uDevice.y) * 2.;
  float3 ink = y <= 1. ? mix3(W.top.rgb, W.middle.rgb, y) : mix3(W.middle.rgb, W.bottom.rgb, y - 1.);
  ink += pixelGrain(C) * W.plate.w;
  ink = mix3(ink, W.edgeTop.rgb, cover89(C, W.plate.z - p.y));
  ink = mix3(ink, W.edgeBottom.rgb, cover89(C, W.plate.z - (uDevice.y - p.y)));

  for (int i = 0; i < uNB; ++i) {
    float4 bounds = uB[i];
    float2 h = bounds.zw * .5;
    float2 q = p - bounds.xy - h;
    if (abs(q.x) > h.x + W.key.y + 1. / uDpr || abs(q.y) > h.y + W.shade.x + W.shade.y + 1. / uDpr) continue;
    bool pressed = uBP[i].z > 0. || uBP[i].w > 0.;
    if (!pressed && abs(q.x) <= h.x && q.y >= h.y) {
      float shadow = roundedCoverage(q - float2(0., W.shade.x), h, W.key.x, W.shade.y);
      ink *= 1. - shadow * W.shade.z;
    }
    float d = rbox(q, h, W.key.x);
    ink = mix3(ink, W.seam.rgb, cover89(C, W.key.y - d));
    float top = q.y + h.y;
    float3 cap = pressed ? mix3(W.pressedTop.rgb, W.pressed.rgb, smoothstep(0., W.shade.w, top))
                         : mix3(W.face.rgb, float3(255.), cover89(C, W.key.z - top) * W.key.w);
    ink = mix3(ink, cap, cover89(C, -d));
  }
  return float4(saturate(ink / 255.) * coverage, coverage);
}

static float3 controlInk(thread Ctx& C, float2 p, float4 base, constant TEOverlay& O, constant TELampInk& I,
                         constant TEWindowInk& W) {
  float3 rgb = base.rgb;
  for (uint i = 0; i < uint(O.flags.x); ++i) {
    float4 geometry = O.lamps[i * 2], light = O.lamps[i * 2 + 1];
    float2 local = p - geometry.xy;
    float distance = length(local) - geometry.z;
    if (W.plate.x != 0.) {
      float3 back = rgb;
      if (light.y > 0.) {
        float strength = sampleProfile(length(local), (constant float*)I.radii, (constant float*)W.glow);
        rgb = mix3(rgb, W.lampOn.rgb * (base.a / 255.), strength * light.z);
      }
      float3 lens = light.x > 0. ? W.lampOn.rgb : W.lampOff.rgb;
      rgb = mix3(back, mix3(rgb, lens * (base.a / 255.), cover89(C, -distance)), light.w);
      continue;
    }
    if (distance > 8.) continue;
    float4 coreRaster = I.coreRaster;
    float center = cover89(C, -distance - (light.x > 0. ? coreRaster.w : 0.));
    float3 original = rgb;
    int style = int(geometry.w);
    if (light.y > 0.) {
      float r = length(local) + (I.radii[0].x - geometry.z);
      bool orange = light.y < 1.5;
      int farLayer = orange ? 0 : 2;
      constant float4* raster = orange ? I.orangeRaster : I.whiteRaster;
      r += sampleProfile(r, (constant float*)I.rasterKnots, (constant float*)raster);
      // Composite the broad glow before the narrow glow, then paint the lens over both.
      for (int lane = farLayer; lane <= farLayer + 1; ++lane) {
        constant TELampGlowInk& layer = I.glow[lane];
        float strength = sampleProfile(r, (constant float*)I.radii, (constant float*)layer.coverage) * layer.color.a * light.z;
        rgb = mix3(rgb, layer.color.rgb * (base.a / 255.), strength);
      }
    }
    float3 lens;
    if (light.x == 0.) {
      constant TELampLensInk& off = I.lens[style + (uNight ? 5 : 0)];
      float4 spec = off.center, rim = off.rim, edge = off.edge;
      if (style == 4) {
        float4 finish = uNight ? I.tierBlackOff : I.tierSilverOff;
        float y = uNight ? I.tierEdges.y : I.tierEdges.x;
        float shade = sampleProfile(length(local - float2(0., y)),
                                    (constant float*)I.tierShadeRadii, (constant float*)I.tierShadeCoverage);
        lens = finish.rgb * ((1. - shade * finish.a) / 255.);
      } else {
        float2 fromCenter = spec.xy * 2. - 1.;
        float farCorner = length(1. + abs(fromCenter));
        float t = length(local / geometry.z - fromCenter) / (farCorner * spec.z);
        lens = rampColor(t, off.start, off.middle, off.end) * (1. - edge.w);
        float border = 1. - cover89(C, -distance - rim.w);
        lens = mix3(lens, rim.rgb / 255., border * spec.w);
        float spot = length(local / geometry.z - float2(-.32, -.40)) / 1.9;
        lens = mix3(lens, float3(1.), edge.z * (1. - smoothstep(.14, .26, spot)));
      }
      float lowerEdge = max(0., cover89(C, geometry.z - length(local - float2(0., edge.x))) - center);
      rgb = mix3(rgb, float3(base.a), lowerEdge * edge.y);
    } else if (style == 4) {
      bool orange = light.x < 1.5;
      float4 highlight = I.tierLitGeometry[orange ? 0 : 1];
      float t = length(local / geometry.z + highlight.xy) / highlight.z;
      constant float4* ink = orange ? I.tierOrange : I.tierWhite;
      lens = rampColor(t, ink[0], ink[1], ink[2]);
      if (!orange) {
        float rim = 1. - cover89(C, -distance - I.tierEdges.z);
        lens *= 1. - rim * I.tierEdges.w;
      }
    } else {
      float t = length(local / geometry.z + float2(.1, .16)) / 1.6;
      if (light.x < 1.5) t -= coreRaster.x * (1. - smoothstep(coreRaster.y, coreRaster.z, t));
      if (light.x < 1.5) {
        lens = mix3(float3(255., 244., 236.), float3(255., 154., 124.), clamp((t - .22) / .24, 0., 1.));
        lens = mix3(lens, float3(232., 99., 76.), clamp((t - .46) / .32, 0., 1.));
        lens = mix3(lens, float3(201., 80., 60.), clamp((t - .78) / .22, 0., 1.)) / 255.;
      } else {
        lens = mix3(float3(255.), float3(244., 243., 238.), clamp((t - .3) / .3, 0., 1.));
        lens = mix3(lens, float3(217., 216., 210.), clamp((t - .6) / .4, 0., 1.)) / 255.;
      }
    }
    rgb = mix3(original, mix3(rgb, lens * base.a, center), light.w);
  }
  if (O.flags.z != 0.) {
    float angle = uKnob.z;
    float2 q = p - uKnob.xy;
    float2 rotated = float2(cos(angle) * q.x + sin(angle) * q.y, -sin(angle) * q.x + cos(angle) * q.y);
    float d = rbox(rotated - float2(0., -14.), float2(1.2, 6.), 1.2);
    // The pointer is a filled slot: the wall on the lamp side shades it, whatever way the knob is turned.
    float2 u = q + P[265] * sun89(C);
    float2 shifted = float2(cos(angle) * u.x + sin(angle) * u.y, -sin(angle) * u.x + cos(angle) * u.y);
    float lit = cover89(C, -rbox(shifted - float2(0., -14.), float2(1.2, 6.), 1.2));
    float3 shade = float3(P[267], P[268], P[269]);
    float3 ink = mix3(I.pointerInk.rgb, shade, P[266] * (1. - lit));
    rgb = mix3(rgb, ink * (base.a / 255.), cover89(C, -d));
  }
  if (O.flags.y != 0.) {
    float2 h = O.focus.zw * .5;
    float d = rbox(p - O.focus.xy - h, h, min(O.flags.w, min(h.x, h.y))) + abs(O.flags.y);
    float coverage = cover89(C, 1. - d) * cover89(C, d);
    float3 ink = (O.flags.y < 0. ? float3(255., 241., 222.) : float3(65., 66., 68.)) / 255.;
    rgb = mix3(rgb, ink * base.a, coverage);
  }
  return rgb;
}

fragment float4 teShellFragment(TEVertexOut in [[stage_in]], constant TEUniforms& U [[buffer(0)]],
                                constant float* K [[buffer(1)]], constant TEOverlay& O [[buffer(2)]],
                                constant TELampInk& lamps [[buffer(3)]], constant TEWindowInk& window [[buffer(4)]]) {
  Ctx C; C.u = &U; C.k = K; C.gCal = 0;
  float heightPx = U.canvas.y * U.canvas.z;
  C.glFrag = float2(in.position.x, heightPx - in.position.y);
  float2 fc = float2(C.glFrag.x, heightPx - C.glFrag.y) / uDpr;
  float2 p = fc - uOrigin;
  float4 base = window.plate.x != 0. ? windowScene(C, p, window) : recorderScene(C, p);
  if (base.a == 0. || all(O.flags.xyz == 0.)) return base;
  return float4(controlInk(C, p, base, O, lamps, window), base.a);
}
"""#
}

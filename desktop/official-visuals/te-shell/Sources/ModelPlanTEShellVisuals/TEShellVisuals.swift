// SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0
// Copyright (c) 2026 ModelPlan. All rights reserved.
// The official TE shell material (D822): the Metal port of the frozen D26 v2 prototype shader (D845) with the approved
// metal, edge, keys and light of the Deck, Glance and the edge widget, and its scene files (geometry uniforms and the
// material parameter table, D833). Portions of the lighting maths are derived from oyn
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
    "lcd.sealLevel",
    "lcd.printLevel",
    "lcd.printMix",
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
    "hull.grain.tilt",
    "hull.grain.base",
    "hull.grain.lobe",
    "hull.grain.glint",
    "hull.grain.glintMean",
    "shadow.projection.pixelCoverage",
    "shadow.projection.penumbra",
    "shadow.key.thumbHeight",
    "shadow.key.ringHeight",
    "shadow.key.lowHeight",
    "shadow.key.capHeight",
    "shadow.key.maxTravel",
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
    // The light on the metal: an even slope across the surface and the fall from the corner nearest the lamp; then the share of it that each kind of part takes.
    "fall.across",
    "fall.gain",
    "fall.depth",
    "fall.reach",
    "fall.right",
    "fall.down",
    "fall.ease",
    "fall.key",
    "fall.pageKey",
    "fall.disabledKey",
    "fall.cap",
    // The blasted grain of the metal; the finer grain of the pale keys and the cap.
    "hull.grain.cell",
    "hull.grain.fineCell",
    "hull.grain.norm",
    "hull.grain.dark",
    "keyGrain.cell",
    "keyGrain.neighbours",
    "keyGrain.norm",
    // How far a rounded shoulder has turned to the lamp, or away from it.
    "lamp.from",
    "lamp.toFull",
    "lamp.offFull",
    // Outer edge: line, crest and glow on the lamp side; shade, rebound and rim on the other.
    "edge.turnFrom",
    "edge.turnTo",
    "edge.line",
    "edge.lineOff",
    "edge.lineLit",
    "edge.reachShape",
    "edge.near",
    "edge.far",
    "edge.crest",
    "edge.crestWidth",
    "edge.crestShape",
    "edge.glow",
    "edge.glowRun",
    "edge.along",
    "edge.corner",
    "edge.cornerRun",
    "edge.shade",
    "edge.shadeRun",
    "edge.rebound",
    "edge.reboundAt",
    "edge.reboundWidth",
    "edge.rim",
    "edge.rimWidth",
    "edge.smooth",
    "edge.smoothRun",
    // The lip and wall of the recessed screen, and the joint of the flush one.
    "lcd.turnFrom",
    "lcd.turnTo",
    "lcd.lip",
    "lcd.lipOff",
    "lcd.lipLit",
    "lcd.lipFloor",
    "lcd.wallOff",
    "lcd.wallLit",
    "lcd.wallFloor",
    "lcd.wallFoot",
    "lcd.floor.r",
    "lcd.floor.g",
    "lcd.floor.b",
    "smallLcd.line",
    "smallLcd.lineOff",
    "smallLcd.lineLit",
    "smallLcd.lineFloor",
    "smallLcd.glint",
    "smallLcd.glintTo",
    // Keys and the knob.
    "keySlot.width",
    "keySlot.top",
    "keySlot.root",
    "keySlot.disabledMix",
    "keySlot.knobMix",
    "shoulder.from",
    "shoulder.width",
    "shoulder.up",
    "shoulder.lift",
    "shoulder.down",
    "key.grain",
    "key.grainFrom",
    "shadow.key.inside",
    "shadow.key.root",
    "shadow.key.rootRun",
    "shadow.key.ringPress",
    "tick.major",
    "tick.minor",
    "tick.wallWidth",
    "tick.depth",
    "tick.majorDepth",
    "tick.wall",
    "tick.fill",
    "tick.fillInset",
    "ring.plateShare",
    "ring.bow",
    "ring.capShadow",
    "ring.contact",
    "ring.contactRun",
    "ring.gap",
    "ring.gapTone",
    "ring.lip",
    "ring.bevel",
    "ring.up",
    "ring.down",
    "cap.shoulder",
    "cap.round",
    "cap.model",
    "cap.grain",
    "cap.crestAt",
    "cap.crestWidth",
    "cap.crest",
    "cap.up",
    "cap.down",
    "cap.pale",
    "pointer.depth",
    "pointer.shade",
    "pointer.r",
    "pointer.g",
    "pointer.b",
    // The lamp away from its rest place: the share of its way that the fall of light goes along, and the tone that keeps
    // the mean of the metal (per 100 units of the way: x, y, x squared, x times y, y squared).
    "lampMove.share",
    "lampMove.x",
    "lampMove.y",
    "lampMove.xx",
    "lampMove.xy",
    "lampMove.yy",
  ]

  /// Metal Shading Language source; compiled at run time with fast math off.
  public static let shaderSource = #"""
// SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0
// Copyright (c) 2026 ModelPlan. Portions derived from oyn remain MIT (desktop/native/ModelPlanTEShell/LICENSE-oyn.txt).
// TE shell material: Metal port of the frozen D26 v2 prototype shader (d26-final-v2.html, D845) with the approved metal,
// edge, keys and light. The Deck, Glance and the edge widget run this one path; a surface only changes values (the
// scene file's "surfaces"). Every light, shadow and material constant is a parameter (P[i], see TEShellParams.swift
// and the scene file's "params"), so tuning never edits this file (D833). Geometry constants (knob radii, tick
// layout, world scale) stay in the source.
// Lighting math originally ported from oyn (MIT, Copyright (c) 2026 govizlora, github.com/govizlora/oyn); see LICENSE-oyn.txt.
#pragma METAL fp math_mode(safe)
#pragma METAL fp contract(off)
#include <metal_stdlib>
using namespace metal;

// Uniform block. Every value the prototype sets with gl.uniform* has a slot here; TEShellUniforms.swift packs it.
struct TEUniforms {
  float4 canvas;   // xy uCanvas (CSS px), z uDpr, w uRecK
  float4 frame;    // xy uOrigin, zw uDevice
  float4 plate;    // x uPlateR, z uKPF (retired), w uNight
  float4 counts;   // x uNB, y uNW, z uFlat, w uMxFlush
  float4 modes;    // x uCalib, y uPlateOyn (retired), z uDebugGrain, w uGrain
  float4 finish;   // xyz uFinish820 (plate shadow, glazing, key seat), w uGrainAmt
  float4 recLamp;  // xyz uRecLamp
  float4 recPlate; // xyz uRecPlate
  float4 plateTop; // xyz uPlateTop
  float4 plateK;   // x uPlateGrain, y uPlateLift, z uRigK, w uPlateOff (retired)
  float4 dock;     // xy uDock (unit step to the screen edge a docked widget touches, else 0), z uChamfer (retired), w uDish
  float4 slot11;   // free: keeps the later slots in place
  float4 knob;     // uKnob: cx, cy, angle, press
  float4 thumb;    // uThumb
  float4 cap;      // x uCapCrown, y uCapGloss, z uCapRough (both retired), w uRecKeyShadow
  float4 win;      // uWin
  float4 misc;     // x uWinR, y uDishR
  float4 alu;      // xy uMetal: half-angle slope width of the hull and lamp lobe gain (8-bit levels)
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
#define uDock (C.u->dock.xy)
#define uDish (C.u->dock.w)
#define uKnob (C.u->knob)
#define uThumb (C.u->thumb)
#define uCapCrown (C.u->cap.x)
#define uRecKeyShadow (C.u->cap.w)
#define uWin (C.u->win)
#define uWinR (C.u->misc.x)
#define uDishR (C.u->misc.y)
#define uMetal (C.u->alu.xy)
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
  float gain = pr.z == 1. ? P[29] : pr.z == 2. ? P[30] : pr.z == 4. ? P[31] : P[32];
  return 16.45 * gain * max(pr.w, 0.);
}
// Shadows follow the height of the part over the plate (parallel projection at the Deck centre, all dimensions in panel points).
// xy = projected displacement, z = half penumbra including pixel coverage.
static float3 cast5(thread Ctx& C, float height) {
  return float3((RC - uRecLamp.xy) * height / uRecLamp.z,
                P[116] / uDpr + P[117] * RSOFT * height / uRecLamp.z);
}
static float shade5(float sd, float blur) { return 1. - smoothstep(-blur, blur, sd); }
static float keyZ5(thread Ctx& C, float4 pr) {
  if (pr.x < 0.) return P[118];
  if (pr.z < 0.) return P[119];
  if (pr.z == 5.) return P[120];
  return P[121] * (1. - recTravel(C, pr) / P[122]);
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
// ---- One metal, one light, one edge for the Deck, Glance and the edge widget, in silver and black.
// The lamp's light on the metal at p. x is an even slope across the surface; y falls away from the corner nearest the
// lamp, measured in Deck points, so a small surface shows only the start of the fall. A part takes the product.
constant float2 DECK = float2(580., 528.);
// Where the lamp rests (uRecLamp.xy of the scenes). Only the Deck moves it.
constant float2 LAMP_REST = float2(-167.8, -560.);
// How far the fall has gone along with the lamp, in shares of the body: exactly 0 at rest, so every term below that
// takes it leaves the value at rest as it is.
static float2 lampFoot(thread Ctx& C) { return P[248] * (uRecLamp.xy - LAMP_REST) / uRecK / uDevice; }
static float2 lampLight(thread Ctx& C, float2 p) {
  float2 axis = sun89(C), q = abs(max(p / DECK, 0.) - lampFoot(C)), go = (LAMP_REST - uRecLamp.xy) / 100.;
  float across = clamp(dot(p / uDevice - .5, axis) / (.5 * (abs(axis.x) + abs(axis.y))), -1., 1.);
  float away = length(q * float2(P[137] + (1. - P[137]) * q.x, P[138])) / P[136];
  float tone = 1. + go.x * (P[249] + P[251] * go.x + P[252] * go.y) + go.y * (P[250] + P[253] * go.y);
  return float2(1. + P[133] * across, P[134] * (1. - P[135] * (1. - exp(-pow(away, P[139])))) * tone);
}
// Integer hash: no direction and no pattern on any GPU, -.5 to .5.
static float white23(int2 c) {
  uint n = uint(c.x + 4096) * 1597334677u ^ uint(c.y + 4096) * 3812015801u;
  n = (n ^ (n >> 15u)) * 2246822519u; n = (n ^ (n >> 13u)) * 3266489917u; n = n ^ (n >> 16u);
  return float(n >> 8u) / 16777215. - .5;
}
// Fine grain of the pale keys and the cap: independent specks with a little of the four neighbours taken away.
static float keyGrain(thread Ctx& C, float2 p) {
  int2 c = int2(floor(p / P[148]));
  float around = white23(c + int2(1, 0)) + white23(c - int2(1, 0)) + white23(c + int2(0, 1)) + white23(c - int2(0, 1));
  return (white23(c) - P[149] * around) / P[150];
}
// Blasted grain of the metal, fixed to the panel: two layers of soft specks, turned against each other so no grid shows.
static float speck(float2 q) {
  float2 i = floor(q), f = q - i; f = f * f * (3. - 2. * f); int2 c = int2(i);
  return mix(mix(white23(c), white23(c + int2(1, 0)), f.x), mix(white23(c + int2(0, 1)), white23(c + int2(1, 1)), f.x), f.y);
}
// A layer costs one hash for each of the four cells that reach the pixel, and nothing is taken from cells further out.
static float blast(thread Ctx& C, float2 p) {
  return (speck(float2x2(float2(.896, .444), float2(-.444, .896)) * p / P[144])
        + speck(float2x2(float2(.53, .848), float2(-.848, .53)) * p / P[145] + float2(37.3, 11.7))) / P[146] / 1.4142;
}
static float toLamp(thread Ctx& C, float2 n) { return smoothstep(P[151], P[152], facing89(C, n)); }
static float offLamp(thread Ctx& C, float2 n) { return smoothstep(P[151], P[153], -facing89(C, n)); }
static float3 lampTone(thread Ctx& C, float3 face, float2 n, float k, float up, float down) {
  return face * (1. + k * (up * toLamp(C, n) - down * offLamp(C, n)));
}
// The anodised face under the even slope: one tone, the broad lamp lobe and the grain (also returned alone).
// Drawn once per pixel, for the plate and the knob ring.
static float3 anodised(thread Ctx& C, float2 p, float2 world, float even, thread float& specks) {
  float3 L = normalize(uRecLamp - float3(world, RMS * RDECK));
  float2 H = L.xy / (1. + L.z);
  float2 axis = sun89(C);
  float a = dot(axis, H), b = dot(float2(-axis.y, axis.x), H);
  float w = uMetal.x;
  float spec = exp(-(a * a + P[110] * b * b) / (w * w));
  float tilt = blast(C, p);
  float grain = P[111] * tilt * (P[112] + P[113] * sqrt(spec)) + P[114] * (tilt * tilt - P[115]);
  if (grain < 0.) grain *= P[147];
  specks = grain * uPlateGrain;
  float3 base = mix3(uPlateTop, uRecPlate, clamp(p.y / uDevice.y, 0., 1.));
  return (base + float3(spec * uMetal.y / 255. + specks)) * even;
}
// How much lamp light reaches the edge here: 1 at the corner nearest the lamp, less with the distance.
static float lampReach(thread Ctx& C, float2 world, float2 h) {
  float z = uRecLamp.z - RMS * RDECK;
  float2 corner = RC + sign(uRecLamp.xy - RC) * h;
  float2 a = uRecLamp.xy - corner, b = uRecLamp.xy - world;
  return min(1., (dot(a, a) + z * z) / (dot(b, b) + z * z));
}
// Outer edge: one rolled section of line, crest and fall. Every tone turns with the lamp through the corners, so nothing
// starts or stops along the edge. metal is the lit face, fall its share of the light and specks its grain.
static float3 outerEdge(thread Ctx& C, float3 metal, float specks, float fall, float2 n, float depth, float2 p, float2 world, float2 h) {
  float f = facing89(C, n);
  float on = smoothstep(P[154], P[155], f), off = smoothstep(P[154], P[155], -f);
  float in = max(depth - P[156], 0.);
  float near = P[161] + P[160] * pow(lampReach(C, world, h), P[159]);
  float crest = on * exp(-pow(in / P[163], P[164]));
  float up = on * near * (P[162] * crest + P[165] * exp(-in / P[166]));
  up *= P[167] + P[168] * exp(-pow(length(p - lampFoot(C) * uDevice) / P[169], P[164]));
  // The crest keeps the lamp's own strength where the face has fallen away from it.
  up = up / fall + (1. / fall - 1.) * on * crest;
  float down = off * (P[170] * exp(-in / P[171])
                      - P[172] * exp(-(in - P[173]) * (in - P[173]) / (P[174] * P[174])));
  float line = cover89(C, P[156] - depth) * mix(P[157], P[158], on);
  // The turned edge carries less grain than the face.
  float3 face = metal - float3(P[177] * specks * exp(-in / P[178]));
  return face * (1. + up - down) * (1. - line) + float3(P[175] * off * cover89(C, P[176] - depth));
}
// The larger of a share of the metal and a fixed tone, without a step where they meet.
static float3 atLeast(thread Ctx& C, float3 c, float tone) {
  float3 a = c * c, b = tone * tone * float3(P[189], P[190], P[191]);
  return sqrt(sqrt(a * a + b * b));
}
static float mouthTurn(thread Ctx& C, float2 n) { return smoothstep(P[179], P[180], facing89(C, n)); }
// Large screen, a recess: a thin lip, then a wall down to the glass. The wall under the lamp lies in shadow; the far
// wall and its lip look into the light.
static float3 screenFrame(thread Ctx& C, float3 plate, float2 outer, float t, float3 glass) {
  float on = mouthTurn(C, -outer);
  float3 seal = float3(P[25]) / 255.;
  float3 printC = mix(uCol[7].xyz, float3(P[26]), float3(P[27]));
  float3 lip = mix3(plate * P[182], atLeast(C, plate * P[183], P[184]), on);
  float3 wall = mix3(plate * P[185], atLeast(C, plate * P[186], P[187]), on)
    * mix(1., P[188], smoothstep(0., 1., clamp((t - P[181]) / (WALL89 - P[181]), 0., 1.)));
  float below = 1. - cover89(C, t - WALL89);
  float3 inner = mix3(mix3(lip, wall, cover89(C, t - P[181])), seal, 1. - below * below);
  inner = mix3(inner, printC, cover89(C, t - WALL89 - SEAL89));
  inner = mix3(inner, glass, cover89(C, t - WALL89 - SEAL89 - PRINT89));
  return mix3(plate, inner, cover89(C, t));
}
// Rounded shoulder of a key or the slider thumb, separate from the slot.
static float3 shoulder(thread Ctx& C, float3 face, float2 n, float d, float press, float s) {
  float k = s * (1. - smoothstep(P[203], P[204] + .5 / uDpr, d));
  return face * (1. - k * P[207] * offLamp(C, n))
    + k * (1. - P[28] * press) * toLamp(C, n) * (face * P[205] + P[206] * (1. - face));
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
static float partShade(thread Ctx& C, float2 world) {
  float s = 0.;
  for (int j = 0; j < MAXB; j++) {
    if (j >= uNB) break;
    float4 b = uB[j], v = uBP[j]; if (v.x < 0.) continue;
    float2 q = (world - rW(C, b.xy + b.zw * .5)) / uRecK, h = b.zw * .5;
    float r = min(v.x, min(h.x, h.y));
    float sd = rbox(q, h, r), d = sd - P[198];
    if (d < P[210]) continue;
    float height = keyZ5(C, v) * (v.z < 0. ? 1. - P[213] * uKnob.w : 1.);
    // Away from its contact shade a part reaches only as far as its longest cast, away from the lamp.
    float3 longest = cast5(C, height);
    float2 far = h + max(longest.xy, float2(0)) + longest.z, near = min(longest.xy, float2(0)) - h - longest.z;
    if (d > P[212] && (q.x > far.x || q.y > far.y || q.x < near.x || q.y < near.y)) continue;
    float root = P[211] * (1. - smoothstep(0., P[212], d));
    s = max(s, max(root, solidShade(C, q, h, r, height)));
  }
  return s;
}
// The knob: a flat ring with cut marks, a dark gap and the red cap with a rounded shoulder. relief is the plate minus its
// even tone, light the lamp at this point.
static float3 knobRing(thread Ctx& C, float2 p, float2 kq, float rho, float2 rad, float3 relief, float light) {
  float aa = 1. / uDpr;
  float3 pig = uCol[12].xyz;
  if (rho > 29.) {
    // A mark every 12 degrees, five of them major: a dark groove and one thin wall that faces the lamp.
    float pitch = 12. * 0.017453292519943295;
    float a = atan2(kq.x, -kq.y), n = floor(a / pitch + .5);
    bool major = abs(n) <= 10. && gmod(abs(n), 5.) < .5;
    float halfW = major ? P[214] : P[215], inner = major ? 28.85 : 30.6;
    float across = (a - n * pitch) * rho;
    float span = clamp((rho - inner) / aa + .5, 0., 1.) * clamp((32.6 - rho) / aa + .5, 0., 1.);
    float groove = clamp((halfW - across) / aa + .5, 0., 1.) - clamp((-halfW - across) / aa + .5, 0., 1.);
    float facing = facing89(C, float2(-rad.y, rad.x)), e = (facing > 0. ? -across : across) - halfW;
    float wall = clamp((P[216] - e) / aa + .5, 0., 1.) - clamp(-e / aa + .5, 0., 1.);
    pig *= 1. - P[217] * (major ? P[218] : 1.) * groove * span;
    pig *= 1. + P[219] * abs(facing) * wall * span;
    if (major) {
      float fill = clamp((halfW - P[221] - abs(across)) / aa + .5, 0., 1.) * span;
      // The filling is paint, so it takes the light as a key does.
      pig = mix3(pig, float3(P[99], P[100], P[101]) * mix(1., light, P[140]) / light, P[220] * fill);
    }
  }
  float press = uKnob.w, facing = facing89(C, rad), gap = rho - 23.;
  // The same anodised metal and lamp as the plate; turning leaves only a faint bow along the lamp axis.
  float3 c = pig + P[222] * relief + float3(P[223] * (facing * facing - .5));
  float under = solidShade(C, kq / uRecK, float2(23.), 23., P[131] - P[132] * press);
  c *= 1. - P[224] * under - P[225] * (1. - smoothstep(P[227], P[227] + P[226], gap));
  c = lampTone(C, c, rad, cover89(C, P[229] - (34. - rho)), P[231], P[232]);
  c = lampTone(C, c, -rad, cover89(C, P[230] - (gap - P[227])), P[231], P[232]);
  return mix3(c, uCol[12].xyz * P[228], cover89(C, P[227] - gap)) * light;
}
static float3 knobCap(thread Ctx& C, float2 p, float2 kq, float rho, float2 rad) {
  // Even face, rounded shoulder, one narrow crest where the shoulder looks into the lamp.
  float d = 23. - rho, turn = pow(clamp(1. - d / P[233], 0., 1.), P[234]);
  float3 c = uCol[6].xyz * (1. + P[235] * dot(kq / uRecK, sun89(C)) / 23. + P[236] * keyGrain(C, p));
  float x = (d - P[237]) / P[238];
  float up = toLamp(C, rad) * max(P[240] * turn, P[239] * exp(-x * x));
  c = c * (1. + up - P[241] * turn * offLamp(C, rad)) + float3(0., P[242], P[242]) * up;
  return c * (1. - P[109] * uKnob.w);
}

static float4 recorderScene(thread Ctx& C, float2 p) {
  C.gCal = uCalib;
  float aa = 1. / uDpr; float aaW = aa * uRecK;
  float2 world = rW(C, p); float2 hpx = uDevice * .5;
  float2 hW = hpx * uRecK; float cornerW = uPlateR * uRecK;
  float2 lp = world - RC;
  // A docked widget goes on behind the screen edge: no cut edge and no corners there.
  lp -= uDock * hW; hW *= 1. + abs(uDock);
  float dW = rbox(lp, hW, cornerW);
  float cover = clamp(.5 - dW / aaW, 0., 1.);
  float2 ray = (uRecLamp.xy - world) / uRecLamp.z;
  // (The prototype also computes a ground shadow here that it never uses; omitted.)
  if (cover <= 0.) return float4(0.);
  if (uDebugGrain == 1) return float4(float3(pixelGrain(C) + .5) * cover, cover);

  float grainP = pixelGrain(C);
  float3 tint = uRecPlate + grainP * P[43]; float gloss = P[40], rough = P[41];
  float skyP = 1.;
  if (uFlat == 1) {
    float3 L0 = normalize(float3(uRecLamp.xy - RC, uRecLamp.z - RMS * RDECK)); float3 H0 = normalize(L0 + float3(0, 0, 1));
    float2 e0 = H0.xy / max(P[0], H0.z) / float2(P[44], P[45]); float s0 = exp(-P[2] * dot(e0, e0));
    tint = (uRecPlate - P[40] * s0) / (P[16] + P[5] * L0.z) + grainP * uPlateGrain; skyP = 0.;
    if (uCalib >= 1) {
      float3 lin = mix3(uPlateTop, uRecPlate, clamp(p.y / uDevice.y, 0., 1.));
      float2 gc = float2(P[46] * uDevice.x, P[47] * uDevice.y); float2 gr = float2(P[48] * uDevice.x, P[49] * uDevice.y);
      float tt = length((p - gc) / gr); float ga = P[50] * max(0., 1. - tt / P[51]);
      tint = lin * (1. - ga) + ga + uPlateLift + grainP * uPlateGrain;
      if (uCalib == 2) skyP = 1.;
    }
  } else tint += P[42] * 1. * clamp((P[9] - world.y) / P[10], 0., 1.);
  float z = RMS * RDECK;
  float3 col = float3(0.);
  // The mouth this pixel is in and the raised part that lies over it, each found once. Mouths do not overlap one
  // another, nor do parts, and no part lies on a screen.
  int well = -1, part = -1; float wellSd = 0., partSd = 0.;
  for (int i = 0; i < MAXW; i++) { if (i >= uNW) break;
    float4 w = uW[i]; float4 wp = uWP[i]; float2 h = w.zw * .5 * uRecK;
    float sd = rbox(world - rW(C, w.xy + w.zw * .5), h, min(wp.x * uRecK, min(h.x, h.y)));
    // Outside the AA footprint of a key slot keep the receiver shadow right up to the mouth.
    if (sd > aaW || (int(wp.z) == 12 && sd >= .499 * aaW)) continue;
    well = i; wellSd = sd; break;
  }
  // What covers this pixel completely (the glass of a screen, a key, the knob's cap) hides the metal: no plate, grain or
  // shade is computed for it.
  bool glass = false;
  if (well >= 0) {
    float gi = uWP[well].w; bool flush = gi > 1.5 && gi < 3.5 && uMxFlush > 0;
    if (flush || (gi >= 3.5 && uCalib >= 1)) glass = -wellSd / uRecK > (flush ? P[192] : WALL89 + SEAL89 + PRINT89) + aa;
  }
  for (int i = 0; i < MAXB && !glass; i++) { if (i >= uNB) break;
    float4 pr = uBP[i]; if (pr.z < 0.) continue;
    float4 b = uB[i]; float2 h = b.zw * .5 * uRecK;
    float sd = rbox(world - rW(C, b.xy + b.zw * .5), h, min(abs(pr.x) * uRecK, min(h.x, h.y)));
    if (sd > aaW) continue;
    part = i; partSd = sd; break;
  }
  float2 kq = world - rW(C, uKnob.xy); float rho = length(kq) / uRecK;
  // The knob's ring reads the plate, so it wins over a key under it.
  bool hidden = glass || rho <= 23. - aa || (part >= 0 && partSd <= -aaW && (rho - 34.) * uRecK >= aaW);
  // The hull face, computed once for the plate and for every mouth cut into it.
  float2 lamp = lampLight(C, p); float light = lamp.x * lamp.y;
  float3 plate = float3(0.), hull = float3(0.);
  if (!hidden) {
    float specks; plate = anodised(C, p, world, lamp.x, specks);
    hull = plate * lamp.y;
    // Past the longest run of its tones the outer edge adds nothing.
    float depth = -dW / uRecK;
    if (depth - P[156] < P[173] + 9. * max(max(P[163], P[166]), max(P[171], P[178])))
      hull = outerEdge(C, hull, specks * lamp.y, lamp.y, edgeDir(lp, hW, cornerW), depth, p, world, hW);
  }
  // A pixel under a key or the cap skips the mouth too: the part replaces whatever lies below it.
  if (well >= 0 && (glass || !hidden)) {
    float4 w = uW[well]; float4 wp = uWP[well];
    float2 cW = rW(C, w.xy + w.zw * .5); float2 h = w.zw * .5 * uRecK; float corner = min(wp.x * uRecK, min(h.x, h.y));
    float2 q = world - cW; float sd = wellSd;
    int fm = int(wp.z); float gi = wp.w;
    if (gi > 0. && gi < 1.5) {
      // Read-out cell: the glass runs from side to side; a short lip steps down from the rib at each end.
      // The ribs span the short edge of the widget in either orientation.
      bool horizontal = uDevice.x > uDevice.y;
      float across = horizontal ? q.x : q.y;
      float ty = ((horizontal ? h.x : h.y) - abs(across)) / uRecK;
      float lit = shade89(C, horizontal ? float2(sign(across), 0.) : float2(0., sign(across))), f = smoothstep(P[52], P[53], ty);
      float3 lip = hull * (P[54] + P[55] * lit - P[56] * f) + float3(lit * P[57] * (1. - f));
      float3 gasket = mix3(lip, float3(P[58]), cover89(C, ty - P[59]));
      col = mix3(hull, mix3(gasket, uCol[8].xyz, cover89(C, ty - P[60])), cover89(C, -sd / uRecK));
    } else if (gi > 0. && gi < 3.5 && uMxFlush > 0) {
      // Small screen: printed black surround on the glass plane, flush with the plate. Only the joint is drawn: the plate
      // edge that looks into the lamp is lit, the other lies in shadow and the edge of the glass takes the light instead.
      float gdF = rbox(q, h - 6. * uRecK, 3. * uRecK), t = -sd / uRecK, on = mouthTurn(C, -edgeDir(q, h, corner));
      float3 glass = mix3(uCol[7].xyz, uCol[8].xyz, clamp(.5 - gdF / aaW, 0., 1.))
        + float3(P[196] * (1. - on) * cover89(C, t - P[192]) * cover89(C, P[197] - t));
      float3 line = mix3(hull * P[193], atLeast(C, hull * P[194], P[195]), on);
      col = mix3(hull, mix3(glass, line, cover89(C, P[192] - t)), clamp(.5 - sd / aaW, 0., 1.));
    } else if (gi > 0. && uCalib >= 1) {
      float3 plateC = hull;
      float2 outward = edgeDir(q, h, corner);
      float3 glass = uCol[8].xyz + float3(P[61] * smoothstep(-.9, .9, dot(q / h, sun89(C))));
      col = screenFrame(C, plateC, outward, -sd / uRecK, glass);
      {
        float3 proj = cast5(C, P[123]);
        float rim = rbox(q / uRecK - proj.xy, h / uRecK, corner / uRecK);
        col *= 1. - P[124] * shade5(-rim, proj.z) * cover89(C, -sd / uRecK);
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
      if (t >= SLOT89 + aa) col = metal;   // under the opaque part
      else {
        // One slot of the same width and tone on every side of the part.
        float in = t - SLOT89 + P[198];
        float3 mouth = metal * (1. - uFinish820.x * partShade(C, world));
        float3 bed = metal * mix(P[199], P[200], clamp(in / P[198], 0., 1.));
        if (knob) bed = mix3(mouth, bed, P[202]);
        else if (int(uBP[well].z) == 5) bed = mix3(mouth, bed, P[201]);
        col = mix3(mouth, bed, cover89(C, in));
      }
    } else if (fm == 9) {
      // Range track, shaped on the unlit metal and then put under the same light.
      float3 metal = hull / light;
      float depth = max(0., -sd / uRecK);
      float wall = 1. - smoothstep(P[64], P[65], depth);
      float2 wn = edgeDir(q, h, corner);
      float facing = light89(C, wn);
      float base = 0., contact = 0.;
      {
        float2 tq = world - rW(C, uThumb.xy + uThumb.zw * .5);
        float2 th = uThumb.zw * .5 * uRecK;
        float dist = max(0., rbox(tq, th, 3. * uRecK) / uRecK);
        // No secondary shadow under the opposite wall.
        base = P[66] + wall * (P[67] + P[68] * facing);
        float3 slide = cast5(C, P[125]), lip = cast5(C, P[126]);
        float under = shade5(rbox(tq / uRecK - slide.xy, th / uRecK, 3.), slide.z);
        float inside = shade5(-rbox(q / uRecK - lip.xy, h / uRecK, corner / uRecK), lip.z);
        contact = P[127] * (1. - smoothstep(P[128], P[129], dist)) + P[130] * max(under, inside);
      }
      float3 res = metal - float3((base + contact * (1. - P[77] * wall)) / 255.);
      if (uNight) res = uCol[9].xyz + (metal - uRecPlate) * P[78] + float3((wall * (P[79] - P[80] * facing) - P[81] * contact * (1. - P[77] * wall)) / 255.);
      col = mix3(metal, res, clamp(.5 - sd / aaW, 0., 1.)) * light;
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
  } else if (!hidden) {
    col = hull * (1. - uFinish820.x * partShade(C, world));
  }
  // raised parts
  if (part >= 0) {
    float4 pr = uBP[part]; float4 b = uB[part]; float2 c = rW(C, b.xy + b.zw * .5); float2 h = b.zw * .5 * uRecK; float corner = min(abs(pr.x) * uRecK, min(h.x, h.y));
    float2 q = world - c; float sd = partSd;
    bool thumb = pr.x < 0.;
    float press = max(pr.w, 0.), hov = max(-pr.w, 0.);
    int mraw = int(pr.z); bool dsh = mraw >= 20; int m = dsh ? mraw - 20 : mraw;
    float3 kt; float kg, kr, gr, rv;
    if (thumb) { kt = uCalib >= 1 ? uCol[14].xyz : uCol[2].xyz; kg = P[82]; kr = P[83]; gr = 0.; rv = 0.; }
    else { kt = uCol[m].xyz; kg = P[62]; kr = P[63]; gr = P[84]; rv = P[85]; }
    bool dis = m == 5;
    if (dis) kt = uNight ? uCol[5].xyz : mix3(tint, uCol[2].xyz, P[86]);
    float g = hashGrain(q);
    float3 tt = kt + g * gr; float rr2 = kr + g * rv;
    float travel = thumb ? 0. : (dis ? 4. : recTravel(C, pr));
    float kz = RMS * (thumb ? RDECK : (RDECK + 16.45 - travel));
    float2 en = edgeDir(q, h, corner);
    float3 kc = studio(C, tt, kg, rr2, float2(0.), world, kz, true, 0., hov);
    kc = shoulder(C, kc, en, -sd / uRecK, press, dis ? P[87] : thumb ? P[88] : 1.);
    if (!thumb && kt.g > P[209]) kc *= 1. + P[208] * keyGrain(C, p);
    kc *= mix(1., light, dis ? P[142] : m == 3 ? P[141] : P[140]);
    if (m == 4) { // model key window (D24 content), a shallow pocket in the porcelain
      float2 wq = q - uWin.xy * uRecK; float2 wh = uWin.zw * uRecK; float wr = uWinR * uRecK; float wd = rbox(wq, wh, wr);
      if (wd < aaW) {
        float lit = shade89(C, edgeDir(wq, wh, wr));
        float3 wc = studio(C, uCol[10].xyz, P[62], P[63], float2(0.), world, kz - 1., true, 0., 0.);
        wc += float3((lit * P[89] - P[90]) / 255.) * (1. - smoothstep(P[91], P[92], -wd / uRecK));
        kc = mix3(kc, wc, cover89(C, -wd / uRecK));
      }
    }
    if (!thumb && !dis) {
      float seat = 1. - smoothstep(P[93], P[94], -sd / uRecK);
      kc *= 1. - press * ((m == 1 ? P[95] : m == 2 ? P[96] : m == 4 ? P[97] : P[98]) + uFinish820.z * seat);
    }
    col = mix3(col, kc, clamp(.5 - sd / aaW, 0., 1.));
  }
  // knob (D24 geometry)
  float2 rad = runit(kq);
  float dB = (rho - 34.) * uRecK;
  if (dB < aaW) {
    float3 base = mix3(uPlateTop, uRecPlate, clamp(p.y / uDevice.y, 0., 1.));
    float capCover = clamp(.5 - (rho - 23.) / aa, 0., 1.);
    float3 cc = capCover < 1. ? knobRing(C, p, kq, rho, rad, plate - base, light) : float3(0.);
    if (capCover > 0.) cc = mix3(cc, knobCap(C, p, kq, rho, rad) * mix(1., light, P[143]), capCover);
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
    float2 u = q + P[243] * sun89(C);
    float2 shifted = float2(cos(angle) * u.x + sin(angle) * u.y, -sin(angle) * u.x + cos(angle) * u.y);
    float lit = cover89(C, -rbox(shifted - float2(0., -14.), float2(1.2, 6.), 1.2));
    float3 shade = float3(P[245], P[246], P[247]);
    float3 ink = mix3(I.pointerInk.rgb, shade, P[244] * (1. - lit));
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

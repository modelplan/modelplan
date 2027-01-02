// SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0
// Copyright (c) 2026 ModelPlan. All rights reserved.
// The official TE shell material (D822): the Metal port of the frozen D26 v2 prototype shader (D845) with the approved
// metal, edge, keys and light of the Deck, Glance, widget and cards, and its scene files (geometry uniforms and the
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
    "light.edge0",
    "light.edge1",
    "lcd.wall",
    "lcd.seal",
    "lcd.print",
    "pocket.slot",
    "lcd.sealLevel",
    "lcd.printLevel",
    "lcd.printMix",
    "travel.dark",
    "travel.grey",
    "travel.model",
    "travel.other",
    "shadow.ring.alpha",
    "shadow.cap.alpha",
    "shadow.contact.alpha",
    "tick.majorStart",
    "tick.majorEnd",
    "tick.minorStart",
    "tick.minorEnd",
    "screen.outerShade",
    "grain.scale1x",
    "lcd.glassSheen",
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
    "shadow.projection.pixelCoverage",
    "shadow.projection.penumbra",
    "shadow.glass.height",
    "shadow.glass.gain",
    "cap.press",
    "lcd.lip",
    "lcd.turnFrom",
    "lcd.turnTo",
    "lcd.wallOff",
    "lcd.floor.r",
    "lcd.floor.g",
    "lcd.floor.b",
    "smallLcd.line",
    "smallLcd.glintTo",
    "pointer.depth",
    "pointer.shade",
    "pointer.r",
    "pointer.g",
    "pointer.b",
    "grain.horizontal",
    "grain.vertical",
    "edge.width",
    "edge.power",
    "edge.shadeWidth",
    "edge.shadePower",
    "edge.reflectPower",
    "edge.rollWidth",
    "edge.rimMin",
    "edge.rimTransition",
    "keySlot.width",
    "key.lip",
    "blank.lip",
    "key.grain",
    "blank.grain",
    "track.grain",
    "key.bevel",
    "key.bevelAlpha",
    "key.bevelPower",
    "well.depth",
    "key.pressSeat",
    "track.edgeWidth",
    "track.depth",
    "track.shade",
    "track.lit",
    "track.bounce",
    "shadow.key.x",
    "shadow.key.y",
    "shadow.key.sigma",
    "shadow.ring.x",
    "shadow.ring.y",
    "shadow.ring.sigma",
    "shadow.ring.travel",
    "shadow.cap.x",
    "shadow.cap.y",
    "shadow.cap.sigma",
    "shadow.contact.x",
    "shadow.contact.y",
    "shadow.contact.sigma",
    "shadow.cap.travel",
    "tick.major",
    "tick.minor",
    "tick.minorOpacity",
    "tick.wallWidth",
    "tick.wall",
    "ring.bevel",
    "ring.up",
    "ring.down",
    "ring.lip",
    "cap.grain",
    "cap.shoulder",
    "cap.up",
    "cap.down",
    "lcd.lipOff",
    "lcd.lipLit",
    "lcd.lipFloor",
    "lcd.wallLit",
    "lcd.wallFloor",
    "lcd.wallFoot",
    "smallLcd.lineOff",
    "smallLcd.lineLit",
    "smallLcd.lineFloor",
    "smallLcd.glint",
    "fall.across",
    "fall.depth",
    "grain.sigma",
    "edge.feather",
    "edge.lit",
    "edge.shade",
    "edge.rollLit",
    "edge.rollShade",
    "edge.reflect",
    "edge.rimAlpha",
    "lip.alpha",
    "screen.lip",
    "seam.bounce",
    "seam.darkBounce",
    "blank.opacity",
    "well.shade",
    "shadow.key.alpha",
    "widget.glassTop",
    "widget.glassBottom",
    "widget.outerShade",
    "widget.lipNear",
    "widget.lipFar",
    "morph.ringTop",
    "morph.low",
    "morph.capRise",
    "morph.capButton",
    "morph.opacity",
    "morph.blur",
    "morph.shade",
    "morph.shadeLow",
    "morph.floorDim",
    "morph.capDim",
    "morph.wallDim",
  ]

  /// Metal Shading Language source; compiled at run time with fast math off.
  public static let shaderSource = #"""
// SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0
// Copyright (c) 2026 ModelPlan. Portions derived from oyn remain MIT (desktop/native/ModelPlanTEShell/LICENSE-oyn.txt).
// TE shell material: Metal port of the frozen D26 v2 prototype shader (d26-final-v2.html, D845) with the approved metal,
// edge, keys and light. Each surface supplies only its geometry. Colours are encoded sRGB.
// The scalar parameters use P[i] in the order above. Geometry is in panel points.
// Lighting math originally ported from oyn (MIT, Copyright (c) 2026 govizlora, github.com/govizlora/oyn); see LICENSE-oyn.txt.
#pragma METAL fp math_mode(safe)
#pragma METAL fp contract(off)
#include <metal_stdlib>
using namespace metal;

// Uniform block. TEShellUniforms.swift packs the geometry and material colours in this order.
struct TEUniforms {
  float4 canvas;   // xy uCanvas (CSS px), z uDpr, w uRecK
  float4 frame;    // xy uOrigin, zw uDevice
  float4 plate;    // radius, night, part count, well count
  float4 dock;     // xy step to the screen edge, flush display, model window radius
  float4 recLamp;
  float4 light;
  float4 knob;
  float4 thumb;
  float4 win;
  float4 uCapTop;
  float4 uCapBottom;
  float4 uCapLit;
  float4 uCapShade;
  float4 uTop;
  float4 uMiddle;
  float4 uBottom;
  float4 uCutLit;
  float4 uCutShade;
  float4 uRim;
  float4 uLip;
  float4 uSeamLight;
  float4 uSeamDark;
  float4 uBlankSeam;
  float4 uLightTop;
  float4 uLightBottom;
  float4 uLightLit;
  float4 uLightShade;
  float4 uGreyTop;
  float4 uGreyBottom;
  float4 uGreyLit;
  float4 uGreyShade;
  float4 uBlackTop;
  float4 uBlackBottom;
  float4 uBlackLit;
  float4 uBlackShade;
  float4 uBlankTop;
  float4 uBlankBottom;
  float4 uTrackTop;
  float4 uTrackBottom;
  float4 uTrackEdge;
  float4 uRingTop;
  float4 uRingBottom;
  float4 uRingSeam;
  float4 uTick;
  float4 uCapSeam;
  float4 uGlass;
  float4 uSeal;
  float4 uModelGlass;
  float4 uTrackLine;
  float4 B[24];    // uB: raised parts x, y, w, h (CSS px)
  float4 BP[24];   // uBP: corner, height, material, stroke
  float4 W[24];    // uW: openings
  float4 WP[24];   // uWP: corner, depth, material, glass inset
  float4 turn;     // x: 0 knob, .5 lowest, 1 launch button. y: print, z: button face, w: Reduce Motion veil of bare plate
  float4 arcs;     // lamp levels: top, right, left
};

struct Ctx { constant TEUniforms* u; constant float* k; float2 glFrag; int omitted; bool restCast; };
#define P (C.k)

#define MAXB 24
#define MAXW 24
#define uDpr (C.u->canvas.z)
#define uRecK (C.u->canvas.w)
#define uOrigin (C.u->frame.xy)
#define uDevice (C.u->frame.zw)
#define uPlateR (C.u->plate.x)
#define uNight (C.u->plate.y>.5)
#define uNB (int(C.u->plate.z))
#define uNW (int(C.u->plate.w))
#define uMxFlush (int(C.u->dock.z))
#define uRecLamp (C.u->recLamp.xyz)
#define uDock (C.u->dock.xy)
#define uKnob (C.u->knob)
#define uThumb (C.u->thumb)
#define uTrackLineOn (C.u->light.z)
#define uWin (C.u->win)
#define uWinR (C.u->dock.w)
#define RGB(name) (C.u->name.rgb / 255.)
#define uB (C.u->B)
#define uBP (C.u->BP)
#define uW (C.u->W)
#define uWP (C.u->WP)
#define uMorph (C.u->turn.x)
#define uPrint (C.u->turn.y)
#define uButton (C.u->turn.z)
#define uVeil (C.u->turn.w)
#define uArcs (C.u->arcs.xyz)

// GLSL semantics that MSL spells differently.
static inline float gmod(float x, float y) { return x - y * floor(x / y); }
static inline float3 mix3(float3 a, float3 b, float t) { return mix(a, b, float3(t)); }
static inline float3 clamp3(float3 x, float lo, float hi) { return clamp(x, float3(lo), float3(hi)); }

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
constant float2 RC = float2(252.2, 0.);
constant float2 LAMP_REST = float2(-167.8, -560.);
static float2 rW(thread Ctx& C, float2 p) { return (p - uDevice * .5) * uRecK + RC; }
static float rbox(float2 p, float2 h, float rad) { float2 q = abs(p) - h + rad; return length(max(q, float2(0))) + min(max(q.x, q.y), 0.) - rad; }
static float2 runit(float2 v) { return v / max(length(v), .0001); }
static float2 edgeDir(float2 p, float2 h, float rad) { float2 q = abs(p) - h + rad;
  return sign(p) * (max(q.x, q.y) > 0. ? runit(max(q, float2(0))) : (q.x > q.y ? float2(1, 0) : float2(0, 1))); }

// The optional moving lamp changes the angle relative to rest. At rest use the drawing's direction exactly.
static float2 lampTurn(thread Ctx& C, float2 v) {
  float2 a = runit(LAMP_REST - RC), b = runit(uRecLamp.xy - RC);
  return v + v * dot(a, b - a) + float2(-v.y, v.x) * dot(float2(-a.y, a.x), b - a);
}
static float2 sun89(thread Ctx& C) { return lampTurn(C, C.u->light.xy); }
static float facing89(thread Ctx& C, float2 n) { return dot(n, sun89(C)); }
static float light89(thread Ctx& C, float2 n) { return smoothstep(P[0], P[1], facing89(C, n)); }
static float shade89(thread Ctx& C, float2 n) { return light89(C, -n); }
static float cover89(thread Ctx& C, float d) { return clamp(.5 + d * uDpr, 0., 1.); }
#define WALL89 P[2]
#define SEAL89 P[3]
#define PRINT89 P[4]
#define SLOT89 P[5]
static float recTravel(thread Ctx& C, float4 pr) {
  float gain = pr.z == 1. ? P[9] : pr.z == 2. ? P[10] : pr.z == 4. ? P[11] : P[12];
  return gain * max(pr.w, 0.);
}
// Projection of the inset screen wall.
static float3 cast5(thread Ctx& C, float height) {
  return float3(-sun89(C) * length(RC - uRecLamp.xy) * height / uRecLamp.z,
                P[33] / uDpr + P[34] * 100. * height / 455.);
}
static float shade5(float sd, float blur) { return 1. - smoothstep(-blur, blur, sd); }

// The black corner lift has zero mean: the integral of (1-x)^2 (1-y)^2 over the unit square is 1/9.
// Rotate the broad slope about the centre when the experimental Deck lamp moves.
static float lampLight(thread Ctx& C, float2 uv) {
  float2 reach = 1. - uv;
  float corner = reach.x * reach.y;
  float2 tilt = lampTurn(C, float2(-1., -1.)) + 1.;
  return P[115] * (1. - 2. * uv.x) + P[116] * (9. * corner * corner - 1.) / 8.
       + dot(tilt, uv - .5) * length(C.u->uTop.rgb - C.u->uBottom.rgb);
}
// Integer hash: no direction and no pattern on any GPU, -.5 to .5.
static float white23(int2 c) {
  uint n = uint(c.x + 4096) * 1597334677u ^ uint(c.y + 4096) * 3812015801u;
  n = (n ^ (n >> 15u)) * 2246822519u; n = (n ^ (n >> 13u)) * 3266489917u; n = n ^ (n >> 16u);
  return float(n >> 8u) / 16777215. - .5;
}
// Unit deviation, including the variance of the four neighbours. Always one sample per device pixel.
static float blast(thread Ctx& C, float2 p) {
  int2 c = int2(floor(p * uDpr));
  float x = P[52], y = P[53];
  float g = white23(c) + x * (white23(c + int2(1, 0)) + white23(c - int2(1, 0)))
                       + y * (white23(c + int2(0, 1)) + white23(c - int2(0, 1)));
  return g * sqrt(12. / (1. + 2. * (x*x + y*y)));
}
static float3 anodised(thread Ctx& C, float2 uv, float grain) {
  float t = 2. * uv.y;
  float3 base = t < 1. ? mix3(RGB(uTop), RGB(uMiddle), t) : mix3(RGB(uMiddle), RGB(uBottom), t - 1.);
  return base + (lampLight(C, uv) + grain) / 255.;
}
static float3 outerEdge(thread Ctx& C, float3 metal, float2 n, float depth) {
  float f = facing89(C, n);
  float roll = max(f, 0.) * P[121] + max(-f, 0.) * P[122];
  metal += exp(-depth / P[59]) * roll / 255.;
  if (f > 0.) {
    float cut = saturate((P[54] - depth) / P[118] + .5);
    return mix3(metal, RGB(uCutLit), cut * P[119] * pow(f, P[55]));
  }
  float shade = cover89(C, P[56] - depth);
  metal = mix3(metal, RGB(uCutShade), shade * P[120] * pow(-f, P[57]));
  return mix3(metal, RGB(uCutLit), saturate(1. - depth * 2.) * pow(-f, P[58]) * P[123]);
}
// The larger of a share of the metal and a fixed tone, without a step where they meet.
static float3 atLeast(thread Ctx& C, float3 c, float tone) {
  float3 a = c * c, b = tone * tone * float3(P[42], P[43], P[44]);
  return sqrt(sqrt(a * a + b * b));
}
static float mouthTurn(thread Ctx& C, float2 n) { return smoothstep(P[39], P[40], facing89(C, n)); }
// Large screen, a recess: a thin lip, then a wall down to the glass. The wall under the lamp lies in shadow; the far
// wall and its lip look into the light.
static float3 screenFrame(thread Ctx& C, float3 plate, float2 outer, float t, float3 glass) {
  float on = mouthTurn(C, -outer);
  float3 seal = float3(P[6]) / 255.;
  float3 printC = mix(RGB(uSeal), float3(P[7]), float3(P[8]));
  float3 lip = mix3(plate * P[105], atLeast(C, plate * P[106], P[107]), on);
  float3 wall = mix3(plate * P[41], atLeast(C, plate * P[108], P[109]), on)
    * mix(1., P[110], smoothstep(0., 1., clamp((t - P[38]) / (WALL89 - P[38]), 0., 1.)));
  float below = 1. - cover89(C, t - WALL89);
  float3 inner = mix3(mix3(lip, wall, cover89(C, t - P[38])), seal, 1. - below * below);
  inner = mix3(inner, printC, cover89(C, t - WALL89 - SEAL89));
  inner = mix3(inner, glass, cover89(C, t - WALL89 - SEAL89 - PRINT89));
  return mix3(plate, inner, cover89(C, t));
}
// Project the approved offsets and penumbras at the current height. The contact shadow stays under the part.
static float castShade(thread Ctx& C, float2 q, float2 h, float r, float2 offset, float sigma, float height) {
  float2 projected = q - lampTurn(C, offset) * height;
  return roundedCoverage(projected, h, r, sigma * height);
}
static float keyShade(thread Ctx& C, float2 q, float2 h, float r, float stroke) {
  float2 offset = float2(P[78], P[79]);
  return P[131] * castShade(C, q, h, r, offset, P[80], 1. - stroke);
}
// At uMorph 0 every factor is 1: the present knob.
static float ringUp(thread Ctx& C) {
  return saturate(1. - uMorph * 2.);
}
static float capUp(thread Ctx& C) {
  return uButton > 0. ? P[140] * saturate(uMorph * 2. - 1.) : ringUp(C);
}
static float partShade(thread Ctx& C, float2 p) {
  float transmission = 1.;
  for (int j = 0; j < uNB; j++) {
    if (j == C.omitted && !C.restCast) continue;
    float4 b = uB[j], v = uBP[j];
    if (v.x < 0. || v.z == 5.) continue;
    float2 h = b.zw * .5, q = p - b.xy - h;
    bool ring = v.z < 0.;
    float lip = ring ? .5 : P[62];
    if (any(abs(q) > h + lip + 4. * (ring ? P[83] : P[80]))) continue;
    float r = min(v.x, min(h.x, h.y)) + lip;
    if (ring) {
      float2 offset = float2(P[81], P[82]);
      transmission *= 1. - ringUp(C) * (1. - uVeil) * P[13] * castShade(C, q, h + lip, r, offset, P[83], ringUp(C) * (1. - P[84] * uKnob.w));
    } else transmission *= 1. - keyShade(C, q, h + lip, r, j == C.omitted ? 0. : recTravel(C, v));
  }
  return transmission;
}

static float3 shoulder(thread Ctx& C, int m, float2 n, float depth, float y, float grain, float press) {
  float f = facing89(C, n);
  if (m == 5) {
    float3 blank = mix3(RGB(uBlankTop), RGB(uBlankBottom), y) + grain * P[66] / 255.;
    return blank * (1. - P[130] * exp(-depth / P[71]) * max(f, 0.));
  }
  float3 top = m == 1 ? RGB(uBlackTop) : m == 2 ? RGB(uGreyTop) : RGB(uLightTop);
  float3 bottom = m == 1 ? RGB(uBlackBottom) : m == 2 ? RGB(uGreyBottom) : RGB(uLightBottom);
  float3 lit = m == 1 ? RGB(uBlackLit) : m == 2 ? RGB(uGreyLit) : RGB(uLightLit);
  float3 shade = m == 1 ? RGB(uBlackShade) : m == 2 ? RGB(uGreyShade) : RGB(uLightShade);
  float3 face = mix3(top, bottom, y) + grain * P[65] / 255.;
  float k = cover89(C, P[68] - depth) * pow(abs(f), P[70]) * P[69];
  return mix3(face, f > 0. ? lit : shade, k * (1. - press));
}

static float3 knobRing(thread Ctx& C, float2 q, float rho, float2 rad, float grain) {
  float f = facing89(C, rad), depth = 33.7 - rho;
  float3 c = mix3(RGB(uRingTop), RGB(uRingBottom), saturate(.5 + q.y / 67.4)) + grain / 255.;
  float bevel = saturate((P[97] - depth) * 2.);
  c = mix3(c, f > 0. ? RGB(uCutLit) : RGB(uCutShade), bevel * (f > 0. ? f * P[119] * P[98] : -f * P[99]));
  // Under the veil the ticks fade with the whole face.
  float print = uVeil > 0. ? 1. : uPrint;
  if (rho > min(P[16], P[18]) - 1. / uDpr) {
    float pitch = 12. * 0.017453292519943295;
    float a = atan2(q.x, -q.y), n = floor(a / pitch + .5);
    bool major = abs(n) <= 10. && gmod(abs(n), 5.) < .5;
    float halfW = .5 * (major ? P[92] : P[93]);
    float across = (a - n * pitch) * rho;
    float span = cover89(C, rho - (major ? P[16] : P[18])) * cover89(C, (major ? P[17] : P[19]) - rho);
    float groove = cover89(C, halfW - abs(across));
    float facing = facing89(C, float2(-rad.y, rad.x)), e = (facing > 0. ? -across : across) - halfW;
    float wall = cover89(C, P[95] - e) - cover89(C, -e);
    c = mix3(c, RGB(uTick), groove * span * (major ? 1. : P[94]) * print);
    c = mix3(c, RGB(uCutLit), P[96] * abs(facing) * wall * span * print);
  }
  float height = 1. - P[91] * uKnob.w;
  float2 cast = float2(P[85], P[86]), contact = float2(P[88], P[89]);
  if (uMorph == 0.) c *= 1. - P[14] * castShade(C, q, float2(23.25), 23.25, cast, P[87], height);
  if (uMorph == 0.) c *= 1. - P[15] * castShade(C, q, float2(23.25), 23.25, contact, P[90], height);
  return mix3(RGB(uRingSeam), c, cover89(C, depth));
}
static float3 knobCap(thread Ctx& C, float2 q, float rho, float2 rad, float grain) {
  float depth = 22.65 - rho, f = facing89(C, rad);
  float3 c = mix3(RGB(uCapTop), RGB(uCapBottom), saturate(.5 + q.y / 45.3)) + grain * P[101] / 255.;
  float turn = exp(-max(0., depth) / P[102]);
  c = mix3(c, f > 0. ? RGB(uCapLit) : RGB(uCapShade), turn * (f > 0. ? f * P[103] * saturate(1. - 2. * uMorph) : -f * P[104]));
  return mix3(RGB(uCapSeam), c, cover89(C, depth)) * (1. - P[37] * uKnob.w);
}

static float4 ramp_lip(float t) {
  float4 c = float4(1., 0.815686, 0.686275, 1.);
  c = mix(c, float4(1., 0.529412, 0.403922, 1.), saturate((t - 0.) / 0.085));
  c = mix(c, float4(0.92549, 0.423529, 0.329412, 1.), saturate((t - 0.085) / 0.355));
  c = mix(c, float4(0.811765, 0.305882, 0.211765, 1.), saturate((t - 0.44) / 0.27));
  c = mix(c, float4(0.635294, 0.203922, 0.137255, 1.), saturate((t - 0.71) / 0.29));
  return c;
}
static float4 ramp_outer(float t) {
  float4 c = float4(0.501961, 0.137255, 0.086275, 0.);
  c = mix(c, float4(0.501961, 0.137255, 0.086275, 0.04), saturate((t - 0.923913) / 0.047391));
  c = mix(c, float4(0.490196, 0.117647, 0.078431, 0.23), saturate((t - 0.971304) / 0.018261));
  c = mix(c, float4(0.321569, 0.098039, 0.07451, 0.52), saturate((t - 0.989565) / 0.010435));
  return c;
}
static float4 ramp_shine(float t) {
  float4 c = float4(1., 0.898039, 0.776471, 0.);
  c = mix(c, float4(1., 0.898039, 0.776471, 0.67), saturate((t - 0.975631) / 0.008933));
  c = mix(c, float4(1., 0.898039, 0.776471, 0.), saturate((t - 0.984564) / 0.015436));
  return c;
}
static float4 ramp_face(float t) {
  float4 c = float4(0.87451, 0.368627, 0.286275, 1.);
  c = mix(c, float4(0.87451, 0.368627, 0.286275, 1.), saturate((t - 0.) / 0.555556));
  c = mix(c, float4(0.866667, 0.360784, 0.278431, 1.), saturate((t - 0.555556) / 0.231481));
  c = mix(c, float4(0.862745, 0.34902, 0.266667, 1.), saturate((t - 0.787037) / 0.092593));
  c = mix(c, float4(0.87451, 0.380392, 0.301961, 1.), saturate((t - 0.87963) / 0.046296));
  c = mix(c, float4(0.901961, 0.411765, 0.317647, 1.), saturate((t - 0.925926) / 0.032407));
  c = mix(c, float4(0.929412, 0.478431, 0.376471, 0.), saturate((t - 0.958333) / 0.041667));
  return c;
}
static float4 ramp_dish(float t) {
  float4 c = float4(0.541176, 0.129412, 0.090196, 0.);
  c = mix(c, float4(0.541176, 0.129412, 0.090196, 0.05), saturate((t - 0.375587) / 0.375587));
  c = mix(c, float4(0.529412, 0.137255, 0.082353, 0.093), saturate((t - 0.751174) / 0.093896));
  c = mix(c, float4(0.529412, 0.137255, 0.082353, 0.32), saturate((t - 0.84507) / 0.08677));
  c = mix(c, float4(0.529412, 0.137255, 0.082353, 0.39), saturate((t - 0.93184) / 0.019005));
  c = mix(c, float4(0.572549, 0.152941, 0.098039, 0.26), saturate((t - 0.950845) / 0.016535));
  c = mix(c, float4(0.658824, 0.219608, 0.137255, 0.), saturate((t - 0.96738) / 0.03262));
  return c;
}
static float4 ramp_bounce(float t) {
  float4 c = float4(1., 0.858824, 0.709804, 0.);
  c = mix(c, float4(1., 0.698039, 0.572549, 0.07), saturate((t - 0.517647) / 0.329412));
  c = mix(c, float4(1., 0.760784, 0.603922, 0.25), saturate((t - 0.847059) / 0.087059));
  c = mix(c, float4(1., 0.8, 0.678431, 0.29), saturate((t - 0.934118) / 0.032));
  c = mix(c, float4(1., 0.701961, 0.568627, 0.24), saturate((t - 0.966118) / 0.013882));
  c = mix(c, float4(1., 0.701961, 0.568627, 0.), saturate((t - 0.98) / 0.02));
  return c;
}
static float4 ramp_darken(float t) {
  float4 c = float4(0.254902, 0.078431, 0.043137, 0.3);
  c = mix(c, float4(0.380392, 0.117647, 0.066667, 0.079), saturate((t - 0.) / 0.25));
  c = mix(c, float4(0.533333, 0.145098, 0.070588, 0.04), saturate((t - 0.25) / 0.45));
  c = mix(c, float4(0.533333, 0.145098, 0.070588, 0.085), saturate((t - 0.7) / 0.3));
  return c;
}
static float4 ramp_recess(float t) {
  float4 c = float4(0.333333, 0.101961, 0.070588, 0.);
  c = mix(c, float4(0.321569, 0.082353, 0.047059, 0.14), saturate((t - 0.810345) / 0.116379));
  c = mix(c, float4(0.145098, 0.05098, 0.031373, 0.48), saturate((t - 0.926724) / 0.073276));
  return c;
}
static float4 ramp_low_fade(float t) {
  float4 c = float4(1., 1., 1., 1.);
  c = mix(c, float4(1., 1., 1., 0.86), saturate((t - 0.) / 0.28));
  c = mix(c, float4(1., 1., 1., 0.), saturate((t - 0.28) / 0.3));
  return c;
}
static float4 ramp_high_fade(float t) {
  float4 c = float4(1., 1., 1., 0.);
  c = mix(c, float4(1., 1., 1., 0.8), saturate((t - 0.39) / 0.36));
  c = mix(c, float4(1., 1., 1., 1.), saturate((t - 0.75) / 0.25));
  return c;
}
static float4 ramp_occlusion(float t) {
  float4 c = float4(0.035294, 0.035294, 0.035294, 0.);
  c = mix(c, float4(0.035294, 0.035294, 0.035294, 0.02), saturate((t - 0.833333) / 0.055556));
  c = mix(c, float4(0.035294, 0.035294, 0.035294, 0.1), saturate((t - 0.888889) / 0.041667));
  c = mix(c, float4(0.035294, 0.035294, 0.035294, 0.24), saturate((t - 0.930556) / 0.016666));
  c = mix(c, float4(0.035294, 0.035294, 0.035294, 0.33), saturate((t - 0.947222) / 0.006111));
  c = mix(c, float4(0.035294, 0.035294, 0.035294, 0.2), saturate((t - 0.953333) / 0.007778));
  c = mix(c, float4(0.035294, 0.035294, 0.035294, 0.01), saturate((t - 0.961111) / 0.019445));
  c = mix(c, float4(0.035294, 0.035294, 0.035294, 0.08), saturate((t - 0.980556) / 0.011111));
  c = mix(c, float4(0.035294, 0.035294, 0.035294, 0.43), saturate((t - 0.991667) / 0.008333));
  return c;
}
static float4 ramp_silver_wall(float t) {
  float4 c = float4(0.47451, 0.482353, 0.498039, 1.);
  c = mix(c, float4(0.545098, 0.552941, 0.568627, 1.), saturate((t - 0.) / 0.2));
  c = mix(c, float4(0.666667, 0.67451, 0.686275, 1.), saturate((t - 0.2) / 0.26));
  c = mix(c, float4(0.745098, 0.752941, 0.764706, 1.), saturate((t - 0.46) / 0.16));
  c = mix(c, float4(0.85098, 0.858824, 0.870588, 1.), saturate((t - 0.62) / 0.2));
  c = mix(c, float4(0.960784, 0.964706, 0.968627, 1.), saturate((t - 0.82) / 0.18));
  return c;
}
static float4 ramp_black_wall(float t) {
  float4 c = float4(0.070588, 0.07451, 0.086275, 1.);
  c = mix(c, float4(0.098039, 0.101961, 0.113725, 1.), saturate((t - 0.) / 0.22));
  c = mix(c, float4(0.160784, 0.164706, 0.180392, 1.), saturate((t - 0.22) / 0.23));
  c = mix(c, float4(0.211765, 0.215686, 0.231373, 1.), saturate((t - 0.45) / 0.15));
  c = mix(c, float4(0.282353, 0.286275, 0.305882, 1.), saturate((t - 0.6) / 0.22));
  c = mix(c, float4(0.337255, 0.345098, 0.364706, 1.), saturate((t - 0.82) / 0.18));
  return c;
}
static float4 ramp_silver_channel(float t) {
  float4 c = float4(0.219608, 0.207843, 0.223529, 1.);
  c = mix(c, float4(0.376471, 0.345098, 0.333333, 1.), saturate((t - 0.91819) / 0.014565));
  c = mix(c, float4(0.376471, 0.345098, 0.333333, 1.), saturate((t - 0.932755) / 0.05268));
  c = mix(c, float4(0.219608, 0.207843, 0.223529, 1.), saturate((t - 0.985435) / 0.014565));
  return c;
}
static float4 ramp_black_channel(float t) {
  float4 c = float4(0.054902, 0.058824, 0.066667, 1.);
  c = mix(c, float4(0.101961, 0.105882, 0.113725, 1.), saturate((t - 0.91819) / 0.014565));
  c = mix(c, float4(0.101961, 0.105882, 0.113725, 1.), saturate((t - 0.932755) / 0.05268));
  c = mix(c, float4(0.054902, 0.058824, 0.066667, 1.), saturate((t - 0.985435) / 0.014565));
  return c;
}
static float4 ramp_silver_emitter(float t) {
  float4 c = float4(0.807843, 0.219608, 0.109804, 1.);
  c = mix(c, float4(1., 0.345098, 0.188235, 1.), saturate((t - 0.929551) / 0.010599));
  c = mix(c, float4(1., 0.501961, 0.313725, 1.), saturate((t - 0.94015) / 0.016833));
  c = mix(c, float4(1., 0.698039, 0.470588, 1.), saturate((t - 0.956983) / 0.007793));
  c = mix(c, float4(1., 0.501961, 0.313725, 1.), saturate((t - 0.964776) / 0.007793));
  c = mix(c, float4(1., 0.345098, 0.188235, 1.), saturate((t - 0.972569) / 0.016832));
  c = mix(c, float4(0.807843, 0.219608, 0.109804, 1.), saturate((t - 0.989401) / 0.010599));
  return c;
}
static float4 ramp_black_emitter(float t) {
  float4 c = float4(0.807843, 0.219608, 0.109804, 1.);
  c = mix(c, float4(1., 0.345098, 0.188235, 1.), saturate((t - 0.929551) / 0.010599));
  c = mix(c, float4(1., 0.501961, 0.313725, 1.), saturate((t - 0.94015) / 0.016833));
  c = mix(c, float4(1., 0.772549, 0.556863, 1.), saturate((t - 0.956983) / 0.007793));
  c = mix(c, float4(1., 0.501961, 0.313725, 1.), saturate((t - 0.964776) / 0.007793));
  c = mix(c, float4(1., 0.345098, 0.188235, 1.), saturate((t - 0.972569) / 0.016832));
  c = mix(c, float4(0.807843, 0.219608, 0.109804, 1.), saturate((t - 0.989401) / 0.010599));
  return c;
}
static float3 over(float3 c, float4 ink, float a) { return mix3(c, ink.rgb, ink.a * a); }
// Radial ramp with its focus off the centre, as in SVG.
static float focal(float2 q, float2 f, float r) {
  float2 d = q - f;
  float b = dot(f, d), dd = max(dot(d, d), 1e-6);
  return dd / (sqrt(b * b + dd * (r * r - dot(f, f))) - b);
}
static float3 capShadow(thread Ctx& C, float2 q, float3 c) {
  float button = uButton, height = capUp(C) * (1. - P[91] * uKnob.w), on = saturate(height * 8.);
  float wide = mix(23.25, 22.85, button), tight = mix(23.25, 23.15, button);
  c *= 1. - on * P[14] * castShade(C, q, float2(wide), wide, float2(P[85], P[86]), P[87], height);
  return c * (1. - on * P[15] * castShade(C, q, float2(tight), tight, float2(P[88], P[89]), P[90], height));
}
// Shadow of the round opening on something that lies depth below the plate.
static float wellShade(thread Ctx& C, float2 q, float depth) {
  if (depth <= 0.) return 0.;
  return saturate(depth * 2.) * (1. - roundedCoverage(q - lampTurn(C, float2(.462, .998)) * depth, float2(34.35), 34.35, .86 * max(depth, .5)));
}
// Three arcs of 114 degrees around r 30.95.
static float arcAngle(float2 q) {
  float pitch = 2.0943951, a = atan2(q.x, -q.y);
  return a - floor(a / pitch + .5) * pitch;
}
static float arcEdge(float2 q, float halfWidth, float halfAngle, float r) {
  float rho = length(q);
  return rbox(float2(arcAngle(q) * rho, rho - 30.95), float2(halfAngle * rho, halfWidth), r);
}
static float arcGlow(float2 q, float sigma) {
  float rho = length(q), reach = .9889 * rho;
  return gInt(-1.13, 1.13, rho - 30.95, sigma) * gInt(-reach, reach, arcAngle(q) * rho, sigma);
}
// The approved concave cap. Its fine noise is the app's own cap grain.
static float3 launchCap(thread Ctx& C, float2 q, float rho, float grain, float sunk) {
  float2 sun = sun89(C);
  float t = .5 - dot(q, sun) / 46.;
  float low = ramp_low_fade(t).a, high = ramp_high_fade(t).a;
  float3 c = mix3(ramp_lip(t).rgb, ramp_face(0.).rgb, sunk);
  c = over(c, ramp_outer(rho / 23.), 1.);
  c = over(c, ramp_shine(rho / 22.86), low * (1. - sunk) * cover89(C, 22.86 - rho));
  c = over(c, ramp_face(rho / 21.6), cover89(C, 21.6 - rho));
  c = over(c, ramp_dish(focal(q, -10. * sun, 21.3)), low * cover89(C, 21.3 - rho));
  c = over(c, ramp_bounce(focal(q, 10. * sun, 21.25)), high * (1. - sunk) * cover89(C, 21.25 - rho));
  // The two thin crescents at the foot of the dish.
  float2 v = float2(dot(q, float2(-sun.y, sun.x)), -dot(q, sun));
  float upper = cover89(C, 20.14 - rho) * cover89(C, length(v - float2(0., .786)) - 20.35);
  float lower = cover89(C, 20.14 - rho) * cover89(C, length(v + float2(0., .751)) - 20.34);
  c = mix3(c, float3(115., 24., 14.) / 255., .32 * upper * step(v.y, 0.));
  c = mix3(c, float3(255., 206., 166.) / 255., .28 * lower * (1. - sunk) * step(0., v.y));
  c += grain * P[101] / 255.;
  c = over(c, ramp_darken(t), sunk);
  c = over(c, ramp_recess(focal(q, 12. * sun, 23.2)), sunk * low);
  return mix3(RGB(uCapSeam), c, cover89(C, 23. - rho));
}
// Everything inside the round opening while the knob is on its way or a button.
static float3 turnKnob(thread Ctx& C, float3 plate, float3 hull, float2 q, float rho, float2 rad, float grain) {
  float down = saturate(uMorph * 2.), up = saturate(uMorph * 2. - 1.);
  float turned = uButton;
  float sunk = turned > 0. ? 1. - up : down;
  float floorAt = up > 0. ? mix(P[138], 1., up) : mix(-P[137], P[138], down);
  float capAt = floorAt - P[139] * capUp(C);
  float deep = sunk;
  float open = turned > 0. ? 1. : down;
  float3 dark = float3(9., 9., 11.) / 255.;
  float4 foot = ramp_occlusion(rho / 36.);
  // The ring and the cap sink together. The face changes in one frame at the bottom.
  float3 c = hull;
  if (turned == 0.) c = knobRing(C, q, rho, rad, grain * P[117]);
  c = mix3(c, dark, P[143] * wellShade(C, q, min(floorAt, 1.)));
  c = over(c, foot, open);
  if (turned > 0.) {
    float2 lipAt = q - lampTurn(C, float2(.105, .227));
    c = mix3(c, RGB(uLip), P[125] * turned * cover89(C, -arcEdge(lipAt, 1.32, .99484, .22)));
    float4 channel = uNight ? ramp_black_channel(rho / 32.27) : ramp_silver_channel(rho / 32.27);
    c = over(c, channel, turned * cover89(C, -arcEdge(q, 1.32, .99484, .22)));
    float level = abs(atan2(q.x, -q.y)) < 1.0471976 ? uArcs.x : (q.x > 0. ? uArcs.y : uArcs.z);
    if (level > 0.) {
      float3 lit = mix3(c, float3(255., 81., 37.) / 255., (uNight ? .38 : .14) * arcGlow(q, 1.14));
      lit = mix3(lit, float3(255., 96., 44.) / 255., .28 * arcGlow(q, .4));
      float4 core = uNight ? ramp_black_emitter(rho / 32.08) : ramp_silver_emitter(rho / 32.08);
      lit = over(lit, core, cover89(C, -arcEdge(q, 1.13, .9889, .15)));
      c = mix3(c, lit, level * turned);
    }
  }
  c = capShadow(C, q, c) * (1. - P[145] * deep);
  c = mix3(c, dark, P[144] * deep * wellShade(C, q, floorAt));
  c = mix3(plate, c, cover89(C, 34.5 - rho));
  // The wall of the opening.
  float along = .5 - dot(q, sun89(C)) / 72.;
  float4 side = uNight ? ramp_black_wall(along) : ramp_silver_wall(along);
  float3 wall = over(side.rgb, foot, 1.) * (1. - P[147] * deep * saturate(facing89(C, rad)));
  c = mix3(c, wall, open * cover89(C, 36. - rho) * cover89(C, rho - 34.25));
  // The cap: always here, always this size.
  float reach = mix(23.25, 23.21, turned);
  if (rho < reach + 1. / uDpr) {
    // A pressed button goes down by the travel of its shadow and darkens like the knob's own cap.
    float held = turned * uKnob.w;
    float3 cap = turned > 0. ? launchCap(C, q, rho, grain, max(sunk, P[91] * held)) : knobCap(C, q, rho, rad, grain);
    cap *= 1. - P[37] * held;
    cap *= 1. - P[146] * sunk;
    cap = mix3(cap, dark, P[144] * sunk * wellShade(C, q, capAt));
    // The opening casts a crescent across the upper left. Its offset moves
    // the shadow only. The cap and the opening still share the same centre.
    float edge = length(q - float2(.78, 1.68)) - 23.2;
    float crescent = normalCDF(edge / P[142]);
    cap = mix3(cap, float3(29., 17., 14.) / 255., P[141] * sunk * crescent);
    c = mix3(c, cap, cover89(C, reach - rho));
  }
  return c;
}


static float4 recorderScene(thread Ctx& C, float2 p) {
  float aa = 1. / uDpr; float aaW = aa * uRecK;
  float2 world = rW(C, p); float2 hpx = uDevice * .5;
  float2 hW = hpx * uRecK; float cornerW = uPlateR * uRecK;
  float2 lp = world - RC;
  // A docked widget goes on behind the screen edge: no cut edge and no corners there.
  lp -= uDock * hW; hW *= 1. + abs(uDock);
  float dW = rbox(lp, hW, cornerW);
  float cover = clamp(.5 - dW / aaW, 0., 1.);
  if (cover <= 0.) return float4(0.);
  float grain = blast(C, p) * (uDpr == 1. ? P[21] : 1.);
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
    if (flush || gi >= 3.5) glass = -wellSd / uRecK > (flush ? P[45] : WALL89 + SEAL89 + PRINT89) + aa;
  }
  for (int i = 0; i < MAXB && !glass; i++) { if (i >= uNB) break;
    if (i == C.omitted) continue;
    float4 pr = uBP[i]; if (pr.z < 0.) continue;
    float4 b = uB[i]; float2 h = b.zw * .5 * uRecK;
    float sd = rbox(world - rW(C, b.xy + b.zw * .5), h, min(abs(pr.x) * uRecK, min(h.x, h.y)));
    if (sd > aaW) continue;
    part = i; partSd = sd; break;
  }
  float2 kq = world - rW(C, uKnob.xy); float rho = length(kq) / uRecK;
  bool hidden = glass || (uMorph == 0. && uVeil == 0. && rho <= 34.5 - aa) || (part >= 0 && partSd <= -aaW);
  float3 hull = float3(0.);
  if (!hidden) {
    hull = anodised(C, p / uDevice, grain * P[117]);
    float depth = -dW / uRecK;
    if (depth < 9. * P[59]) {
      float2 n = edgeDir(lp, hW, cornerW);
      hull = outerEdge(C, hull, n, depth);
      // The outer hairline is clipped at the window bounds. Keep its coverage on rounded corners.
      float rim = mix(P[60], 1., smoothstep(-P[61], P[61], facing89(C, n)));
      hull = mix3(hull, RGB(uRim), (1. - cover) * P[124] * rim);
    }
  }
  // A pixel under a key or the cap skips the mouth too: the part replaces whatever lies below it.
  if (well >= 0 && (glass || !hidden)) {
    float4 w = uW[well]; float4 wp = uWP[well];
    float2 cW = rW(C, w.xy + w.zw * .5); float2 h = w.zw * .5 * uRecK; float corner = min(wp.x * uRecK, min(h.x, h.y));
    float2 q = world - cW; float sd = wellSd;
    int fm = int(wp.z); float gi = wp.w;
    if ((gi >= 1.5 || fm == 9) && sd > 0.) {
      float facing = facing89(C, edgeDir(q, h, corner));
      float lip = saturate(1.4 - abs(2. * sd / uRecK - .7));
      hull = mix3(hull, RGB(uLip), lip * max(-facing, 0.) * P[126]);
      hull *= 1. - lip * max(facing, 0.) * P[20];
    }
    if (gi > 0. && gi < 1.5) {
      // The first and last widget cells finish the continuous glass: a half-point seam and lit edge,
      // and a lower reflection. Intermediate cell edges and their metal separators remain untouched.
      float y = q.y / uRecK, halfHeight = h.y / uRecK;
      float top = y + halfHeight, bottom = halfHeight - y;
      bool first = wp.y == 1. || wp.y == 3., last = wp.y >= 2.;
      float topLine = first ? cover89(C, top) - cover89(C, top - .5) : 0.;
      float bottomLine = last ? cover89(C, bottom) - cover89(C, bottom - .5) : 0.;
      float seam = first ? cover89(C, top + .5) - cover89(C, top) : 0.;
      float nearLip = last ? cover89(C, bottom + .25) - cover89(C, bottom) : 0.;
      float farLip = last ? cover89(C, bottom + .5) - cover89(C, bottom + .25) : 0.;
      float3 ink = RGB(uGlass);
      float blue = C.u->uGlass.b - C.u->uGlass.g;
      col = hull * (1. - P[134] * seam);
      col = mix3(col, RGB(uLip), P[125] * (P[135] * nearLip + P[136] * farLip));
      col = mix3(col, ink, cover89(C, -sd / uRecK));
      col += (float3(P[132], P[132], P[132] + blue) / 255. - ink) * topLine;
      col += (float3(P[133], P[133], P[133] + blue) / 255. - ink) * bottomLine;
    } else if (gi > 0. && gi < 3.5 && uMxFlush > 0) {
      // Small screen: printed black surround on the glass plane, flush with the plate. Only the joint is drawn: the plate
      // edge that looks into the lamp is lit, the other lies in shadow and the edge of the glass takes the light instead.
      float gdF = rbox(q, h - 6. * uRecK, 3. * uRecK), t = -sd / uRecK, on = mouthTurn(C, -edgeDir(q, h, corner));
      float3 glass = mix3(RGB(uSeal), RGB(uGlass), clamp(.5 - gdF / aaW, 0., 1.))
        + float3(P[114] * (1. - on) * cover89(C, t - P[45]) * cover89(C, P[46] - t));
      float3 line = mix3(hull * P[111], atLeast(C, hull * P[112], P[113]), on);
      col = mix3(hull, mix3(glass, line, cover89(C, P[45] - t)), clamp(.5 - sd / aaW, 0., 1.));
    } else if (gi > 0.) {
      float2 outward = edgeDir(q, h, corner);
      float3 glass = RGB(uGlass) + float3(P[22] * smoothstep(-.9, .9, dot(q / h, sun89(C))));
      col = screenFrame(C, hull, outward, -sd / uRecK, glass);
      {
        float3 proj = cast5(C, P[35]);
        float rim = rbox(q / uRecK - proj.xy, h / uRecK, corner / uRecK);
        col *= 1. - P[36] * shade5(-rim, proj.z) * cover89(C, -sd / uRecK);
      }
    } else if (fm == 12) {
      // Key wells precede the screens. The last round socket belongs to the ring.
      bool knob = corner > 20. * uRecK;
      int m = knob ? -1 : int(uBP[well].z);
      bool blank = m == 5, pale = m == 3 || m == 4;
      float f = saturate(-facing89(C, edgeDir(q, h, corner)));
      float inside = -sd / uRecK - SLOT89 + (knob ? .5 : P[62]);
      float3 mouth = hull * partShade(C, p);
      float lip = knob ? P[100] : blank ? P[64] : P[63];
      mouth = mix3(mouth, RGB(uLip), saturate(1. - abs(inside * 2. + .5)) * f * P[125] * lip);
      float3 seam = blank ? RGB(uBlankSeam) : pale ? RGB(uSeamLight) : RGB(uSeamDark);
      seam = mix3(seam, RGB(uLip), f * (blank || pale ? P[127] : P[128]));
      col = knob ? mouth : mix3(mouth, seam, cover89(C, inside) * (blank ? P[129] : 1.));
    } else {
      // The slot wall and the moving field stand the same height above the floor.
      float depth = max(0., -sd / uRecK), f = facing89(C, edgeDir(q, h, corner));
      float3 track = mix3(RGB(uTrackTop), RGB(uTrackBottom), saturate(.5 + .5 * q.y / h.y));
      track += grain * P[117] * P[67] / 255.;
      float2 th = uThumb.zw * .5, tq = p - uThumb.xy - th;
      float d = rbox(tq, th, 3.), ff = facing89(C, edgeDir(tq, th, 3.));
      float shade = max(exp(-depth / P[74]) * max(f, 0.), exp(-max(d, 0.) / P[74]) * max(-ff, 0.));
      track = mix3(track, RGB(uTrackEdge), shade * P[75]);
      float wall = saturate(2. * (P[73] - depth));
      track = f > 0. ? mix3(track, RGB(uTrackEdge), wall * (P[75] + P[76] * f))
                     : mix3(track, RGB(uLip), wall * -f * P[77]);
      track = mix3(track, RGB(uSeamLight), cover89(C, .5 - d));
      col = mix3(hull, track, cover89(C, -sd / uRecK));
    }
  } else if (!hidden) {
    col = hull * partShade(C, p);
  }
  // raised parts
  if (part >= 0) {
    float4 pr = uBP[part]; float4 b = uB[part]; float2 c = rW(C, b.xy + b.zw * .5); float2 h = b.zw * .5 * uRecK; float corner = min(abs(pr.x) * uRecK, min(h.x, h.y));
    float2 q = world - c; float sd = partSd;
    bool thumb = pr.x < 0.;
    float press = max(pr.w, 0.);
    int m = int(pr.z);
    bool dis = m == 5;
    float2 en = edgeDir(q, h, corner);
    float3 kc = thumb ? anodised(C, p / uDevice, grain * P[117])
                      : shoulder(C, m, en, -sd / uRecK, saturate(.5 + .5 * q.y / h.y), grain * P[117], press);
    if (thumb) kc = mix3(kc, RGB(uTrackLine), uTrackLineOn * cover89(C, sd / uRecK + 1.));
    if (m == 4) { // model key window (D24 content), a shallow pocket in the porcelain
      float2 wq = q - uWin.xy * uRecK; float2 wh = uWin.zw * uRecK; float wr = uWinR * uRecK; float wd = rbox(wq, wh, wr);
      if (wd < aaW) {
        float lit = shade89(C, edgeDir(wq, wh, wr));
        float3 wc = RGB(uModelGlass);
        wc += float3((lit * P[23] - P[24]) / 255.) * (1. - smoothstep(P[25], P[26], -wd / uRecK));
        kc = mix3(kc, wc, cover89(C, -wd / uRecK));
      }
    }
    if (!thumb && !dis) {
      float seat = 1. - smoothstep(P[27], P[28], -sd / uRecK);
      kc *= 1. - press * ((m == 1 ? P[29] : m == 2 ? P[30] : m == 4 ? P[31] : P[32]) + P[72] * seat);
    }
    col = mix3(col, kc, clamp(.5 - sd / aaW, 0., 1.));
  }
  // knob (D24 geometry)
  float2 rad = runit(kq);
  float dB = rho - 34.5;
  if (uMorph > 0.) {
    if (rho < 36. + aa) col = turnKnob(C, col, hull, kq / uRecK, rho, rad, grain);
  } else if (dB < aa) {
    float capCover = cover89(C, 23.25 - rho);
    float3 cc = capCover < 1. ? knobRing(C, kq / uRecK, rho, rad, grain * P[117]) : float3(0.);
    if (capCover > 0.) cc = mix3(cc, knobCap(C, kq / uRecK, rho, rad, grain), capCover);
    col = mix3(col, cc, cover89(C, -dB));
  }
  // Reduce Motion fades either face, cap, ring and all, into the bare plate.
  if (uVeil > 0. && rho < 36. + aa) col = mix3(col, hull, uVeil);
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
  float4 barEdges, keyLens, silverSeat, seatFalloff, orangeCore, orangeRamp[4];
  float4 barGroove, barShade, dotGroove, dotShade, dotSlope;
  float4 silverWarm, silverOrange, silverGlow;
  float4 silverLens, silverEdge, silverMiddle, silverStrength, silverLength;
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

static float3 orangeLens(constant TELampInk& I, float t) {
  float3 lens = rampColor(t, I.orangeRamp[0], I.orangeRamp[1], I.orangeRamp[2]);
  float4 last = I.orangeRamp[3];
  float edge = I.orangeRamp[2].w;
  return mix3(lens, last.rgb / 255., saturate((t - edge) / (last.w - edge)));
}

static float3 silverKeyLamp(thread Ctx& C, constant TELampInk& I, float3 cap, float d,
                            float radius, float strength) {
  float u = max(0., d - radius);
  float4 glow = I.silverGlow;
  float envelope = 1. - smoothstep(0., 1., (u - glow.z) / glow.w);
  float2 falloff = u / glow.xy;
  float2 light = exp(-falloff * falloff) * envelope;
  float3 q = mix3(cap, I.silverWarm.rgb / 255., I.silverWarm.w * light.x);
  q = mix3(q, I.silverOrange.rgb / 255., I.silverOrange.w * light.y);
  float edge = smoothstep(0., 1., (d / radius - I.silverLens.w) / I.silverEdge.w);
  float3 lens = mix3(I.silverLens.rgb, I.silverEdge.rgb, edge);
  float middle = d / (I.silverMiddle.w * radius);
  lens = mix3(lens, I.silverMiddle.rgb, strength * exp(-middle * middle));
  return mix3(q, lens / 255., cover89(C, radius - d));
}

static float3 orangeLamp(thread Ctx& C, constant TELampInk& I, float3 cap, float2 local,
                         float radius, float width, bool seat) {
  float d = length(local);
  float r = d + I.radii[0].x - radius;
  r += sampleProfile(r, (constant float*)I.rasterKnots, (constant float*)I.orangeRaster);
  float3 q = cap;
  for (int lane = 0; lane < 2; ++lane) {
    constant TELampGlowInk& layer = I.glow[lane];
    float strength = sampleProfile(r, (constant float*)I.radii, (constant float*)layer.coverage) * layer.color.a;
    q = mix3(q, layer.color.rgb / 255., saturate(strength));
  }
  if (seat) {
    float4 falloff = I.seatFalloff;
    float feather = (d - radius - falloff.x + falloff.y) / falloff.z;
    q = mix3(q, I.silverSeat.rgb / 255., I.silverSeat.w * (1. - smoothstep(0., 1., feather)));
  }
  float4 core = I.orangeCore;
  float t = length(local / float2(radius * width, radius) + core.xy) / core.z;
  t -= I.coreRaster.x * (1. - smoothstep(I.coreRaster.y, I.coreRaster.z, t));
  return mix3(q, orangeLens(I, t), cover89(C, radius - I.coreRaster.w - d));
}

static float2 barLocal(float2 p, float2 edges, float radius) {
  return float2(p.x, p.y - clamp(p.y, edges.x + radius, edges.y - radius));
}

static float3 pageBar(thread Ctx& C, constant TELampInk& I, float3 cap, float2 p,
                      float2 edges, float level, bool split) {
  float4 groove = I.barGroove, shade = I.barShade;
  float2 inset = barLocal(p, edges, groove.x);
  float d = length(inset);
  float k = uNight ? shade.y : shade.x;
  float slope = groove.w - shade.z * smoothstep(-groove.x, groove.x, inset.x)
                         - shade.w * smoothstep(0., groove.x, inset.y);
  float depth = k * cover89(C, groove.x - d) * (1. - smoothstep(groove.y, groove.y + groove.z, d)) * slope;
  float radius = uNight ? I.keyLens.y : I.keyLens.x;
  float2 local = barLocal(p, edges, radius);
  float3 lit;
  if (uNight) {
    lit = orangeLamp(C, I, cap, local, radius, I.keyLens.w, false);
  } else {
    float g = abs(p.y - (edges.x + edges.y) * .5) / ((edges.y - edges.x) * .5);
    float taper = smoothstep(0., 1., (g - I.silverLength.x) / I.silverLength.y);
    float part = split ? I.silverStrength.y : I.silverStrength.x;
    lit = silverKeyLamp(C, I, cap, length(local), radius, part * (1. - I.silverStrength.w * taper));
  }
  return mix3(cap * (1. - depth), lit, level);
}

static float3 dotGroove(thread Ctx& C, constant TELampInk& I, float3 cap, float2 local, int style) {
  float4 groove = I.dotGroove, shade = I.dotShade;
  float k = style == 1 ? shade.y : (style == 3 && !uNight ? shade.x : shade.z);
  float d = length(local);
  float slope = groove.w - shade.w * smoothstep(0., 1., (local.y + I.dotSlope.x) / I.dotSlope.y);
  float depth = k * cover89(C, groove.x - d) * (1. - smoothstep(groove.y, groove.y + groove.z, d)) * slope;
  return cap * (1. - depth);
}

// A negative count asks for the same lamp on transparent paper for the compact AppKit surfaces.
static float4 controlInk(thread Ctx& C, float2 p, float4 base, constant TEOverlay& O, constant TELampInk& I) {
  float3 rgb = base.rgb;
  float coverage = O.flags.x < 0. ? 0. : base.a;
  for (uint i = 0; i < uint(abs(O.flags.x)); ++i) {
    float4 geometry = O.lamps[i * 2], light = O.lamps[i * 2 + 1];
    float2 local = p - geometry.xy;
    int style = int(geometry.w);
    if (style == 2 || style == 5) {
      float4 edges = I.barEdges;
      if (abs(local.x) > I.radii[1].w || local.y < edges.x - I.radii[1].w ||
          local.y > edges.w + I.radii[1].w) continue;
      float upper = light.x > 0. ? 1. : light.z;
      float3 cap = rgb;
      float3 bar = cap;
      if (style == 5) {
        float lower = geometry.z;
        if (!uNight) lower *= smoothstep(edges.y, edges.z, local.y);
        bar = pageBar(C, I, cap, local, edges.zw, lower, true);
      }
      bar = pageBar(C, I, bar, local, style == 5 ? edges.xy : edges.xw, upper, style == 5);
      rgb = mix3(cap, bar, light.w);
      continue;
    }
    float distance = length(local) - geometry.z;
    if (distance > 8.) continue;
    float4 coreRaster = I.coreRaster;
    float center = cover89(C, -distance - (light.x > 0. ? coreRaster.w : 0.));
    float3 original = rgb;
    if (O.flags.x >= 0. && light.x < 1.5) {
      bool tier = style == 4;
      if (light.x > 0.) {
        float radius = tier ? geometry.z : I.keyLens.y;
        float3 lit = !uNight && style == 3
          ? silverKeyLamp(C, I, original, length(local), I.keyLens.z, I.silverStrength.z)
          : orangeLamp(C, I, original, local, radius, I.orangeCore.w, tier && !uNight);
        rgb = mix3(original, lit, light.w);
        continue;
      }
    }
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
        coverage = mix(coverage, 1., strength);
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
      } else if (O.flags.x >= 0.) {
        float3 groove = dotGroove(C, I, original, local, style);
        rgb = mix3(original, mix3(rgb, groove, center), light.w);
        continue;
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
      coverage = mix(coverage, 1., lowerEdge * edge.y);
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
      float t = length(local / geometry.z + I.orangeCore.xy) / I.orangeCore.z;
      if (light.x < 1.5) t -= coreRaster.x * (1. - smoothstep(coreRaster.y, coreRaster.z, t));
      if (light.x < 1.5) {
        lens = orangeLens(I, t);
      } else {
        lens = mix3(float3(255.), float3(244., 243., 238.), clamp((t - .3) / .3, 0., 1.));
        lens = mix3(lens, float3(217., 216., 210.), clamp((t - .6) / .4, 0., 1.)) / 255.;
      }
    }
    rgb = mix3(original, mix3(rgb, lens * base.a, center), light.w);
    coverage = mix(coverage, 1., center);
  }
  if (O.flags.z != 0.) {
    float angle = uKnob.z;
    float2 q = p - uKnob.xy;
    float2 rotated = float2(cos(angle) * q.x + sin(angle) * q.y, -sin(angle) * q.x + cos(angle) * q.y);
    float d = rbox(rotated - float2(0., -14.), float2(1.2, 6.), 1.2);
    // The pointer is a filled slot: the wall on the lamp side shades it, whatever way the knob is turned.
    float2 u = q + P[47] * sun89(C);
    float2 shifted = float2(cos(angle) * u.x + sin(angle) * u.y, -sin(angle) * u.x + cos(angle) * u.y);
    float lit = cover89(C, -rbox(shifted - float2(0., -14.), float2(1.2, 6.), 1.2));
    float3 shade = float3(P[49], P[50], P[51]);
    float3 ink = mix3(I.pointerInk.rgb, shade, P[48] * (1. - lit));
    rgb = mix3(rgb, ink * (base.a / 255.), cover89(C, -d) * uPrint);
  }
  if (O.flags.y != 0.) {
    float2 h = O.focus.zw * .5;
    float d = rbox(p - O.focus.xy - h, h, min(O.flags.w, min(h.x, h.y))) + abs(O.flags.y);
    float coverage = cover89(C, 1. - d) * cover89(C, d);
    float3 ink = (O.flags.y < 0. ? float3(255., 241., 222.) : float3(65., 66., 68.)) / 255.;
    rgb = mix3(rgb, ink * base.a, coverage);
  }
  return float4(rgb, O.flags.x < 0. ? coverage : base.a);
}

// Three adjacent images in plate coordinates. Render the uncovered well with
// and without the resting cast so that its lip and seam keep their own ink.
// The third image stores the cap and print with the stop's wall shadow in alpha.
fragment float4 teKeyTile(TEVertexOut in [[stage_in]], constant TEUniforms& U [[buffer(0)]],
                          constant float* K [[buffer(1)]], constant float4& tile [[buffer(4)]],
                          constant float4& travel [[buffer(5)]], texture2d<float> ink [[texture(0)]]) {
  Ctx C; C.u = &U; C.k = K; C.omitted = int(travel.x);
  float2 local = in.position.xy / uDpr;
  int panel = int(local.x / tile.z);
  local.x -= float(panel) * tile.z;
  C.restCast = panel == 0;
  float2 p = tile.xy + local;
  float2 fc = (p + uOrigin) * uDpr;
  C.glFrag = float2(fc.x, U.canvas.y * uDpr - fc.y);
  float4 b = uB[C.omitted], pr = uBP[C.omitted];
  float2 h = b.zw * .5, q = p - b.xy - h;
  float r = min(pr.x, min(h.x, h.y));
  if (panel < 2) return recorderScene(C, p);
  float sd = rbox(q, h, r);
  float grain = blast(C, p) * (uDpr == 1. ? P[21] : 1.);
  float3 cap = shoulder(C, int(pr.z), edgeDir(q, h, r), -sd, saturate(.5 + .5 * q.y / h.y), grain * P[117], 0.);
  constexpr sampler linearInk(coord::normalized, address::clamp_to_edge, filter::linear);
  float4 print = ink.sample(linearInk, local / tile.zw);
  cap = print.rgb + cap * (1. - print.a);
  // Project the fixed mouth down to the stop. The lamp is the same one
  // used for the resting cast. The well's floor is below the stop.
  // The outer mouth includes the fixed lip. The inner wall starts at the
  // edge of the resting cap, inside that lip.
  float2 projection = -sun89(C) * length(RC - uRecLamp.xy) / uRecLamp.z;
  float wall = cover89(C, rbox(q - projection * travel.z, h, r));
  return float4(cap, wall * P[131]);
}

fragment float4 teShellFragment(TEVertexOut in [[stage_in]], constant TEUniforms& U [[buffer(0)]],
                                constant float* K [[buffer(1)]], constant TEOverlay& O [[buffer(2)]],
                                constant TELampInk& lamps [[buffer(3)]], constant float4& tile [[buffer(4)]],
                                constant float4& travel [[buffer(5)]], texture2d<float> key [[texture(0)]]) {
  Ctx C; C.u = &U; C.k = K; C.omitted = -1; C.restCast = false;
  float heightPx = U.canvas.y * U.canvas.z;
  C.glFrag = float2(in.position.x, heightPx - in.position.y);
  float2 fc = float2(C.glFrag.x, heightPx - C.glFrag.y) / uDpr;
  float2 p = fc - uOrigin;
  if (O.flags.x < 0.) return controlInk(C, p, float4(0., 0., 0., 1.), O, lamps);
  float2 local = p - tile.xy;
  if (travel.x >= 0. && all(local >= 0.) && all(local < tile.zw)) {
    constexpr sampler cached(coord::normalized, address::clamp_to_edge, filter::linear);
    float2 floorUV = local / tile.zw * float2(1. / 3., 1.);
    float3 shaded = key.sample(cached, floorUV).rgb;
    float3 clearPlate = key.sample(cached, floorUV + float2(1. / 3., 0.)).rgb;
    float3 plate = mix3(clearPlate, shaded, travel.z);
    float4 b = uB[int(travel.x)];
    float2 center = b.xy + b.zw * .5;
    float2 body = center + (p - center) / travel.y;
    float2 uv = (body - tile.xy) / tile.zw;
    float4 cap = key.sample(cached, uv * float2(1. / 3., 1.) + float2(2. / 3., 0.));
    float sd = rbox(body - center, b.zw * .5, uBP[int(travel.x)].x);
    float3 color = mix3(plate, cap.rgb * (1. - cap.a * travel.w), cover89(C, -sd * travel.y));
    return controlInk(C, body, float4(color, 1.), O, lamps);
  }
  C.omitted = int(travel.x);
  float4 base = recorderScene(C, p);
  if (base.a == 0. || all(O.flags.xyz == 0.)) return base;
  return controlInk(C, p, base, O, lamps);
}
"""#
}

#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Captures the reference for the Metal spike from the frozen D26 prototype in WebKit:
//  - the exact uniform values the prototype's WebGL2 material layer draws the deck with (silver and black), and
//  - the material canvas itself (premultiplied RGBA from gl.readPixels, rows top-down) at DPR 2.
// The material layer is the canvas only: no DOM text, ink or lamps.
// Usage: PLAYWRIGHT_MODULE=<dir>/node_modules/playwright node capture-reference.mjs <d26-proto.html[?query]> <out dir>
// (the query reaches the page: a prototype that holds several finishes selects one with it).
// UNIFORM_PATCH='{"uBP":{"15":1},"uKnob":{"3":1}}' sets single components (by flat index) of uniform arrays before every GL call, so the
// capture shows a part pressed (BP.w, uKnob.w) without driving the page's input; the written scene carries the patched values.
// Writes <out>/<theme>.scene.json (uniforms; PARAMS_FROM=<Scenes dir> also copies the generated material parameters)
// and <out>/<theme>.rgba.gz
// (raw premultiplied canvas, not committed) plus <theme>.png (straight alpha, for people).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const [proto, out] = process.argv.slice(2);
if (!proto || !out) { console.error("usage: capture-reference.mjs <d26-proto.html[?query]> <out dir>"); process.exit(2); }
const [protoFile, query] = proto.split("?");
fs.mkdirSync(out, { recursive: true });

// Records every uniform the material layer sets, per GL context, by name.
const init = (patch) => {
  try { localStorage.setItem("d26zoom", "1"); } catch (_) {}
  const P = WebGL2RenderingContext.prototype;
  const getLoc = P.getUniformLocation;
  P.getUniformLocation = function (prog, name) { const l = getLoc.call(this, prog, name); if (l) l.__n = name; return l; };
  for (const f of ["uniform1f", "uniform1i", "uniform2f", "uniform3f", "uniform4f", "uniform2fv", "uniform3fv", "uniform4fv", "uniform1fv"]) {
    const o = P[f];
    P[f] = function (loc, ...a) {
      if (loc && loc.__n && patch && patch[loc.__n]) {
        const set = patch[loc.__n];
        if (a.length === 1 && a[0] && typeof a[0] === "object") { const c = Array.from(a[0]); for (const [i, v] of Object.entries(set)) c[+i] = v; a = [new Float32Array(c)]; }
        else for (const [i, v] of Object.entries(set)) a[+i] = v;
      }
      if (loc && loc.__n) {
        const v = a.length === 1 && a[0] && typeof a[0] === "object" ? Array.from(a[0]) : a.map(Number);
        (this.__u || (this.__u = {}))[loc.__n] = { f, v };
      }
      return o.call(this, loc, ...a);
    };
  }
};

const b = await pw.webkit.launch();
const result = { browser: b.version(), themes: {} };
try {
  const p = await b.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  p.on("pageerror", (e) => console.log("pageerror", e.message));
  await p.addInitScript(init, process.env.UNIFORM_PATCH ? JSON.parse(process.env.UNIFORM_PATCH) : null);
  await p.goto(pathToFileURL(path.resolve(protoFile)).href + (query ? "?" + query : ""), { waitUntil: "domcontentloaded" });
  await p.waitForFunction(() => window.D26?.stats().draws > 0, null, { timeout: 120000 });
  for (const theme of ["silver", "black"]) {
    const t = theme === "black" ? "k" : "s";
    await p.evaluate((t) => { D14.form("deck", { noAnim: true }); D14.set({ theme: t, themeMode: t, form: "deck", act: "steady" }); }, t);
    await p.waitForTimeout(1500);
    const r = await p.evaluate(() => {
      const d = document.querySelector("#deck>.d6"), c = d.querySelector(".mat26"), gl = c.getContext("webgl2");
      D26.draw(); gl.finish();
      const w = c.width, h = c.height, px = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      // GL rows are bottom-up; flip to top-down.
      const flip = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) flip.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
      let s = ""; for (let i = 0; i < flip.length; i += 0x8000) s += String.fromCharCode.apply(null, flip.subarray(i, i + 0x8000));
      return { cls: d.className, err: gl.getError(), w, h, dpr: devicePixelRatio, z: document.querySelector("#fit").style.getPropertyValue("--z26"),
        size: [d.offsetWidth, d.offsetHeight], uniforms: gl.__u, raw: btoa(s), png: c.toDataURL().split(",")[1] };
    });
    const raw = Buffer.from(r.raw, "base64");
    fs.writeFileSync(path.join(out, theme + ".rgba.gz"), zlib.gzipSync(raw, { level: 9 }));
    fs.writeFileSync(path.join(out, theme + ".png"), Buffer.from(r.png, "base64"));
    const scene = { theme, source: path.basename(protoFile), browser: result.browser, size: r.size, pixels: [r.w, r.h], dpr: r.dpr * (+r.z || 1),
      uniforms: Object.fromEntries(Object.entries(r.uniforms).sort().map(([k, x]) => [k, x.v])) };
    if (process.env.PARAMS_FROM) scene.params = JSON.parse(fs.readFileSync(path.join(process.env.PARAMS_FROM, theme + ".scene.json"), "utf8")).params;
    fs.writeFileSync(path.join(out, theme + ".scene.json"), JSON.stringify(scene, null, 1) + "\n");
    result.themes[theme] = { cls: r.cls, err: r.err, pixels: [r.w, r.h], dpr: r.dpr, z: r.z, size: r.size, uniforms: Object.keys(r.uniforms).length };
  }
} finally { await b.close(); }
console.log(JSON.stringify(result));

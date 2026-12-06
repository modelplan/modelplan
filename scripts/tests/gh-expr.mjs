// SPDX-License-Identifier: MIT
// A small evaluator for the GitHub Actions expression subset the workflow routes use (D575 canaries): literals, context
// paths (missing -> null), !, &&, ||, ==, !=, parentheses, startsWith() and fromJSON(). Semantics follow GitHub's docs:
// && and || return an operand, string comparison and startsWith are case-insensitive, a type mismatch compares as numbers.
// It is a test helper only; it never decides a route at run time.

function tokenize(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "'") {
      let s = "";
      for (i++; ; i++) {
        if (i >= src.length) throw new Error("unterminated string");
        if (src[i] === "'" && src[i + 1] === "'") { s += "'"; i++; continue; }
        if (src[i] === "'") { i++; break; }
        s += src[i];
      }
      out.push({ t: "str", v: s });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (["&&", "||", "==", "!="].includes(two)) { out.push({ t: "op", v: two }); i += 2; continue; }
    if ("!().,[]".includes(c)) { out.push({ t: "op", v: c }); i++; continue; }
    const num = /^-?\d+(\.\d+)?/.exec(src.slice(i));
    if (num && !/[A-Za-z_]/.test(src[i])) { out.push({ t: "num", v: Number(num[0]) }); i += num[0].length; continue; }
    const id = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(src.slice(i));
    if (!id) throw new Error(`unexpected character ${c} at ${i}`);
    out.push({ t: "id", v: id[0] });
    i += id[0].length;
  }
  return out;
}

const truthy = (v) => !(v === false || v === null || v === undefined || v === "" || v === 0 || Number.isNaN(v));
const toNum = (v) => (v === null || v === undefined ? 0 : typeof v === "boolean" ? Number(v) : typeof v === "string" ? (v.trim() === "" ? 0 : Number(v)) : typeof v === "number" ? v : NaN);
function equal(a, b) {
  a = a ?? null; b = b ?? null;
  if (typeof a === "string" && typeof b === "string") return a.toLowerCase() === b.toLowerCase();
  if (a === null && b === null) return true;
  if (typeof a === typeof b && typeof a !== "object") return a === b;
  if ((typeof a === "object" && a !== null) || (typeof b === "object" && b !== null)) return a === b;
  return toNum(a) === toNum(b);
}
const str = (v) => (v === null || v === undefined ? "" : String(v));
const FUNCS = {
  startswith: (a, b) => str(a).toLowerCase().startsWith(str(b).toLowerCase()),
  endswith: (a, b) => str(a).toLowerCase().endsWith(str(b).toLowerCase()),
  contains: (a, b) => (Array.isArray(a) ? a.some((x) => equal(x, b)) : str(a).toLowerCase().includes(str(b).toLowerCase())),
  fromjson: (s) => JSON.parse(str(s)),
  format: (f, ...a) => str(f).replace(/\{(\d+)\}/g, (_, i) => str(a[Number(i)])),
};

export function evaluate(src, ctx) {
  const toks = tokenize(src);
  // Status functions read the results of ctx.needs (the job's direct dependencies).
  const results = () => Object.values(ctx.needs ?? {}).map((n) => n?.result);
  let p = 0;
  const peek = (v) => toks[p] && toks[p].t === "op" && toks[p].v === v;
  const eat = (v) => { if (!peek(v)) throw new Error(`expected ${v} at token ${p}`); p++; };
  const or = () => { let v = and(); while (peek("||")) { p++; const r = and(); v = truthy(v) ? v : r; } return v; };
  const and = () => { let v = cmp(); while (peek("&&")) { p++; const r = cmp(); v = truthy(v) ? r : v; } return v; };
  const cmp = () => {
    let v = unary();
    while (peek("==") || peek("!=")) { const op = toks[p++].v; const r = unary(); v = op === "==" ? equal(v, r) : !equal(v, r); }
    return v;
  };
  const unary = () => (peek("!") ? (p++, !truthy(unary())) : primary());
  const primary = () => {
    const t = toks[p++];
    if (!t) throw new Error("unexpected end");
    if (t.t === "str" || t.t === "num") return t.v;
    if (t.t === "op" && t.v === "(") { const v = or(); eat(")"); return v; }
    if (t.t !== "id") throw new Error(`unexpected ${t.v}`);
    if (t.v === "true") return true;
    if (t.v === "false") return false;
    if (t.v === "null") return null;
    if (peek("(")) {
      p++;
      const args = [];
      if (!peek(")")) { args.push(or()); while (peek(",")) { p++; args.push(or()); } }
      eat(")");
      const status = { success: () => results().every((r) => r === "success"), failure: () => results().some((r) => r === "failure"),
        cancelled: () => false, always: () => true }[t.v.toLowerCase()];
      if (status) return status();
      const f = FUNCS[t.v.toLowerCase()];
      if (!f) throw new Error(`unknown function ${t.v}`);
      return f(...args);
    }
    let v = ctx[t.v] ?? null;
    for (;;) {
      if (peek(".")) { p++; const k = toks[p++]; v = v === null || typeof v !== "object" ? null : (v[k.v] ?? null); continue; }
      if (peek("[")) { p++; const k = or(); eat("]"); v = v === null || typeof v !== "object" ? null : (v[k] ?? null); continue; }
      return v;
    }
  };
  const v = or();
  if (p !== toks.length) throw new Error(`trailing tokens at ${p}`);
  return v;
}

// The value of a "runs-on: ${{ ... }}" line.
export function evaluateRoute(line, ctx) {
  const m = /^\s*runs-on: \$\{\{ (.*) \}\}\s*$/.exec(line);
  if (!m) throw new Error("not a runs-on expression line");
  return evaluate(m[1], ctx);
}

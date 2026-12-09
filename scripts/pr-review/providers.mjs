// SPDX-License-Identifier: MIT
// Model providers for the Sol workflow reviewer (pr-review-sol.yml, D352). Each provider is { name, review(input) }
// and resolves to { text, usage: { input, cached, output } } or throws a ProviderError. kind "quota" means the account
// cannot pay for the call (insufficient_quota, billing hard limit, or 429 that outlasted every retry); only that kind
// moves on to the other provider. OpenAI: the Responses API called directly (the owner's API credit covers direct
// Responses calls, not the codex CLI). GLM: Zhipu GLM-5.4 through its OpenAI-compatible chat endpoint. Which goes
// first is vars.REVIEW_PROVIDER_MODE (providerOrder).
export class ProviderError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}
// OpenAI: insufficient_quota and the billing limits. Zhipu (string codes): 1113 balance or resource package exhausted,
// 1304 daily call limit, 1308 usage limit reached, 1310 weekly/monthly limit.
const QUOTA_CODES = new Set(["insufficient_quota", "billing_hard_limit_reached", "billing_hard_limit", "billing_not_active", "credit_balance_exhausted", "credit_balance_too_low", "insufficient_credits", "insufficient_balance", "quota_exceeded", "1113", "1304", "1308", "1310"]);
export const isQuotaCode = (code) => QUOTA_CODES.has(String(code ?? ""));
// A credit, billing or quota failure by any signal: a known code, HTTP 402 (payment required), or a message that names
// the credit balance or quota (an unlisted code must not leave a PR unreviewed while the other provider can answer).
const QUOTA_MESSAGE = /credit balance|insufficient (credit|fund|balance|quota)|exceeded your current quota|billing (hard )?limit|out of credits?|balance (is )?(too low|exhausted)/i;
export const isQuotaFailure = ({ status, code, message } = {}) => isQuotaCode(code) || Number(status) === 402 || QUOTA_MESSAGE.test(String(message ?? ""));

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// D492: each request (headers and body) waits at most REQUEST_TIMEOUT_MS. A timeout or network error is retried once;
// the second one throws kind "timeout", which reviewInOrder treats like quota (the other provider may answer, else the
// head gets the review-waiting note). Before, 6 attempts x 180 s plus the back-off held a run for 20 minutes.
export const REQUEST_TIMEOUT_MS = 360000;
export const NETWORK_RETRIES = 1;
// The bounded policy is the GLM provider's (bounded: true): a network error, timeout or body failure may happen at most
// twice (the second is kind "timeout"); 429/5xx keep the shared 6-attempt budget. Others keep the old one: 180 s per
// attempt, up to 5 retries with growing back-off, a final network failure of kind "other".
// One JSON request with retries for 5xx and 429 and for network errors. A quota code ends it at once; a 429 that survives
// every retry (about two minutes with the default waits) is a sustained 429 and counts as quota. A body that is cut
// off or aborted after the headers is a network error like a failed connect; only unparsable JSON becomes null.
async function requestJson(fetchImpl, url, init, { retries = 5, waitMs = 8000, label, timeoutMs, bounded = false }) {
  const tmo = timeoutMs ?? (bounded ? REQUEST_TIMEOUT_MS : 180000);
  let netFails = 0;   // the bounded policy allows a network failure at most twice; every request still counts in the one shared budget
  for (let attempt = 0; ; attempt++) {
    let r, j;
    try {
      r = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(tmo) });
      j = await r.json().catch((e) => { if (e instanceof SyntaxError) return null; throw e; });
    } catch (e) {
      netFails++;
      if (attempt < retries && (!bounded || netFails <= NETWORK_RETRIES)) { await sleep(waitMs * (attempt + 1)); continue; }
      if (bounded) throw new ProviderError("timeout", `${label}: network error (${e.name}); ${label === "glm" ? "GLM" : label} timed out twice`);
      throw new ProviderError("other", `${label}: network error (${e.name})`);
    }
    const code = j?.error?.code ?? j?.error?.type ?? "";
    if (r.ok) return j;
    if (isQuotaFailure({ status: r.status, code, message: j?.error?.message })) throw new ProviderError("quota", `${label}: HTTP ${r.status} ${code}`);
    if ((r.status === 429 || r.status >= 500) && attempt < retries) { await sleep(waitMs * (attempt + 1)); continue; }
    // Only the status and the error code are reported; error bodies never echo the key, but nothing else is needed.
    const err = new ProviderError(r.status === 429 ? "quota" : "other", `${label}: HTTP ${r.status} ${code}${r.status === 429 ? " (sustained)" : ""}`);
    err.status = r.status;
    throw err;
  }
}

export function openaiProvider({ key, model, effort, url = "https://api.openai.com/v1/responses", fetchImpl = fetch, pollMs = 15000, deadlineMs = 1800000, waitMs, timeoutMs }) {
  if (!key) throw new ProviderError("config", "OPENAI_API_KEY is not set");
  const init = (method, body) => ({ method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const opts = { label: "openai", ...(waitMs !== undefined ? { waitMs } : {}), ...(timeoutMs !== undefined ? { timeoutMs } : {}) };
  return {
    name: "openai",
    model,
    async review(input, { instructions } = {}) {
      const start = Date.now();
      // Background mode: a medium-effort review can think for longer than an HTTP response may stay open.
      let res = await requestJson(fetchImpl, url, init("POST", { model, reasoning: { effort }, ...(instructions ? { instructions } : {}), input, background: true, store: true, max_output_tokens: 64000 }), opts);
      while (["queued", "in_progress"].includes(res?.status)) {
        if (Date.now() - start > deadlineMs) {
          await requestJson(fetchImpl, `${url}/${encodeURIComponent(res.id)}/cancel`, init("POST"), { ...opts, retries: 0 }).catch(() => {});
          throw new ProviderError("other", "openai: timed out");
        }
        await sleep(pollMs);
        res = await requestJson(fetchImpl, `${url}/${encodeURIComponent(res.id)}`, init("GET"), opts);
      }
      if (res?.status !== "completed") {
        const code = res?.error?.code ?? "";
        throw new ProviderError(isQuotaFailure({ code, message: res?.error?.message }) ? "quota" : "other", `openai: response ${res?.status ?? "missing"} ${code || res?.incomplete_details?.reason || ""}`.trim());
      }
      const text = (res.output ?? []).filter((o) => o.type === "message").flatMap((o) => o.content ?? []).filter((c) => c.type === "output_text").map((c) => c.text).join("");
      const u = res.usage ?? {};
      return { text, usage: { input: u.input_tokens ?? 0, cached: u.input_tokens_details?.cached_tokens ?? 0, output: u.output_tokens ?? 0 } };
    },
  };
}

// GLM-5.4, the full model (not a flash variant), through the OpenAI-compatible chat completions endpoint. Spelled as
// ZCode spells it in its requests to the same coding plans: the server answers a 5.3 request with "glm-5.3" whatever
// case was sent, and a 5.4 request with the case as sent, so this is the only spelling seen accepted for 5.4. The
// comments the review posts name this model through glmName() (sol.mjs); nothing else states the version.
export const GLM_MODEL = "GLM-5.4";
// The model GLM falls back to when the endpoint refuses GLM_MODEL (unsupported or unauthorized: a non-quota error that
// would otherwise end the run before the GPT fallback). The verdict says so and names glm-5.3, never GLM-5.4.
export const GLM_FALLBACK_MODEL = "glm-5.3";
const REFUSED_STATUS = new Set([400, 401, 403, 404]);
// What the verdict may call the model: the model the response reports, only when it is a plain model id (letters,
// digits, dot, dash, underscore, at most 40 characters). Anything else (a non-string, empty or free-text value) is
// never echoed: it becomes the controlled label "unknown (requested X)". The reported id is the requested one only when
// it equals it (case aside); a different id, a suffixed variant such as glm-5.4-flash included, is recorded as reported.
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
export function attributeModel(requested, reported) {
  const rep = typeof reported === "string" ? reported.trim() : "";
  if (!MODEL_ID.test(rep)) return { model: `unknown (requested ${requested})`, note: `${requested} requested, the response model is ${rep ? "invalid" : "missing"}` };
  if (rep.toLowerCase() === String(requested).toLowerCase()) return { model: rep };
  return { model: rep, note: `${requested} requested, answered by ${rep}` };
}
export function glmProvider({ key, baseUrl, model = GLM_MODEL, fallbackModel = GLM_FALLBACK_MODEL, fetchImpl = fetch, waitMs, timeoutMs }) {
  if (!key || !baseUrl) throw new ProviderError("config", "GLM_API_KEY or GLM_BASE_URL is not set");
  if (/flash/i.test(model)) throw new ProviderError("config", "the GLM fallback uses the full model, not flash");
  const url = `${String(baseUrl).replace(/\/+$/, "")}/chat/completions`;
  const call = (m, input, instructions) => requestJson(fetchImpl, url, {
    method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ model: m, messages: [...(instructions ? [{ role: "system", content: instructions }] : []), { role: "user", content: input }], stream: false, max_tokens: 32000 }),
  }, { label: "glm", bounded: true, ...(waitMs !== undefined ? { waitMs } : {}), ...(timeoutMs !== undefined ? { timeoutMs } : {}) });
  return {
    name: "glm",
    model,
    async review(input, { instructions } = {}) {
      let asked = model, j, refused = "";
      try { j = await call(model, input, instructions); }
      catch (e) {
        if (!(e instanceof ProviderError) || e.kind !== "other" || !REFUSED_STATUS.has(e.status) || !fallbackModel || fallbackModel.toLowerCase() === model.toLowerCase()) throw e;
        refused = `${model} refused (HTTP ${Number(e.status) || "?"}), fell back to ${fallbackModel}`;
        asked = fallbackModel;
        j = await call(fallbackModel, input, instructions);
      }
      const u = j?.usage ?? {};
      const { model: answered, note } = attributeModel(asked, j?.model);
      return {
        text: j?.choices?.[0]?.message?.content ?? "", model: answered,
        ...(refused || note ? { note: [refused, note].filter(Boolean).join("; ") } : {}),
        usage: { input: u.prompt_tokens ?? 0, cached: u.prompt_tokens_details?.cached_tokens ?? 0, output: u.completion_tokens ?? 0 },
      };
    },
  };
}

// vars.REVIEW_PROVIDER_MODE: "gpt-first" (default), "glm-first", or "schedule": GPT during the Zhipu peak
// (06:00-10:00 UTC, Monday to Friday) and GLM otherwise. allowed: the providers whose verdict counts here (decideSol).
// The other provider is the quota fallback unless vars.PR_REVIEW_GLM_FALLBACK is "off".
export const PROVIDER_MODES = Object.freeze(["gpt-first", "glm-first", "schedule"]);
export function isZhipuPeak(date) {
  const day = date.getUTCDay(), h = date.getUTCHours();
  return day >= 1 && day <= 5 && h >= 6 && h < 10;
}
export function providerOrder({ mode, now = new Date(), allowed = ["openai", "glm"], fallback = true }) {
  const m = PROVIDER_MODES.includes(mode) ? mode : "gpt-first";
  const glmFirst = m === "glm-first" || (m === "schedule" && !isZhipuPeak(now));
  const order = (glmFirst ? ["glm", "openai"] : ["openai", "glm"]).filter((p) => allowed.includes(p));
  return fallback ? order : order.slice(0, 1);
}
// vars.PR_REVIEW_GLM_FALLBACK: "off" turns the fallback off entirely; anything else (unset included) leaves it on.
export const fallbackEnabled = (v) => String(v ?? "").trim().toLowerCase() !== "off";

// order: provider names; build(name): the provider (built lazily, so missing credentials of an unused provider do not
// matter). Tries them in order; only a quota error or a second timeout (D492) moves on. Resolves to { provider, model, text, usage, why } or, when
// every provider tried was out of quota, { provider: "waiting", who, why }.
// instructions: optional trusted text sent through the provider's instruction channel (OpenAI `instructions`, a GLM
// system message), never inside input, which is evidence only and stays byte-identical across attempts.
export async function reviewInOrder({ input, instructions, order, build }) {
  const out = [];
  for (const name of order) {
    try {
      const p = build(name);
      const { note, ...r } = await p.review(input, instructions ? { instructions } : undefined);   // r.model, when the provider reports one, replaces the requested p.model
      // why: the quota errors that moved the run on; note: a refusal or a model mismatch, kept apart so the post says which.
      return { provider: p.name, model: p.model, ...(out.length ? { why: out.join("; ") } : {}), ...(note ? { note } : {}), ...r };
    } catch (e) {
      if (!(e instanceof ProviderError) || (e.kind !== "quota" && e.kind !== "timeout")) throw e;
      out.push(e.message);
    }
  }
  return { provider: "waiting", who: order, why: out.join("; ") || "no provider can review this tier" };
}

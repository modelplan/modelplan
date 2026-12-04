// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { client, rateLimitNote } from "../merge-gates/github.mjs";

// WP2: a refused read names the limit it hit, from whitelisted headers only.
test("a 403 read error carries the rate-limit headers and nothing else from the response", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
    status: 403,
    headers: { "x-ratelimit-remaining": "0", "x-ratelimit-used": "5000", "x-ratelimit-resource": "core", "retry-after": "60", "set-cookie": "secret=1" },
  }));
  const gh = client({ token: "t", repo: "o/r" });
  await assert.rejects(gh.get("/pulls/1"), (error) => {
    assert.match(error.message, /^GET \/pulls\/1: HTTP 403 .*API rate limit exceeded/);
    assert.match(error.message, /\[x-ratelimit-remaining=0 x-ratelimit-used=5000 x-ratelimit-resource=core retry-after=60\]$/);
    assert.doesNotMatch(error.message, /secret/);
    return true;
  });
});

test("a refusal without rate-limit headers keeps the old message and a header-less mock still works", async (t) => {
  assert.equal(rateLimitNote(new Headers({ "content-type": "text/plain" })), "");
  assert.equal(rateLimitNote(undefined), "");
  t.mock.method(globalThis, "fetch", async () => ({ ok: false, status: 404, text: async () => "nope" }));
  await assert.rejects(client({ repo: "o/r" }).get("/x"), /^Error: GET \/x: HTTP 404 nope$/);
});

// SPDX-License-Identifier: MIT
// pr-review-sol.yml job "claude-review" (#2802 PR A). The job has no checkout: it runs this file from the bundle that
// claude-prepare built out of main's scripts, so it may import only what the bundle holds (writeBundle, claude.mjs).
//   node claude-call.mjs install   downloads the pinned CLI and checks its digests; runs before any credential is present
//   node claude-call.mjs           asks the model; the only step that sees CLAUDE_CODE_OAUTH_TOKEN
// It writes result.json: { code: "OK", head, model, answer, usage, seconds } or { code, head } with a fixed error code.
// Nothing the CLI prints, no pull request text and no credential reaches the log.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CLAUDE_CLI, CLAUDE_CODES, ProviderError, checkClaudeAnswer, claudeProvider, holdsCredential } from "./providers.mjs";

const bundle = dirname(fileURLToPath(import.meta.url));
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const places = (env) => { const root = join(env.RUNNER_TEMP, "claude"); return { root, cli: join(root, "cli", "package", "claude"), out: join(root, "answer") }; };
const codeOf = (e) => (e instanceof ProviderError && CLAUDE_CODES.includes(e.message) ? e.message : "CLI_FAILED");

export async function install({ env = process.env, pin = CLAUDE_CLI, fetchImpl = fetch } = {}) {
  const { root, cli } = places(env);
  try {
    const r = await fetchImpl(pin.url, { signal: AbortSignal.timeout(300000) });
    if (!r.ok) throw new ProviderError("other", "CLI_DOWNLOAD");
    const tgz = Buffer.from(await r.arrayBuffer());
    if (sha256(tgz) !== pin.tarball) throw new ProviderError("other", "CLI_DIGEST");
    mkdirSync(join(root, "cli"), { recursive: true });
    writeFileSync(join(root, "cli.tgz"), tgz);
    execFileSync("tar", ["-xzf", join(root, "cli.tgz"), "-C", join(root, "cli"), "package/claude"], { stdio: "ignore" });
    rmSync(join(root, "cli.tgz"));
    if (sha256(readFileSync(cli)) !== pin.binary) throw new ProviderError("other", "CLI_DIGEST");
    chmodSync(cli, 0o555);
    console.log("pr-review-claude: CLI digest ok");
    return "OK";
  } catch (e) {
    const code = e instanceof ProviderError ? e.message : "CLI_DOWNLOAD";
    rmSync(join(root, "cli"), { recursive: true, force: true });
    console.log(`pr-review-claude: ${code}`);
    return code;
  }
}

export async function call({ env = process.env, pin = CLAUDE_CLI, dir = bundle, timeoutMs } = {}) {
  const { root, cli, out } = places(env);
  const token = env.CLAUDE_CODE_OAUTH_TOKEN ?? "";
  const start = Date.now();
  let head = "", result, scratch = null;
  try {
    let meta, input;
    try { meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")); input = readFileSync(join(dir, "request.md"), "utf8"); } catch { throw new ProviderError("other", "PACKET_INVALID"); }
    if (!/^[0-9a-f]{40}$/.test(meta.head) || meta.head !== env.HEAD_SHA || !Array.isArray(meta.paths) || !input.trim()) throw new ProviderError("other", "PACKET_INVALID");
    head = meta.head;
    mkdirSync(root, { recursive: true });
    scratch = mkdtempSync(join(root, "run-"));
    const r = await claudeProvider({ token, cli, digest: pin.binary, scratch, timeoutMs }).review(input);
    const checked = checkClaudeAnswer(r.answer, { head, paths: meta.paths });
    if (checked.code !== "OK") throw new ProviderError("other", checked.code);
    result = { code: "OK", head, model: r.model, seconds: Math.round((Date.now() - start) / 1000), usage: r.usage, answer: checked.answer };
    if (holdsCredential(JSON.stringify(result), token)) throw new ProviderError("other", "CREDENTIAL_IN_ANSWER");
  } catch (e) { result = { code: codeOf(e), head }; }
  finally { if (scratch) rmSync(scratch, { recursive: true, force: true }); }
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "result.json"), JSON.stringify(result));
  console.log(`pr-review-claude: ${result.code}`);
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === "install") await install();   // a failure shows again as CLI_DIGEST in the call, which writes the result
  else await call();
}

// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync, deflateSync, inflateSync } from "node:zlib";

const script = new URL("../te-native-frames.mjs", import.meta.url);

function chunks(theme, width, height, pixels, compress = deflateRawSync) {
  const encoded = compress(pixels).toString("base64");
  const split = Math.floor(encoded.length / 2);
  return [encoded.slice(0, split), encoded.slice(split)].map((part, i) =>
    `mac test 2026-01-01T00:00:00Z TESHELL-RAW ${theme} ${width}x${height} ${i}/2 ${part}`);
}

function assertPng(file, width, height, pixels) {
  const png = readFileSync(file);
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  const types = [];
  const compressed = [];
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    assert.equal(png.readUInt32BE(offset + 8 + length), crc32(png.subarray(offset + 4, offset + 8 + length)));
    types.push(type);
    if (type === "IHDR") {
      assert.equal(data.readUInt32BE(0), width);
      assert.equal(data.readUInt32BE(4), height);
      assert.deepEqual([...data.subarray(8)], [8, 6, 0, 0, 0]);
    }
    if (type === "sRGB") assert.deepEqual([...data], [0]);
    if (type === "IDAT") compressed.push(data);
    offset += length + 12;
  }
  assert.deepEqual(types, ["IHDR", "sRGB", "IDAT", "IEND"]);
  const rows = inflateSync(Buffer.concat(compressed));
  const stride = width * 4;
  assert.equal(rows.length, height * (stride + 1));
  for (let y = 0; y < height; y++) {
    assert.equal(rows[y * (stride + 1)], 0);
    assert.deepEqual(rows.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), pixels.subarray(y * stride, (y + 1) * stride));
  }
}

test("decodes interleaved native frames and skips malformed and incomplete dumps", () => {
  const dir = mkdtempSync(join(tmpdir(), "te-native-frames-"));
  try {
    const log = join(dir, "synthetic.log");
    const out = join(dir, "output");
    const silver = Buffer.from(Array.from({ length: 64 }, (_, i) => i % 4 === 3 ? 255 : i));
    const black = Buffer.from(Array.from({ length: 16 }, () => [64, 32, 0, 128]).flat());
    const blackStraight = Buffer.from(Array.from({ length: 16 }, () => [128, 64, 0, 128]).flat());
    const a = chunks("silver", 4, 4, silver);
    const b = chunks("black", 4, 4, black, deflateSync);
    const small = chunks("silver", 1, 1, Buffer.from([0, 0, 0, 0]));
    const truncated = chunks("black", 2, 2, Buffer.alloc(16));
    const malformed = chunks("silver", 2, 2, Buffer.alloc(16));
    writeFileSync(log, ["unrelated output", a[1], b[0], "TESHELL-RAW silver 2x2 0/2 !invalid!", malformed[1],
      small[0], truncated[0], a[0], b[1], small[1]].join("\r\n"));
    const result = spawnSync(process.execPath, [script.pathname, log, out], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readdirSync(out).sort(), ["black-4x4.png", "silver-1x1.png", "silver-4x4.png"]);
    assertPng(join(out, "silver-4x4.png"), 4, 4, silver);
    assertPng(join(out, "black-4x4.png"), 4, 4, blackStraight);
    assertPng(join(out, "silver-1x1.png"), 1, 1, Buffer.alloc(4));
    for (const file of readdirSync(out)) assert.ok(result.stdout.includes(file));
    assert.match(result.stderr, /malformed/i);
    assert.match(result.stderr, /incomplete.*black.*2x2/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

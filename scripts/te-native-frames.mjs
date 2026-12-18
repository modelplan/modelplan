#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Usage: node scripts/te-native-frames.mjs <run-id | log-file> <output-dir>
// TEShellRenderTests.testD822 emits zero-based chunks of a base64-encoded, premultiplied RGBA frame.
import { execFileSync } from "node:child_process";
import { constants as bufferConstants } from "node:buffer";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { constants, crc32, deflateSync, inflateRawSync, inflateSync } from "node:zlib";

function pngChunk(type, data) {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, "ascii");
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

function png(width, height, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6; // RGBA
  const stride = width * 4;
  const rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    // PNG uses straight alpha. Native Metal pixels are premultiplied.
    const row = y * (stride + 1) + 1; // filter byte = 0
    for (let x = 0; x < stride; x += 4) {
      const offset = y * stride + x;
      const alpha = rgba[offset + 3];
      for (let c = 0; c < 3; c++) {
        rows[row + x + c] = alpha ? Math.min(255, Math.round(rgba[offset + c] * 255 / alpha)) : 0;
      }
      rows[row + x + 3] = alpha;
    }
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    pngChunk("IHDR", header),
    pngChunk("sRGB", Buffer.from([0])),
    pngChunk("IDAT", deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function decode(frame) {
  const encoded = [...frame.chunks.keys()].sort((a, b) => a - b).map(i => frame.chunks.get(i)).join("");
  const compressed = Buffer.from(encoded, "base64");
  if (compressed.toString("base64") !== encoded) throw new Error("invalid base64");
  const expected = frame.width * frame.height * 4;
  const options = { maxOutputLength: expected };
  // NSData .zlib emits raw DEFLATE and can omit the final empty block (see tools/compare.mjs).
  // Also accept a standard zlib envelope, including its checksum.
  const wrapped = (compressed[0] & 15) === 8 && (compressed[0] >> 4) <= 7 &&
    ((compressed[0] << 8) | compressed[1]) % 31 === 0;
  const rgba = wrapped ? inflateSync(compressed, options) :
    inflateRawSync(compressed, { ...options, finishFlush: constants.Z_SYNC_FLUSH });
  if (rgba.length !== expected) throw new Error(`expected ${expected} RGBA bytes, got ${rgba.length}`);
  return png(frame.width, frame.height, rgba);
}

function extract(log, out) {
  const frames = new Map();
  for (const [index, line] of log.split(/\r?\n/).entries()) {
    const marker = line.indexOf("TESHELL-RAW ");
    if (marker < 0) continue;
    const raw = line.slice(marker).trimEnd();
    const match = /^TESHELL-RAW (\w+) (\d+)x(\d+) (\d+)\/(\d+) ([A-Za-z0-9+/=]+)$/.exec(raw);
    const identity = /^TESHELL-RAW (\w+) (\d+)x(\d+) /.exec(raw);
    if (!identity) {
      console.error(`Malformed TESHELL-RAW line ${index + 1}`);
      continue;
    }
    const [, theme, w, h] = identity;
    const width = Number(w), height = Number(h);
    const name = `${theme}-${width}x${height}`;
    if (!frames.has(name)) frames.set(name, { width, height, chunks: new Map(), invalid: false });
    const frame = frames.get(name);
    const i = Number(match?.[4]), n = Number(match?.[5]);
    const part = match?.[6];
    if (!match || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
        width > 0x7fffffff || height > 0x7fffffff || (width * 4 + 1) * height > bufferConstants.MAX_LENGTH ||
        !Number.isSafeInteger(i) || !Number.isSafeInteger(n) || i < 0 || i >= n ||
        (frame.total !== undefined && frame.total !== n) || (frame.chunks.has(i) && frame.chunks.get(i) !== part)) {
      console.error(`Malformed TESHELL-RAW line ${index + 1} (${name})`);
      frame.invalid = true;
      continue;
    }
    frame.total = n;
    frame.chunks.set(i, part);
  }

  mkdirSync(out, { recursive: true });
  for (const [name, frame] of frames) {
    if (frame.invalid) continue;
    if (frame.chunks.size !== frame.total) {
      console.error(`Incomplete frame ${name}: ${frame.chunks.size}/${frame.total} chunks`);
      continue;
    }
    let image;
    try {
      image = decode(frame);
    } catch (error) {
      console.error(`Malformed frame ${name}: ${error.message}`);
      continue;
    }
    const file = join(out, `${name}.png`);
    writeFileSync(file, image);
    console.log(`Wrote ${file}`);
  }
  if (frames.size === 0) console.error("No TESHELL-RAW frames found");
}

const [input, out, ...extra] = process.argv.slice(2);
if (!input || !out || extra.length) {
  console.error("Usage: node scripts/te-native-frames.mjs <run-id | log-file> <output-dir>");
  process.exitCode = 1;
} else {
  try {
    const log = /^\d+$/.test(input) && !existsSync(input)
      ? execFileSync("gh", ["run", "view", input, "--log"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
      : readFileSync(input, "utf8");
    extract(log, out);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

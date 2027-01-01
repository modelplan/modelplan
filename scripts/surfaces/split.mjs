// SPDX-License-Identifier: MIT
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const old = "schema/app-cli/surfaces/scenes.json";
const directory = old.slice(0, -5);
const { scenes, ...shared } = JSON.parse(readFileSync(old, "utf8"));
const files = new Map();
function add(name, value) {
  const file = name + ".json";
  if (!/^[a-zA-Z0-9_-]+$/.test(name) || files.has(file)) throw new Error(file);
  files.set(file, JSON.stringify(value, null, 2).replace(/[<>&\u2028\u2029]/g,
    c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")) + "\n");
}
for (const [name, value] of Object.entries(shared)) add(name, value);
for (const scene of scenes) add(scene.name, scene);

mkdirSync(directory, { recursive: true });
for (const [file, data] of files) writeFileSync(join(directory, file), data);
unlinkSync(old);

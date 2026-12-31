// SPDX-License-Identifier: MIT
// Read the JSON lines of the gate logs on stdin, starting at the rollout time.
import { createInterface } from "node:readline";
import { summarizePictures } from "./design-pictures.mjs";

const start = Date.parse(process.argv[2]);
if (!Number.isFinite(start)) throw new Error("Supply the UTC start of the two-week report");
const records = [];
for await (const line of createInterface({ input: process.stdin })) {
  const index = line.indexOf('{"designPictures":');
  if (index < 0) continue;
  const { designPictures } = JSON.parse(line.slice(index));
  records.push(designPictures);
}
console.log(JSON.stringify(summarizePictures(records, start), null, 2));

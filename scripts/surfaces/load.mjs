// SPDX-License-Identifier: MIT
import { readdirSync, readFileSync } from "node:fs";

const directory = new URL("../../schema/app-cli/surfaces/scenes/", import.meta.url);
const shared = new Set(["glanceExpiry", "glanceExpiryPictures", "hoverCards", "noticeScenes", "now", "timeZone", "version", "walletExpiry"]);

export function loadScenes() {
  const fixture = { scenes: [] };
  // Consumers select by name or check every scene independently.
  for (const file of readdirSync(directory).sort()) {
    const name = file.slice(0, -5);
    const value = JSON.parse(readFileSync(new URL(file, directory), "utf8"));
    if (shared.has(name)) fixture[name] = value;
    else {
      if (value.name + ".json" !== file) throw new Error(file);
      fixture.scenes.push(value);
    }
  }
  return fixture;
}

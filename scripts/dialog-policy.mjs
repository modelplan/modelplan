// SPDX-License-Identifier: MIT
// #2997: an app-modal alert or panel blocks every ModelPlan window and macOS picks its display. Dialogs go through
// AppDialog (a sheet on the calling window; else on the last-clicked display). check-source-policy.mjs runs this.
export const HELPER = "desktop/native/ModelPlanSettings/Sources/ModelPlanSettings/AppDialog.swift";
const APP = "desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/";
// The helper, and the start and quit questions that have no window to hang from.
export const MODAL_FILES = new Set([HELPER, APP + "LegacyAppNotice.swift", APP + "PreferencesBootstrap.swift", APP + "UncleanQuitMarker.swift"]);

const MODAL = /\b(runModal|runModalSession|beginModalSession)\b/;
// Comments go, line numbers stay. A `//` after a colon is a URL, not a comment.
const strip = (text) => text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " ")).replace(/(^|[^:])\/\/.*$/gm, "$1");

export const modalScanned = (path) => path.endsWith(".swift") && !/(^|\/)(Tests|[A-Za-z]+Tests)\//.test(path);

// files: [[repo path, source]]. One "path:line: code" per refused use.
export const bareModalCalls = (files) => files.flatMap(([path, source]) =>
  !modalScanned(path) || MODAL_FILES.has(path) ? [] : strip(source).split("\n")
    .flatMap((line, i) => MODAL.test(line) ? [`${path}:${i + 1}: ${line.trim()}`] : []));

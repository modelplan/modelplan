// SPDX-License-Identifier: MIT
// Runtime consumers of known product paths. A path can feed several workloads.
// The source prefix, not the PR's label or title, determines what can be skipped.
import { NATIVE_SMOKE } from "./scope-policy.mjs";

const cockpit = [...NATIVE_SMOKE, "native", "perf", "u10-candidate:candidate", "u11-native:native", "macos-distribution:neutral-build"];
const app = [...cockpit, "dock-host-port:contracts", "official-dock:geometry", "u14-macos:macos-skeleton"];
const cli = [...app, "transport", "u14-engine-drive:engine-drive"];

export const FAMILY_PATHS = [
  // ci.yml runs Go tests. Real-binary transport/drive, app smoke, packaged
  // walkthroughs and cockpit measurements also build or run the Go CLI.
  { path: /^(?!.*\.md$)cli\/(cmd|internal)\//, keys: cli },
  { path: /^clients\/swift\//, keys: [...app, "sequences", "transport", "u4-swift-wire:swift-decoder"] },

  // desktop.yml and the trusted native jobs build the web bundle and exercise
  // it through the app. U11 also runs the cockpit package's unit test glob.
  { path: /^desktop\/cockpit\/(?:src\/|generated\/|web\/|public\/|assets\/|shared\/|tools\/|(?:sync-livery\.mjs|internal-visual-boundary\.mjs|tsconfig\.json)$)/, keys: app },
  { path: /^desktop\/tests\/cockpit\/(unit|browser|audit|fidelity|fixtures|testdata)\//, keys: cockpit },
  { path: /^desktop\/tests\/(shared|native)\//, keys: app },
  { path: /^desktop\/shared\//, keys: app },
  { path: /^desktop\/native\/ModelPlan[^/]+\/(?:Sources|Tests|Resources|WebTests|Logic|Native|LogicChecks|InstrumentProof|WindowInputProof|Acceptance|AppCLIContractTests|fidelity|Helper)\//, keys: app },
  { path: /^desktop\/native\/(?:Sources|AppCLIContractTests|AssemblyTests|CommunityHostTests|ContractChecks|ContractV1Checks|FieldProbe|PrimitiveChecks|PrimitiveProbe|RunLoopChecks|ShellChecks|ShellTests|update)\//, keys: app },
  { path: /^desktop\/official-visuals\//, keys: app },
  { path: /^desktop\/third-party\/(?:fonts|dock-resources)\//, keys: [...app, "repo-checks:notices-macos"] },

  // Shared Mac jobs have package-specific suites and evidence readers.
  { path: /^desktop\/native\/verification\/StatusMenu\//, keys: ["verification-pointer-helper:pointer-helper", "native"] },
  { path: /^desktop\/native\/tools\/app-smoke\//, keys: ["desktop:app-smoke", "u10-candidate:candidate", "macos-distribution:neutral-build"] },
  { path: /^desktop\/native\/ModelPlanCredentialAgent\/(?:Sources|Tests)\//, keys: ["u7-credential-agent:fake-contract", "native", "u14-macos:macos-skeleton"] },
  { path: /^desktop\/native\/ModelPlanCredentialAgent\/tools\//, keys: ["u7-helper-producer:universal-helper", "u14-macos:macos-skeleton"] },
  { path: /^(?:scripts\/third-party-notices\.py|cli\/THIRD-PARTY-NOTICES\.md|desktop\/third-party\/(?:NOTICES\.md|notices\.json))$/, keys: ["repo-checks:notices-macos", "u10-candidate:candidate", "macos-distribution:neutral-build"] },
  { path: /^tools\/u14\//, keys: ["u14-engine-drive:engine-drive", "u14-macos:macos-skeleton"] },

  // ci.yml reads plugin metadata and runs Codex and Claude Code tests. The
  // train-mac Claude suite uses the same Claude Code test tree.
  { path: /^claude-code\/(?:hooks|commands|tests|skills|\.claude-plugin)\//, keys: ["ci:claude-code-macos"] },
  { path: /^\.claude-plugin\/marketplace\.json$/, keys: ["ci:claude-code-macos"] },
  { path: /^(?:codex|skills|reader)\//, keys: ["u10-candidate:candidate"] },
  { path: /^data\/(?:calibration\/|real-api-pricing\/|schemas\/|(?:client-harness-aliases|manifest|model-developers|model-identities|plan-reader-aliases|vendor-effort-defaults)\.json$)/, keys: cli },
];

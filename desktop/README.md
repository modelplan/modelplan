# ModelPlan desktop

**Status: beta.** The app is a native Swift macOS app (source in [`native/`](native/README.md)) for macOS 15 or later on Apple silicon. The published Mac beta is signed with a Developer ID Application certificate and notarized by Apple. By default, ModelPlan checks the beta update feed automatically and offers available updates. You choose whether to install each update. The bundled CLI updates with the app. See [the beta install guide](../docs/install-beta.md) or the download page at <https://modelplan.ai/download>.

The native macOS ModelPlan app lives in `native/` (Swift) and shows the cockpit page built from `cockpit/`. Engine and wire contracts are in `../schema/app-cli` and `../clients/swift`.

D682 (2026-12-10) retired the earlier Tauri menu bar app (`app/`, `src-tauri/`, its browser dev server and its Rust CI jobs). `package.json` stays only as the app version source read by `tools/u10/package_candidate.py`.

```
cockpit/           the cockpit web page, its build (node cockpit/build.mjs [--official]) and tests' fixtures
native/            the Swift app, its packaging, verification and CI tools
official-visuals/  the official appearance (reserved license, not MIT)
third-party/       approved fonts and third-party notices
shared/            tokens shared by the page and the native app
tests/             cockpit page tests, shared contract fixtures
```

## Licence and trademarks

The code here is MIT, like the rest of this repository, except `official-visuals/`, which is under the [ModelPlan Official Visuals License 1.0](official-visuals/LICENSE.md). "ModelPlan", the ModelPlan logo and the app icon are trademarks of the ModelPlan project. Forks must use their own name and icon.

The community build is the complete MIT edition, with neutral styling and a generic mark; it never reads `official-visuals/`. The official edition is built from the same checkout with `npm run build:official --prefix desktop/cockpit`. The official visuals are not part of this repository's MIT grant: you may read them and build the official app for your own use, but forks and redistributed builds must ship the community edition. See [source policy](../docs/source-policy.md) and [licensing map](../LICENSING.md).

## Plugin installation from Settings

After the App obtains one confirmation, Settings can call `modelplan plugin install claude-code|codex [--json]`. The CLI runs the documented marketplace/install commands when the host CLI is on PATH; otherwise it returns those commands and the documentation link. It inherits the App-supplied environment, including proxy settings. `--offline` returns a plan without executing the host. Wiring this command to the Settings button is an App integration task.

App 取得一次确认后，Settings 可调用 `modelplan plugin install claude-code|codex [--json]`。宿主 CLI 在 PATH 中时运行文档中的安装命令，否则返回命令和文档链接。继承 App 传入的环境和代理；`--offline` 只返回计划，不执行宿主。Settings 按钮接线由 App 集成完成。

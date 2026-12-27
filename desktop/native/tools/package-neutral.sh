#!/bin/bash
# SPDX-License-Identifier: MIT
set -euo pipefail
repo_root=$(cd "$(dirname "$0")/../../.." && pwd)
native_root="$repo_root/desktop/native"
app_package="$native_root/ModelPlanAppIntegration"
archive_dir=${1:?Pass directory with pinned official CLI archives and checksums.txt}
output_dir=${2:?Pass a new local output directory}
identity_mode=release
configuration=release
# Owner D39/D-E: only owner test builds open the cockpit entry; release packages keep it closed (preflight PF-08)
# until the owner accepts the cockpit. D770 (owner, 12-13): the owner is the only beta user, so the official BETA
# channel package (--beta-cockpit: official edition, updater on, MODELPLAN_UPDATE_CHANNEL=beta, release identity) opens
# it too, so a beta copy updates straight to the TE cockpit. A stable package keeps it closed (developer_id.py,
# update_feed.py and update_publish.py refuse a stable build with the entry open).
cockpit_entry=false
beta_cockpit=false
# D665: --owner-test-parts compiles the cockpit pin in but keeps the entry closed and the page beside the app
# (owner_test_parts.py assembles the owner test app in the protected sign job; it is never an Actions artifact).
cockpit_pins=false
owner_test_parts=false
owner_test_plist=''
widget_plist=''
app_entitlements=()
tuning_check=()
# D57/D321: one app, named ModelPlan. A build from source defaults to the neutral edition; only the
# project's own release and test-build flows set MODELPLAN_EDITION=official to include the official
# visuals (reserved licence, own use only; see the official visuals LICENSE.md).
edition=${MODELPLAN_EDITION:-neutral}
case "$edition" in
    neutral|official) ;;
    *) echo 'MODELPLAN_EDITION must be neutral (default) or official' >&2; exit 1 ;;
esac
# D531: the Sparkle updater is opt-in (MODELPLAN_SPARKLE=1, update release workflow only). Off, the package is
# exactly the D5 build: no Sparkle, no feed, no key. On, it needs the approved feed URL and the committed EdDSA
# public key; the private key never reaches packaging.
updater=${MODELPLAN_SPARKLE:-0}
update_plist=''
case "$updater" in
    0) ;;
    1)
        update_feed=${MODELPLAN_UPDATE_FEED_URL:?MODELPLAN_SPARKLE=1 needs MODELPLAN_UPDATE_FEED_URL}
        if [[ ! "$update_feed" =~ ^https://[A-Za-z0-9.-]+(/[A-Za-z0-9._/-]*)?$ ]]; then echo 'Update feed must be a plain HTTPS URL' >&2; exit 1; fi
        update_key_file="$native_root/update/sparkle-public-key.txt"
        if [ ! -f "$update_key_file" ] || [ -L "$update_key_file" ]; then echo 'Missing committed Sparkle public key' >&2; exit 1; fi
        update_key=$(tr -d '[:space:]' < "$update_key_file")
        # #1393 P1-1: the channel a copy reads until its user picks one; a beta build keeps beta testers on the beta feed.
        update_channel=${MODELPLAN_UPDATE_CHANNEL:?MODELPLAN_SPARKLE=1 needs MODELPLAN_UPDATE_CHANNEL (beta or stable)}
        case "$update_channel" in beta|stable) ;; *) echo 'MODELPLAN_UPDATE_CHANNEL must be beta or stable' >&2; exit 1 ;; esac
        if [[ ! "$update_key" =~ ^[A-Za-z0-9+/]{43}=$ ]]; then echo 'Sparkle public key must be a 32-byte base64 EdDSA key' >&2; exit 1; fi
        # Offer, never install silently; no system profile. Scheduled checks need no Sparkle prompt: the
        # General > "Check for updates automatically" toggle is the user's choice (Pulse/CodexBar pattern).
        update_plist="<key>SUFeedURL</key><string>$update_feed</string>
<key>SUPublicEDKey</key><string>$update_key</string>
<key>SUEnableAutomaticChecks</key><true/>
<key>ModelPlanUpdateChannel</key><string>$update_channel</string>
"
        ;;
    *) echo 'MODELPLAN_SPARKLE must be 0 (default) or 1' >&2; exit 1 ;;
esac
# A release build names its version; every other build keeps the fixed development identity.
app_version=${MODELPLAN_APP_VERSION:-0.1.0}
app_build=${MODELPLAN_APP_BUILD:-1}
if [[ ! "$app_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-(beta|rc)\.[0-9]+)?$ ]] || [[ ! "$app_build" =~ ^[1-9][0-9]{0,8}$ ]]; then
    echo 'MODELPLAN_APP_VERSION must be x.y.z (optionally -beta.N/-rc.N) and MODELPLAN_APP_BUILD a positive integer' >&2; exit 1
fi
# U7 consumes an independently approved prebuilt artifact; packaging never builds/signs it.
credential_artifact=${MODELPLAN_CREDENTIAL_AGENT_ARTIFACT:?Pass the approved prebuilt universal helper directory}
credential_sha=${MODELPLAN_CREDENTIAL_AGENT_SHA256:?Pass its independently approved SHA-256}
credential_tools="$native_root/ModelPlanCredentialAgent/tools"
# Reject missing or mismatched pins before starting either App compilation.
if [[ ! "$credential_sha" =~ ^[0-9a-f]{64}$ ]]; then echo 'Invalid credential helper pin' >&2; exit 1; fi
if [ ! -d "$credential_artifact" ] || [ -L "$credential_artifact" ] || \
   [ ! -f "$credential_artifact/credential-agent.json" ] || [ -L "$credential_artifact/credential-agent.json" ] || \
   [ ! -f "$credential_artifact/modelplan-credential-agent" ] || [ -L "$credential_artifact/modelplan-credential-agent" ]; then
    echo 'Missing or linked credential helper artifact/pin' >&2; exit 1
fi
credential_actual=$(shasum -a 256 "$credential_artifact/modelplan-credential-agent" | awk '{print $1}')
if [ "$credential_actual" != "$credential_sha" ]; then echo 'Credential helper pin mismatch' >&2; exit 1; fi
case "${3:-}" in
    '') ;;
    --unverified) identity_mode=unverified ;;
    --e2e-journey) identity_mode=unverified; configuration=debug ;;
    --owner-test|--debug-tuning|--widget-test) identity_mode=unverified; cockpit_entry=true; cockpit_pins=true
        owner_test_plist='<key>ModelPlanOwnerTestBuild</key><true/>'$'\n'
        if [ "$3" = --widget-test ]; then
            if [[ ! "${MACOS_TEAM_ID:-}" =~ ^[A-Z0-9]{10}$ ]]; then
                echo '--widget-test needs the Developer ID team identifier in MACOS_TEAM_ID' >&2
                exit 1
            fi
            widget_group="$MACOS_TEAM_ID.ai.modelplan.app.widget"
            widget_plist="<key>ModelPlanWidgetGroup</key><string>$widget_group</string>
<key>CFBundleURLTypes</key><array><dict>
<key>CFBundleURLName</key><string>ai.modelplan.app.widget</string>
<key>CFBundleURLSchemes</key><array><string>modelplan-widget</string></array>
</dict></array>"
        fi
        if [ "$3" = --debug-tuning ]; then
            if [ "$edition" != official ] || [ "$updater" != 0 ]; then
                echo '--debug-tuning needs MODELPLAN_EDITION=official and MODELPLAN_SPARKLE=0' >&2
                exit 1
            fi
            configuration=debug
            tuning_check=(--expect-debug-feel-tuning)
        fi ;;
    --owner-test-parts) identity_mode=unverified; cockpit_pins=true; owner_test_parts=true ;;
    --beta-cockpit) cockpit_entry=true; cockpit_pins=true; beta_cockpit=true ;;
    *) echo 'Optional third argument must be --unverified, --e2e-journey, --owner-test, --widget-test, --debug-tuning, --owner-test-parts or --beta-cockpit' >&2; exit 1 ;;
esac
if [ "$#" -gt 3 ]; then echo 'Too many packaging arguments' >&2; exit 1; fi
if [ "$beta_cockpit" = true ]; then
    # D770: the open entry is scoped to the official beta channel package; never a stable, neutral or updater-less one.
    if [ "$edition" != official ] || [ "$updater" != 1 ] || [ "${update_channel:-}" != beta ]; then
        echo '--beta-cockpit needs MODELPLAN_EDITION=official, MODELPLAN_SPARKLE=1 and MODELPLAN_UPDATE_CHANNEL=beta (D770)' >&2; exit 1
    fi
fi
if [ -e "$output_dir" ]; then echo 'Output directory already exists; refusing overwrite' >&2; exit 1; fi
public_source=$(git -C "$repo_root" rev-parse HEAD)
if [ -n "$(git -C "$repo_root" status --porcelain)" ]; then echo "Source tree must be clean" >&2; exit 1; fi
cockpit_edition=community
if [ "$edition" = official ]; then cockpit_edition=official; fi
if [ "$cockpit_pins" = true ]; then
    # The canonical cockpit editions; their native admission pins are generated from these exact bytes
    # (never committed) into a gitignored Swift file that the App build below compiles in.
    npm ci --prefix "$repo_root/desktop/cockpit" --ignore-scripts
    npm run build --prefix "$repo_root/desktop/cockpit"
    npm run build:official --prefix "$repo_root/desktop/cockpit"
    python3 "$native_root/ModelPlanCockpitWeb/check-bundle-pins.py" --repo "$repo_root" --write
else
    # No cockpit page in this package, so no pins: never compile in a stale generated file from an earlier build.
    rm -f "$native_root/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/CockpitBundlePins.generated.swift"
fi
mkdir -p "$output_dir"
archive_dir=$(cd "$archive_dir" && pwd)
output_dir=$(cd "$output_dir" && pwd)
export CLANG_MODULE_CACHE_PATH="$output_dir/module-cache"
export SWIFTPM_MODULECACHE_OVERRIDE="$output_dir/module-cache"
# Both pinned CLI inputs still feed the existing consent-identity receipt; only arm64 is built and bundled.
for architecture in arm64 x86_64; do
    if [ "$architecture" = arm64 ]; then
    if [ "$configuration" = debug ]; then
        debug_defines=()
        if [ "$3" = --e2e-journey ]; then debug_defines=(-Xswiftc -DMODELPLAN_E2E_JOURNEY); fi
        swift build --package-path "$app_package" --scratch-path "$output_dir/build-$architecture" \
            --cache-path "$output_dir/spm-cache" --disable-sandbox --configuration debug \
            --triple "$architecture-apple-macosx14.0" --jobs 2 --product ModelPlanCommunityApp \
            ${debug_defines[@]+"${debug_defines[@]}"}
    else
    swift build --package-path "$app_package" --scratch-path "$output_dir/build-$architecture" \
        --cache-path "$output_dir/spm-cache" --disable-sandbox --configuration release \
        --triple "$architecture-apple-macosx14.0" --jobs 2 --product ModelPlanCommunityApp
    fi
    fi
    archive_arch=$architecture
    if [ "$architecture" = x86_64 ]; then archive_arch=amd64; fi
    archive="modelplan_darwin_$archive_arch.tar.gz"
    expected=$(awk -v archive="$archive" '$2 == archive {print $1}' "$archive_dir/checksums.txt")
    actual=$(shasum -a 256 "$archive_dir/$archive" | awk '{print $1}')
    if [ -z "$expected" ] || [ "$actual" != "$expected" ]; then echo 'Official CLI checksum mismatch' >&2; exit 1; fi
    mkdir "$output_dir/cli-$architecture"
    tar -xzf "$archive_dir/$archive" -C "$output_dir/cli-$architecture"
done
# Newer toolchains lay products out differently (build-arm64/out/Products/Release/ instead of
# build-arm64/arm64-apple-macosx/release/), so ask SwiftPM where this build put them instead of guessing.
bin_path=$(swift build --package-path "$app_package" --scratch-path "$output_dir/build-arm64" \
    --cache-path "$output_dir/spm-cache" --disable-sandbox --configuration "$configuration" \
    --triple arm64-apple-macosx14.0 --show-bin-path)
if [ -z "$bin_path" ] || [ ! -d "$bin_path" ] || [ ! -f "$bin_path/ModelPlanCommunityApp" ]; then
    echo "SwiftPM bin path '$bin_path' is not a directory holding ModelPlanCommunityApp" >&2; exit 1
fi
app="$output_dir/ModelPlan.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Helpers" "$app/Contents/Resources"
if [ "$cockpit_entry" = true ]; then
    cp -R "$repo_root/desktop/cockpit/.tmp/$cockpit_edition" "$app/Contents/Resources/Cockpit"
    cockpit_stage=owner-test
    if [ "$beta_cockpit" = true ]; then cockpit_stage=beta; fi
    printf '{"edition": "%s", "stage": "%s"}\n' "$cockpit_edition" "$cockpit_stage" > "$app/Contents/Resources/build-edition.json"
fi
# The native factory uses the reserved-licence outline tray template from this SwiftPM resource bundle.
cp -R "$bin_path/ModelPlanAppIntegration_ModelPlanAppIntegration.bundle" "$app/Contents/Resources/"
# D57/D321: the reserved Dock artwork (T2 skin, flames) and the reserved menu-bar template ship only in the
# official edition; a neutral app renders the plain community Dock and a system status symbol instead.
if [ "$edition" = official ]; then
    cp -R "$bin_path/ModelPlanOfficialDock_ModelPlanOfficialDock.bundle" "$app/Contents/Resources/"
    cp -R "$bin_path/ModelPlanTEShellVisuals_ModelPlanTEShellVisuals.bundle" "$app/Contents/Resources/"
    cp -R "$bin_path/ModelPlanTEMarks_ModelPlanTEMarks.bundle" "$app/Contents/Resources/"
else
    find "$app/Contents/Resources/ModelPlanAppIntegration_ModelPlanAppIntegration.bundle" -type f \
        \( -name tray.png -o -name 'tray@2x.png' -o -name NOTICE.md \) -delete
fi
cp -R "$bin_path/ModelPlanDockResources_ModelPlanDockResources.bundle" "$app/Contents/Resources/"
# #3274: the window layouts (MIT) place the Settings window's navigation in both editions; only the official one has
# the reserved artwork that draws on them.
cp -R "$bin_path/ModelPlanTEWindowLayout_ModelPlanTEWindowLayout.bundle" "$app/Contents/Resources/"
# The Z.ai mark is authorized for beta use only; neutral distribution excludes it.
mark_bundle="$app/Contents/Resources/ModelPlanDockResources_ModelPlanDockResources.bundle"
mark_path=$(find "$mark_bundle" -type f -name zai-white.svg -print)
if [ -z "$mark_path" ] || [ "$(printf '%s\n' "$mark_path" | wc -l | tr -d ' ')" != 1 ]; then
    echo 'Expected exactly one beta-only Z.ai mark in the Dock resources bundle' >&2; exit 1
fi
rm -- "$mark_path"
# Only the official edition carries the official app icon; a neutral build shows the system's generic app icon.
icon_plist=''
if [ "$edition" = official ]; then
    cp "$repo_root/desktop/official-visuals/icons/AppIcon.icns" "$app/Contents/Resources/AppIcon.icns"
    mkdir -p "$app/Contents/Resources/TE"
    for size in 16 32; do
        cp "$repo_root/desktop/official-visuals/te/menubar-mark-v2-$size.png" "$app/Contents/Resources/TE/"
    done
    icon_plist='<key>CFBundleIconFile</key><string>AppIcon</string>'$'\n'
fi
if [ "$edition" = official ]; then
    display_en='ModelPlan'; display_zh='ModelPlan'
    copyright_en='MIT software; official visuals under a separate reserved licence. Apple silicon only.'
    copyright_zh='MIT 开源软件；官方视觉另有保留许可。仅支持苹果芯片。'
else
    display_en='ModelPlan (self-built)'; display_zh='ModelPlan（自编译）'
    copyright_en='MIT software, built from source; some drawing code has a separate reserved licence. Apple silicon only.'
    copyright_zh='MIT 开源软件，从源码自行编译；部分绘制代码另有保留许可。仅支持苹果芯片。'
fi
# The SwiftPM product keeps its internal name; the bundled executable is the app's name.
cp "$bin_path/ModelPlanCommunityApp" "$app/Contents/MacOS/ModelPlan"
if [ "$updater" = 1 ]; then
    # SwiftPM copies the binary framework next to the product; the app needs it in Contents/Frameworks.
    sparkle_framework="$bin_path/Sparkle.framework"
    if [ ! -d "$sparkle_framework" ] || [ -L "$sparkle_framework" ]; then echo 'Sparkle.framework missing from the updater build' >&2; exit 1; fi
    mkdir -p "$app/Contents/Frameworks"
    # Apple silicon only, like every other bundled executable (ditto thins universal slices).
    ditto --arch arm64 "$sparkle_framework" "$app/Contents/Frameworks/Sparkle.framework"
    # The XPC services exist for sandboxed apps; ModelPlan is not sandboxed, so they are removed (Sparkle docs).
    rm -rf "$app/Contents/Frameworks/Sparkle.framework/Versions/B/XPCServices" "$app/Contents/Frameworks/Sparkle.framework/XPCServices"
    install_name_tool -add_rpath "@executable_path/../Frameworks" "$app/Contents/MacOS/ModelPlan"
fi
cp "$output_dir/cli-arm64/modelplan_darwin_arm64/modelplan" "$app/Contents/Helpers/modelplan"
if [ "$cockpit_entry" = true ]; then
    # The App admits exactly the page it ships: Resources/Cockpit is the built edition and its pin is in the executable.
    python3 "$native_root/ModelPlanCockpitWeb/check-bundle-pins.py" --repo "$repo_root" --app "$app"
fi
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleDevelopmentRegion</key><string>en</string>
<key>CFBundleLocalizations</key><array><string>en</string><string>zh-Hans</string></array>
<key>CFBundleName</key><string>ModelPlan</string>
<key>CFBundleDisplayName</key><string>$display_en</string>
<key>CFBundleIdentifier</key><string>ai.modelplan.app</string>
<key>CFBundleExecutable</key><string>ModelPlan</string>
$icon_plist<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$app_version</string>
<key>CFBundleVersion</key><string>$app_build</string>
<key>LSMinimumSystemVersion</key><string>15.0</string>
<key>LSUIElement</key><true/>
<key>ModelPlanCockpitEntryEnabled</key><$cockpit_entry/>
<key>ModelPlanEdition</key><string>$edition</string>
$widget_plist$owner_test_plist$update_plist<key>NSHighResolutionCapable</key><true/>
<key>NSHumanReadableCopyright</key><string>$copyright_en</string>
</dict></plist>
PLIST
# SET-9-38: user-visible Info.plist text (app name, copyright) in both declared localizations.
mkdir -p "$app/Contents/Resources/en.lproj" "$app/Contents/Resources/zh-Hans.lproj"
cat > "$app/Contents/Resources/en.lproj/InfoPlist.strings" <<STRINGS
"CFBundleDisplayName" = "$display_en";
"NSHumanReadableCopyright" = "$copyright_en";
STRINGS
cat > "$app/Contents/Resources/zh-Hans.lproj/InfoPlist.strings" <<STRINGS
"CFBundleDisplayName" = "$display_zh";
"NSHumanReadableCopyright" = "$copyright_zh";
STRINGS
cp "$repo_root/LICENSE" "$app/Contents/Resources/LICENSE.txt"
# Every edition links the reserved Dock drawing code, so every bundle carries the reserved licence and
# About lists it first. Only the official edition also carries the reserved artwork files.
cp "$repo_root/desktop/official-visuals/LICENSE.md" "$app/Contents/Resources/VISUAL-LICENSE.md"
cp "$repo_root/THIRD-PARTY-TRADEMARKS.md" "$app/Contents/Resources/THIRD-PARTY-TRADEMARKS.md"
cp "$output_dir/cli-arm64/modelplan_darwin_arm64/THIRD-PARTY-NOTICES.md" "$app/Contents/Resources/CLI-THIRD-PARTY-NOTICES.md"
python3 "$credential_tools/embed_fixed_helper.py" --artifact "$credential_artifact" \
    --expected-sha256 "$credential_sha" --universal "$app"
if [ -n "$widget_plist" ]; then
    widget="$app/Contents/PlugIns/ModelPlanWidget.appex"
    mkdir -p "$widget/Contents/MacOS"
    xcrun swiftc -parse-as-library -application-extension -O -target arm64-apple-macosx14.0 \
        "$native_root/ModelPlanDock/Logic/SystemWidget.swift" "$native_root/ModelPlanSystemWidget/ModelPlanWidget.swift" \
        -o "$widget/Contents/MacOS/ModelPlanWidget"
    cat > "$widget/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>ModelPlanWidget</string>
<key>CFBundleDisplayName</key><string>ModelPlan</string>
<key>CFBundleIdentifier</key><string>ai.modelplan.app.widget</string>
<key>CFBundleExecutable</key><string>ModelPlanWidget</string>
<key>CFBundlePackageType</key><string>XPC!</string>
<key>CFBundleShortVersionString</key><string>$app_version</string>
<key>CFBundleVersion</key><string>$app_build</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>ModelPlanWidgetGroup</key><string>$widget_group</string>
<key>NSExtension</key><dict>
<key>NSExtensionPointIdentifier</key><string>com.apple.widgetkit-extension</string>
</dict></dict></plist>
PLIST
    # developer_id.py re-signs nested .appex bundles before the app, preserving entitlements.
    for target in app widget; do
        sandbox=''
        if [ "$target" = widget ]; then sandbox='<key>com.apple.security.app-sandbox</key><true/>'; fi
        cat > "$output_dir/$target.entitlements" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
$sandbox
<key>com.apple.security.application-groups</key><array><string>$widget_group</string></array>
</dict></plist>
PLIST
    done
    app_entitlements=(--entitlements "$output_dir/app.entitlements")
    codesign --force --sign - --options runtime --entitlements "$output_dir/widget.entitlements" "$widget"
fi
# Refuse malformed, Intel or universal executables before sealing the app.
for executable in "$app/Contents/MacOS/ModelPlan" "$app/Contents/Helpers/modelplan"; do
    architecture=$(xcrun lipo -archs "$executable")
    if [ "$architecture" != arm64 ]; then echo 'Bundled executable must contain exactly arm64' >&2; exit 1; fi
done
# The bundle is one app named ModelPlan and carries exactly its edition's artwork (no reserved art when neutral).
python3 "$native_root/tools/distribution/check_release_names.py" --app "$app" --edition "$edition"
update_check=()
if [ "$updater" = 1 ]; then update_check=(--update-feed-url "$update_feed" --update-public-key-file "$update_key_file"); fi
python3 "$native_root/tools/distribution/check_app_architectures.py" --app "$app" \
    --main "$app/Contents/MacOS/ModelPlan" --approved-helper-sha256 "$credential_sha" ${update_check[@]+"${update_check[@]}"} ${tuning_check[@]+"${tuning_check[@]}"}
if [ "$updater" = 1 ]; then
    # Inside out: Sparkle's nested helper app and Autoupdate before the framework, the framework before the app.
    sparkle_root="$app/Contents/Frameworks/Sparkle.framework/Versions/B"
    codesign --force --sign - --options runtime "$sparkle_root/Autoupdate"
    codesign --force --sign - --options runtime "$sparkle_root/Updater.app"
    codesign --force --sign - --options runtime "$app/Contents/Frameworks/Sparkle.framework"
fi
codesign --force --sign - --options runtime "$app/Contents/Helpers/modelplan"
shasum -a 256 "$app/Contents/Helpers/modelplan" | awk '{print $1}' > "$app/Contents/Resources/modelplan.sha256"
python3 "$native_root/tools/write-consent-bundle-identity.py" --mode "$identity_mode" --app "$app" --public-source "$public_source" \
    --arm64-input "$output_dir/cli-arm64/modelplan_darwin_arm64/modelplan" \
    --x86-64-input "$output_dir/cli-x86_64/modelplan_darwin_amd64/modelplan"
codesign --force --sign - --options runtime ${app_entitlements[@]+"${app_entitlements[@]}"} "$app"
codesign --verify --deep --strict "$app"
python3 "$credential_tools/check_embedded_agent.py" --pin "$credential_artifact/credential-agent.json" \
    --expected-sha256 "$credential_sha" --single "$app"
if [ "$owner_test_parts" = true ]; then
    # The page the executable is pinned to, beside the closed app (never inside it).
    mkdir "$output_dir/Cockpit"
    cp -R "$repo_root/desktop/cockpit/.tmp/$cockpit_edition" "$output_dir/Cockpit/$cockpit_edition"
fi
printf '%s\n' "$app"

# Install the ModelPlan Mac beta

[简体中文](mac-beta-install.zh-CN.md)

Follow the [Mac beta installation guide](install-beta.md) for downloads, first launch, updates, data and uninstall instructions.

Report problems using the [Mac beta feedback form](https://github.com/modelplan/modelplan/issues/new?template=beta-feedback.yml). Issues are public; review diagnostics before sharing and do not include tokens, account emails or raw provider responses.

## Feedback and unexpected quits

"Send Feedback…" (the menu bar menu, and Settings > About > Send feedback) asks you to confirm, then opens your browser at an empty new public issue form in this repository and copies redacted diagnostics (app, CLI and macOS versions, enabled readers, error codes) to your clipboard for you to paste. The link itself carries none of them, and no paths, account ids, e-mail addresses or logs are included. The app sends nothing itself: publishing the issue is a separate step you choose. After an unexpected quit the app asks once and also offers "Export Diagnostics…", which only saves a file on your Mac (also in Settings > About); drag that file into the issue yourself if you want.

If ModelPlan did not quit normally last time, it asks once on the next launch whether to send feedback. It keeps one small marker file in its Application Support folder to know this; the file holds only the launch time and the boot time, and is replaced at every launch, so one crash asks at most once. Rebooting or shutting down is not treated as a crash.

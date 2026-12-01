# Install the ModelPlan Mac beta

[简体中文](mac-beta-install.zh-CN.md)

Follow the [Mac beta installation guide](install-beta.md) for downloads, first launch, updates, data and uninstall instructions.

Report problems using the [Mac beta feedback form](https://github.com/modelplan/modelplan/issues/new?template=beta-feedback.yml). Issues are public; review diagnostics before sharing and do not include tokens, account emails or raw provider responses.

## Feedback and unexpected quits

"Send Feedback…" (the menu bar menu, and Settings > About > Send feedback) opens your browser at a new public issue in this repository, prefilled with the same fields as Copy diagnostics: app, CLI and macOS versions, enabled readers and error codes. No paths, account ids, e-mail addresses or logs are included. The app sends nothing itself: you read the issue in the browser and choose whether to submit it. To add more detail, export a diagnostics zip (Settings > Diagnostics > Export diagnostics), review it, and drag it into the issue yourself.

If ModelPlan did not quit normally last time, it asks once on the next launch whether to send feedback. It keeps one small marker file in its Application Support folder to know this; the file holds only the launch time and the boot time, and is replaced at every launch, so one crash asks at most once. Rebooting or shutting down is not treated as a crash.

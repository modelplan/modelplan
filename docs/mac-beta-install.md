# Install the ModelPlan Mac beta

[简体中文](mac-beta-install.zh-CN.md)

Follow the [Mac beta installation guide](install-beta.md) for downloads, first launch, updates, data and uninstall instructions.

Report problems using the [Mac beta feedback form](https://github.com/modelplan/modelplan/issues/new?template=beta-feedback.yml). Issues are public; review diagnostics before sharing and do not include tokens, account emails or raw provider responses.

## Feedback and unexpected quits

"Send Feedback…" in the menu bar or Settings > Diagnostics shows the text for a new public issue, including app, CLI and macOS versions, enabled readers and error codes. The form excludes paths, account IDs, email addresses and logs. Cancel sends nothing. Open Form opens the prefilled form in your browser. GitHub receives those fields when the page loads. You decide whether to publish. After an unexpected quit the app also offers a local export. Settings > Diagnostics > Export Diagnostics Bundle… saves the file on your Mac. Review it before attaching it yourself.

If ModelPlan did not quit normally last time, it asks once on the next launch whether to send feedback. It keeps one small marker file in its Application Support folder to know this; the file holds only the launch time and the boot time, and is replaced at every launch, so one crash asks at most once. Rebooting or shutting down is not treated as a crash.

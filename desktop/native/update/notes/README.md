Release notes for each update, one file per language: `<version>.en.md` and `<version>.zh.md`.
They become the text in Sparkle's update window (inline in the feed, never a remote page) and the GitHub
release body. Plain sentences; one bold lead-in per item is fine; no HTML.

Publishing checklist (paste into the GitHub release body under the notes; manual for now, CR-1796701374):

- [ ] the release run id recorded (the approval is that run's artifact, never this release body; R1393-5)
- [ ] `build-receipt.json`: notarized, stapled, Developer ID Application, ai.modelplan.app, this version and build
- [ ] published on GitHub as a prerelease, not as latest; `releases/latest` is still a CLI version
- [ ] update rehearsal to this run passed (#4346)
- [ ] `update_publish.py check-upload --run-id <id>` passed right before the upload (the run's own bytes,
      no newer live feed replaced, beta never in `appcast.xml`)
- [ ] zip name not yet in the bucket; zip uploaded first; public zip digest matches
- [ ] only the feed file(s) check-upload listed uploaded, last; public digests match after up to 5 minutes
- [ ] `update_publish.py publication` shows every step of this build as `done`

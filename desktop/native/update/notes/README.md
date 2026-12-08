Release notes for each update, one file per language: `<version>.en.md` and `<version>.zh.md`.
They become the text in Sparkle's update window (inline in the feed, never a remote page) and the GitHub
release body. Plain sentences; one bold lead-in per item is fine; no HTML.

Publishing checklist (paste into the GitHub release body under the notes; manual for now, CR-1796701374):

- [ ] `shasum -a 256 -c SHA256SUMS`: both lines OK
- [ ] `build-receipt.json`: notarized, stapled, Developer ID Application, ai.modelplan.app, this version and build,
      `archiveSHA256` equals the zip digest
- [ ] zip name not yet in the bucket; zip uploaded first; public zip digest matches
- [ ] `appcast.xml` uploaded last; public appcast digest matches after up to 5 minutes
- [ ] draft release published

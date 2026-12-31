Release notes for each update, one file per language: `<version>.en.md` and `<version>.zh.md`.
They become the text in Sparkle's update window (inline in the feed, never a remote page) and the GitHub
release body. Plain sentences; one bold lead-in per item is fine; no HTML.

For each human PR, use the release notes lines in the [PR template](../../../../.github/PULL_REQUEST_TEMPLATE.md).
Give one plain sentence per language for a visible change. For an internal change, state
`Release notes: no visible change`. Reviewers check the claim and both sentences against the diff.
The shared PR body check refuses missing, conflicting or malformed declarations only when
`RELEASE_NOTES_MODE=on`. Set that environment variable locally to rehearse with
`node scripts/check-pr-body.mjs --body-file .pr-body.md --offline`.

Fetch current main and run `node scripts/draft-app-notes.mjs 1.0.0-beta.6` from the repository root
with Node 24 and curl. It reads public GitHub data and matches each first-parent merge on
`origin/main` to the merged PR since the latest published Mac release, including betas.
It prints PRs needing manual review and writes paired paragraphs in merge order. Missing merge
evidence, an existing file or an empty draft stops the command. Check the text and fill gaps
before approval. PR bodies can change after merge. The draft uses their current text.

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

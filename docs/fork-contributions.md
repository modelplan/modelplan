# Contributions from a fork

How a maintainer reviews a pull request from a fork and takes its commits in. What the contributor is told is in [CONTRIBUTING.md](../CONTRIBUTING.md#your-first-change-from-a-fork). Example: #3459 landed as #4144.

`modelplan-gates` admits a pull request only when the trusted account (`TRUSTED` in `scripts/merge-gates/rules.mjs`) opened it from a branch of this repository; the one exception is the data-sync bot's. No label or comment changes this, so the fork's pull request is never merged itself.

## Review

1. Answer on the fork's pull request: who reviews it, that the red `modelplan-gates` status is not about their code, and that an accepted change lands through your pull request.
2. Read the diff before you approve held check runs, above all `.github/`, `scripts/`, build files and tests: approving runs the fork's code. So does running its tests or preflight on your own machine.
3. Make sure the issue passes the check: open, in an open milestone other than "Later", with a "Done when", and no open blocker. The pull request you open is asked again.
4. Review the fork's head and note its commit. The review workflow requests no review for a fork; comment `@codex review` there to get one. Findings go to the contributor on their pull request.

## Take over

Bring the commits over as new commits on current `main`. Never push, merge or branch from the fork's own commits: the gate compares the commits of open pull requests, and yours is refused as `undeclared dependency #<n>` while the fork's is open. A cherry-pick makes new commits and keeps the author and the author date.

```sh
n=<number of the fork's pull request>
git fetch origin main
git fetch origin "+refs/pull/$n/head:refs/remotes/origin/pr-$n"
git rev-parse "origin/pr-$n"   # the head you reviewed
merged=$(git merge-tree --write-tree origin/main "origin/pr-$n")   # Git 2.38 or later; fails on a conflict
git switch -c "takeover/$n" origin/main
git cherry-pick -x $(git rev-list --topo-order --reverse --no-merges "origin/main..origin/pr-$n")
```

- A cherry-pick can conflict although `merge-tree` is clean: it leaves out the fork's merges of `main`, and the conflict may have been resolved in one. If no later commit of the fork touches the file, take it from the merged tree with `git checkout $merged -- <path>`, then `git cherry-pick --continue`. Otherwise resolve it by hand.
- If `merge-tree` fails, ask the contributor to update their branch, or resolve the conflicts yourself and say so in the pull request body.

Then compare, before you add anything of your own:

```sh
git diff --stat $merged HEAD                          # prints nothing
git log --format='%h %an <%ae> %aI' origin/main..HEAD  # the contributor's name, address and author dates
```

What `main` needs beyond the fork's change goes in a commit of your own, after theirs.

## Open the pull request

- Name the issue with `Closes #<issue>` or `Part of #<issue>, left: ...`. Mention the fork's pull request only as `Refs #<n>`: after `Closes`, `Fixes` or `Part of`, the check reads the number as an issue and fails.
- Start from the contributor's body, but the gate has never checked it. Run `node scripts/check-pr-body.mjs --body-file <file>` and `node scripts/preflight.mjs`, and add what they ask for. For #3459 that was a `Ported from:` line for a reader file the second commit changed, and a `Visual-change:` line for a change under `schema/app-cli/`.
- Before you mark it ready, check that the fork's head is still the commit you reviewed.
- From here it is an ordinary pull request.

## After the merge

- Check the author on `main`: `git fetch origin main && git log origin/main --author='<contributor address>'`.
- GitHub leaves the fork's pull request open, because its own commits are not on `main`. Thank the contributor, link the pull request that carried the change, and close theirs.

# The engine owns each tool's displayed row

Status: accepted by the owner on 2026-10-29. The design (`schema/app-cli/rows-design.md` v4) was reviewed in four rounds. Amended on 2026-12-22 for #2672: the do-not-read list.

## Context

The app rebuilt "one row per tool" from `accounts`, `sources`, `connections`, `subscriptions` and consent. It did this in four surfaces, with four tool-id canonicalisers, five title tables and several state and reason tables. Rows vanished, ages were lost, and new CLI reason codes went unmapped.

## Decision

- The engine computes one `Row` per tool: membership, a total classifier, closed reason codes, next-step actions, per-account value state, clock fields and privacy-safe ids.
- The app renders rows. It applies only presentation preferences and the clock rules the row carries. Go never reads app preferences.
- One exception to "Go never reads app preferences", for privacy (#2672): the app tells the engine which subscriptions are hidden, so that the engine does not read them.
  - The app sends a do-not-read list of member ids with the handshake, before the first automatic read, and again on each change. Go opens no settings file, and it never stores the list: it ends with the session.
  - The read scheduler holds the list and hands it to the readers it starts, which check it too. The list never filters, reorders or changes a row.
  - An engine that never received a list reads everything.
  - The list holds back scheduled reads and every refresh that names no subscription. An explicit action of the user on one subscription may still read it. Local usage logs are not affected, and consent stays as it is.
  - A tool with one login is not read at all while its known account is hidden. Whose login it is can only be learned by reading, so a newly signed-in account appears after the hidden subscription is shown again. A tool with separate profiles skips only the hidden ones.
  - The engine recognises a hidden account by the accounts in its rows. When a tool's rows name no account (a first read, a sign-in change the engine can see locally, consent granted again, a failed reading that aged out), one read may find out whose login it is. That read only identifies: for a hidden account it sends no usage request and stores no usage, and nothing is shown but the local reference the app already knows the account by. The snapshots keep that reference, and those of Codex, Z.ai and the shared native reader also mark the entry `withheld: true`. The next read is then withheld.
  - No tool needs its usage request to learn the account:

    | Tool | How the account is known | Sent for a hidden account |
    | --- | --- | --- |
    | Codex, saved sign-in | The sign-in file | Nothing |
    | Codex, app-server | `account/read`, asked before the usage | Only `account/read`, to the local Codex process |
    | Claude Code | The profile request, or the last verified reading | At most the profile request |
    | Gemini CLI | The sign-in file and the project request | At most the token refresh and the project request |
    | Cursor, Grok Build, Kimi Code | The sign-in file | Nothing |
    | ZCode sign-in | The sign-in files (and their Keychain key) | Nothing |
    | GLM, MiniMax, DeepSeek, OpenCode Go keys | The key's local reference | Nothing |
    | Kiro, Copilot, Antigravity | They name no account; the tool has one fixed member id | Nothing; the tool is not started |

  - A login that names no account cannot be matched to a hidden one, with or without its usage. It is read, and shown as an unverified account. Codex is the exception: when its app-server cannot say whose account it is and a Codex account is hidden, the usage is not asked for.
- A tool that is missing or retired is classified before `no_reader`.
- Consent is per read scope, not per tool. Consent facts carry their generation, and the app never joins facts and rows from different generations.
- Each account carries a safe `route` code that names its source.
- Empty states are explicit, and each has one owner.
  - The engine emits the full row set, never filtered by app preferences, with the engine states `readers_off`, `pending`, `no_consent` and empty.
  - The app applies hidden rows and order. When every row is hidden, it shows its own "all hidden" state, which never goes back into the engine snapshot.
  - The check: after the surface's filter, the shown stable ids equal the expected ids, each once.
- This ADR supersedes `rows-design.md` v4 in its classifier order and its display-only scope.

## Consequences

- Every tool, title, state and reason rule lives in one Go function with table tests and an oracle test written from the design.
- The Dock, the menu bar and Settings cannot disagree, because they read the same rows.
- Generated captures and the e2e job must cover every state in the design, including the owner-shaped cases.

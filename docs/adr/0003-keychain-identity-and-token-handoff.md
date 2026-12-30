# Keychain reads use the app's own stable identity; tokens reach Go in memory only

Status: accepted by the owner on 2026-10-29.

## Context

Claude's login on the owner's Mac exists only in the Keychain. The CLI read it through `/usr/bin/security` with a 2-second background timeout.

- The first prompt timed out, and the timeout was saved as a permanent latch.
- Once a user chooses "Always Allow", the item's access list trusts `/usr/bin/security`, so any local process that runs that tool can read the item.
- `/usr/bin/security` was chosen because ad-hoc test builds change identity on every build, which re-prompts.
- #298 added a foreground read at grant time, but that read bypasses the vendor budget.

## Decision

- **Stable identity.** Test builds are signed with a local self-signed code-signing certificate:
  - the certificate type is Code Signing, and it lives in the build Mac's login keychain;
  - the private key never enters a repository, and the owner keeps a `.p12` backup;
  - the certificate is not set as system-trusted.
- **App read.** The app reads only the fixed item with Security.framework, off the main thread, with a bounded wait. Cancel and deny are normal interactive states and never become a permanent latch.
- **Credential operation.**
  - The server sends `credentials/request` with an operation id, the scope, the consent generation and an `interactive` flag. `interactive` is true only after an explicit Settings action.
  - The app answers with `credentials/result`: an outcome (`ok`, `canceled`, `denied`, `not_found`, `interaction_required`, `timeout`, `error`, and with `credentialRecoveryV1` also `temporarily_unavailable`, #2157), plus the token when the outcome is `ok`.
  - Go rejects a result for an operation it no longer has open.
  - Background operations never prompt.
  - The token appears only in that one field. It never goes through argv, env, logs, diagnostics, errors, the web page or disk, and no refresh token is ever sent.
  - The owner ruled that this in-memory handoff is not "copying credentials".
- **Grant flow.** A Keychain grant triggers one foreground Keychain read. The remote quota request still obeys the shared budget, and the #298 bypass is removed.
- **`/usr/bin/security`** is no longer used for product credentials.

## Consequences

- ModelPlan asks for access under its own identity, so the prompt names ModelPlan.
- Existing access-list entries are not changed. A trust entry the user once gave `/usr/bin/security` stays until the owner removes it by hand.
- A standalone CLI run cannot read a Keychain-only login. It says so with a recovery step, and never falls back to `/usr/bin/security`.
- Rotating the certificate changes the identity, and users re-approve once. Gatekeeper still treats the build as unidentified until Developer ID notarization.
- The test Mac proves the two-build behaviour first, with a synthetic Keychain item and two signed builds of one identity. That is the implementation-ready gate.
- The real-Mac (L3) check then verifies that "Always Allow" survives two consecutive reviewed candidates. It stays pending until the second one.

## Addendum: ModelPlan's own pasted keys (P2-54)

The keys a user pastes for GLM and OpenCode Go were kept by the engine in a 0600 file. The app now keeps them in its own Keychain items.

- **Item.** Generic password, service `ai.modelplan.reader-keys`, the provider id as the account (`<provider id>.replacement` for an item that replaced one under the plain name), the key as the value, no access group, `AfterFirstUnlockThisDeviceOnly`. Only the app touches it, with Security.framework. The region stays in the engine's file, which then holds no key.
- **Stable identity only.** The item's access list is tied to the code signature. The app writes an item, and the engine drops its file copy, only when the running code has a valid signature with a team identifier. An ad-hoc or unsigned build has a new identity on every build and would lose the key after each update, so it keeps the 0600 file for old and new keys. The same check guards reading, removal and looking for an item: in a profile that a signed build migrated, such a build touches no item, keeps the engine's record and says that the signed app keeps the key.
- **Order.** Write the item, read it back, compare, and only then drop the file copy. An unreadable item is not an absent one: the migration stops and the file stays. Every failure is retried at the next launch. A key whose consent scope is denied or has no recorded decision yet also stays in the file: the live scope is checked before the file is opened for the handoff and again when its key is dropped. A newly pasted key may replace an unreadable item. Any replacement is written under the other name and read back before the old item is deleted; an item in use is never written over. A paste allows storing the new key, not reading the one it replaces: that is read, to put it back if the engine refuses the record, only while the live consent allows the key's own scope. Otherwise only its presence is looked at and it counts as unreadable. A removal deletes the item first and the engine's record second.
- **An end in between.** A save can end after the item was written and before the engine recorded it. At launch, and with every status, the app compares its items with the engine's record, by the item's presence only. An item without a record is not used by itself: Settings says that it is there and offers to use it or to remove it. Using it records it for the chosen region, then grants the provider's own scope, then tests it as a saved key, so the key is read and sent only while that scope is allowed. When the grant or the test fails, only the engine's record is dropped and the item is offered again.
- **A lost reply to a replacement.** Each save the engine records gets a count, written in the same file write as the entry (`savedGeneration` in every `readerkey/*` answer). The app notes the count before the replacement in the new item's Keychain comment. When the reply is lost, and again at launch, it compares the two: another count selects the new key, the same count the earlier one. While the engine cannot tell its count, both items stay, neither is read, and the app says that the save is not confirmed. The count says nothing about a key.
- **Live consent.** A read may wait in the app's queue. The delivery fence, the deadline and cancellation are checked there right before and after each item access, so a withdrawn consent stops a queued read. Right before the engine's read of an item the app also asks the engine to confirm the consent, on the queue itself, as for another tool's login: a scope withdrawn by the command line stops the read before any notification arrives. A queued move from the file is bound to its handoff's delivery in the same way, and undoing a refused move reads nothing.
- **Reads.** The engine asks for the key once per read over the credential operation above. The scope is the provider's own `api_key` scope. It needs no separate Keychain choice, neither in the engine nor in the app's engine client, because the item is ModelPlan's own, and no read of it may show a prompt. A denied, missing or interaction-required item is reported as `keychain_not_found`; the next step is to paste the key again.
- **Test button.** Testing a saved key is a use of it: the engine checks the live scope first, then reads its file or asks for the item with the credential operation. With a refused or revoked scope the key is neither read nor sent, and the answer is to allow reading first. A key typed into the field is not a saved key and is tested as typed.
- **Standalone command line.** It cannot read the item. It says that the app keeps the key and names the environment variable to use instead. While the app holds a key, the variable is not used in its place.
- **Linux and Windows** have no Keychain and keep the 0600 file.

The pattern follows CodexBar's `KeychainStringStore` and migrator rule and OpenUsage's `AccountCredentialVault` (both MIT); no code was copied.

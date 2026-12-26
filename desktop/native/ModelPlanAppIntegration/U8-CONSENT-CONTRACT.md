# Shared consent backend for Settings and first run

The normal entry exposes `app.scopeConsentEntry`. It is backed by the existing
EngineClient, accepted EngineStore event fanout and live ConsentGrantFactory.
Do not create a second consent service or restore grants from local reader
booleans. Implemented backend requirements: SET-9-17 and scoped SET-9-20.

## First-run consumer

`FirstRunWindowSurface` opens the one-page first run in its own window (#2976) and falls back to
Settings › Subscriptions in a build without the page. `TEManagedSubscriptions(firstRun: true)`
is its only data and command source, over the same controller as Settings.

1. On a clean profile `FirstRunConsentGate` gives the engine a permission store without a grant
   before the engine starts, so no default-on path is read. Without a confirmed store neither the
   page nor the engine starts, and the menu says that setup did not finish and offers "Try Again…".
   A store that already holds a decision is left as it is.
2. A tool waits while `quotaConsentScope(forTool:)` names a path. That is the one path the page
   discloses, and `allowQuota(forTool:)` grants exactly it. There is no request for all tools.
   A press that the engine refuses, or that is not sent, stays on that tool (`isQuotaNotSaved`)
   and its row says so until the tool is allowed.
   It keeps waiting while another tool's grant is on its way. Only `isQuotaAllowed` is "allowed"; a
   path that is read by default (`quotaDefault`) still offers its consent and says that it is read.
   `firstRunEngine` tells a page without a list whether the engine looks, failed or stopped.
3. Showing the page grants nothing and is saved at once, so a second launch does not show it.
   Closing it retires only its view; accepted facts stay for Settings.

An EngineStore privacy invalidation synchronously clears the accepted facts of both surfaces.
Restoring after a missing saved grant never replays a mutation, assumes an
entitlement, or assumes a Keychain item survived the update.

## Presentation

The scope surface replaces only the legacy `detectedReaders` / `optionalReaders`
consent rows in the normal Settings pane and search. Per-subscription visibility,
alias and read-only data-source rows remain available and searchable (SET-9-16).
The legacy consent table is not a second product permission model.
Copy diagnostics is absent from scope consent; About remains its home. The
controller's allowlisted-copy API remains compatible, with no new clipboard
writer or implicit copy operation.

`ScopeConsentBuildSigning.current` observes the running process with Security's
[`SecCodeCheckValidity`](https://developer.apple.com/documentation/security/seccodecheckvalidity(_:_:_:)).
Only the explicit unsigned result displays “needs a signed build.” A valid ad-hoc
signature counts as signed for this copy; this promises neither Developer ID,
notarization, Keychain persistence nor a reading entitlement. Unknown validation
errors do not become signed/unsigned or permission facts.

## Validation and integration order

`U8ConsentJourney` is shared by XCTest and `Tests/run-u8-consent-journey.py`.
It drives the real normal entry using synthetic external engine facts, opens
no windows, posts no input and starts no engine child. It verifies one shared
backend, explicit first-run selection, browser exclusion, live grant metadata,
no optimistic grant, signed/unsigned guidance, view retirement, privacy clear
and restore without a saved grant. Native Settings tests additionally assert
that the legacy controls are absent; the CLT runner does not claim XCTest.

U6 drive, device runs and final-package/L2/L3 evidence are separate later acceptance work,
not prerequisites to merging this backend. Required CI/reviews still apply.

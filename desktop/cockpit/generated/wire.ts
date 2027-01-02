// SPDX-License-Identifier: MIT
// Generated from schema/app-cli/app-server.json (Go wire DTOs). DO NOT EDIT.
import type { Schema } from '../src/schema.js';

export type WireAccount = {
  readonly "accountLocator": string | null;
  readonly "activity"?: ReadonlyArray<WireAccountActivity>;
  readonly "beta": boolean;
  readonly "credits": WireCredits | null;
  readonly "freshUntil": string | null;
  readonly "kind"?: "subscription" | "api";
  readonly "lastFailure": WireFailure | null;
  readonly "liveSpeed"?: WireLiveSpeed;
  readonly "nextChangeAt"?: string;
  readonly "observedAt": string | null;
  readonly "plan": WirePlan;
  readonly "quotaConclusionPreview"?: ReadonlyArray<WireQuotaConclusionAt>;
  readonly "quotaDisplay"?: ReadonlyArray<WireQuotaDisplay>;
  readonly "refreshNotBefore"?: string | null | null;
  readonly "resetCards"?: WireResetCards;
  readonly "route": "saved_login_api" | "runtime_rpc" | "local_log" | "api_key_api" | "local_sqlite" | "status_line" | "browser_session" | "manual" | "unknown";
  readonly "sourceDetail"?: "cli";
  readonly "subscriptionRef": string | null;
  readonly "today"?: WireAccountToday;
  readonly "valueState": "current" | "retained" | "none";
  readonly "widgetRefill"?: WireWidgetRefill;
  readonly "windows": ReadonlyArray<WireWindow>;
};

export type WireAccountActivity = {
  readonly "bindingVerified": boolean;
  readonly "expiresAt": string;
  readonly "phase": "model" | "tool" | "finished" | "fallback";
  readonly "recordAt": string;
  readonly "sessionRef": string;
  readonly "subagentAt"?: string;
  readonly "subscriptionRef": string;
};

export type WireAccountToday = {
  readonly "bindingBasis": "source-wide-current-binding" | "session-binding";
  readonly "generationTps"?: number;
  readonly "observedOutputTokens"?: number;
  readonly "observedTotalTokens"?: number;
  readonly "runningSessions"?: number;
};

export type WireCockpitAccount = {
  readonly "account": WireAccount;
  readonly "tool": string;
};

export type WireCockpitAlert = {
  readonly "remainingPercent": number;
  readonly "severity": string;
  readonly "source": string;
  readonly "subscriptionRef": string;
  readonly "windowId": string;
};

export type WireCockpitBackgroundReview = {
  readonly "costState": "priced" | "partial" | "unpriced";
  readonly "costUsd": number | null;
  readonly "lastObservedAt": string;
  readonly "model": string | null;
  readonly "modelApprox": boolean;
  readonly "runs": number;
  readonly "share": number;
  readonly "tokens": WireCockpitUsageTokens;
};

export type WireCockpitComparisonModel = {
  readonly "current": WireCockpitCurrentEffort | null;
  readonly "model": string;
  readonly "modelDisplay"?: string;
  readonly "tokens": number;
};

export type WireCockpitComparisonScope = {
  readonly "liveModels"?: ReadonlyArray<WireCockpitComparisonModel>;
  readonly "models": ReadonlyArray<WireCockpitComparisonModel>;
  readonly "otherModels": number;
  readonly "scope": string;
};

export type WireCockpitCost = {
  readonly "basis": string;
  readonly "currency": string;
  readonly "daily": ReadonlyArray<WireCockpitCostBucket>;
  readonly "hourly": ReadonlyArray<WireCockpitCostBucket>;
  readonly "models": WireCockpitCostModels;
  readonly "pricesAsOf": string | null;
  readonly "publicationStale"?: boolean;
};

export type WireCockpitCostBucket = {
  readonly "approximate"?: boolean;
  readonly "at": string;
  readonly "estimatedUsd": number;
  readonly "pricedTokens": number;
  readonly "source": string;
  readonly "unpricedTokens": number;
};

export type WireCockpitCostModels = {
  readonly "recent30d": ReadonlyArray<WireCockpitModelCost>;
  readonly "recent7d": ReadonlyArray<WireCockpitModelCost>;
  readonly "today": ReadonlyArray<WireCockpitModelCost>;
};

export type WireCockpitCredits = {
  readonly "balance": number | null;
  readonly "observedAt": string;
};

export type WireCockpitCurrentEffort = {
  readonly "basis": string;
  readonly "effort": string;
  readonly "observedAt": string;
  readonly "source": string;
};

export type WireCockpitCycle = {
  readonly "hadDrop": boolean;
  readonly "points": number;
  readonly "resetsAt": string;
  readonly "spent": ReadonlyArray<WireCockpitCycleShare>;
  readonly "startedAt": string;
};

export type WireCockpitCycleGroup = {
  readonly "attribution": string;
  readonly "cycles": ReadonlyArray<WireCockpitCycle>;
  readonly "kind": string;
  readonly "pastQuotaWeeks"?: WireCockpitPastQuotaWeeks;
  readonly "subscriptionRef": string;
};

export type WireCockpitCycleShare = {
  readonly "effort": string | null;
  readonly "fast": boolean;
  readonly "model": string | null;
  readonly "points": number;
};

export type WireCockpitData = {
  readonly "calculatedOn"?: string;
  readonly "details"?: WireCockpitDetails | null;
  readonly "history"?: WireCockpitHistory | null;
  readonly "projection": WireRowsProjection;
  readonly "subscriptions": ReadonlyArray<WireCockpitSubscription>;
  readonly "summaryMessage"?: WireDisplayMessage;
};

export type WireCockpitDetails = {
  readonly "alerts": ReadonlyArray<WireCockpitAlert>;
  readonly "effortComparisons"?: WireCockpitEffortComparisons;
  readonly "forecasts"?: ReadonlyArray<WireCockpitForecast>;
  readonly "peaks"?: ReadonlyArray<WireCockpitPeak>;
  readonly "planModels"?: ReadonlyArray<WireCockpitPlanModels>;
  readonly "publication"?: WireCockpitPublication;
  readonly "publicationState"?: "absent" | "stale" | "rejected" | "current";
  readonly "publishedModels"?: ReadonlyArray<WireCockpitPublicationModel>;
  readonly "recentSessions"?: ReadonlyArray<WireCockpitRecentSession>;
  readonly "resetEvents": ReadonlyArray<WireResetEvent>;
  readonly "sessionCoverage": string;
  readonly "sessions": ReadonlyArray<WireCockpitSession>;
  readonly "sources": ReadonlyArray<string>;
  readonly "subscriptions": ReadonlyArray<WireCockpitSubscriptionDetails>;
  readonly "version": number;
};

export type WireCockpitEarlierScore = {
  readonly "ability": number;
  readonly "asOf": string;
  readonly "effort": string | null;
  readonly "version": string;
};

export type WireCockpitEffortComparison = {
  readonly "abilityBaseline": number | null;
  readonly "abilityDelta": number | null;
  readonly "abilityPercent": number | null;
  readonly "abilityRatio"?: number;
  readonly "abilityRelative": number | null;
  readonly "abilityTarget": number | null;
  readonly "costCurrent": number | null;
  readonly "costRatio": number | null;
  readonly "costTarget": number | null;
  readonly "effort": string;
  readonly "speedRatio": number | null;
  readonly "timeCurrent": number | null;
  readonly "timeTarget": number | null;
};

export type WireCockpitEffortComparisons = {
  readonly "fallbackLadders"?: ReadonlyArray<WireCockpitEffortLadder>;
  readonly "hiddenSubscriptions"?: ReadonlyArray<string>;
  readonly "ladders": ReadonlyArray<WireCockpitEffortLadder>;
  readonly "publicationId": string;
  readonly "recent30d": ReadonlyArray<WireCockpitComparisonScope>;
  readonly "recent7d": ReadonlyArray<WireCockpitComparisonScope>;
  readonly "today": ReadonlyArray<WireCockpitComparisonScope>;
  readonly "truncated": boolean;
};

export type WireCockpitEffortLadder = {
  readonly "baseline"?: WireCockpitLadderBaseline;
  readonly "current": string;
  readonly "efforts": ReadonlyArray<string>;
  readonly "model": string;
  readonly "targets": ReadonlyArray<WireCockpitEffortComparison>;
};

export type WireCockpitEntityRanking = {
  readonly "attribution": string;
  readonly "measure": string;
  readonly "recent30d": WireCockpitEntityWindow;
  readonly "recent7d": WireCockpitEntityWindow;
};

export type WireCockpitEntityWindow = {
  readonly "entities": number;
  readonly "top": ReadonlyArray<WireCockpitRankedEntity>;
  readonly "totalObservedOutputTokens": number;
};

export type WireCockpitForecast = {
  readonly "basis": "recent-rate" | "cycle-average" | "none";
  readonly "observedAt": string;
  readonly "pace": "tight" | "on_track" | "surplus" | "exhausted" | "full";
  readonly "runsOutAt": string | null;
  readonly "source": string;
  readonly "subscriptionRef": string;
  readonly "windowId": string;
};

export type WireCockpitHistory = {
  readonly "cost"?: WireCockpitCost;
  readonly "coverage": string;
  readonly "cycles": ReadonlyArray<WireCockpitCycleGroup>;
  readonly "daily": ReadonlyArray<WireCockpitSourceBucket>;
  readonly "dailyFrom": string | null;
  readonly "hourly": ReadonlyArray<WireCockpitSourceBucket>;
  readonly "localCounts"?: ReadonlyArray<WireCockpitLocalCountSource>;
  readonly "models": WireCockpitEntityRanking;
  readonly "projects": WireCockpitProjectRanking;
  readonly "providerHistory"?: ReadonlyArray<WireCockpitProviderHistory>;
  readonly "quotaDays"?: ReadonlyArray<WireCockpitQuotaDays>;
  readonly "recordingSince": string | null;
  readonly "sources": ReadonlyArray<string>;
  readonly "subscriptions": ReadonlyArray<WireCockpitSubscriptionHistory>;
  readonly "tools": WireCockpitEntityRanking;
  readonly "usage"?: WireCockpitUsage;
  readonly "version": number;
};

export type WireCockpitHistorySums = {
  readonly "cacheHitRatio": number | null;
  readonly "cacheReadTokens": number | null;
  readonly "cacheWriteTokens": number | null;
  readonly "eligibleRequests": number;
  readonly "generationTps": number | null;
  readonly "inputTokens": number | null;
  readonly "observedRequests": number;
  readonly "outputTokens": number;
  readonly "reasoningTokens"?: number;
  readonly "totalTokens"?: number;
};

export type WireCockpitLadderBaseline = {
  readonly "basis": string;
  readonly "effort": string;
};

export type WireCockpitLastModel = {
  readonly "approx"?: boolean;
  readonly "effort"?: string;
  readonly "fast"?: boolean;
  readonly "model"?: string;
  readonly "modelDisplay"?: string;
};

export type WireCockpitLocalCountModel = {
  readonly "model": string;
  readonly "tokens": number;
};

export type WireCockpitLocalCountSource = {
  readonly "availability": string;
  readonly "recent30d": WireCockpitLocalCountWindow;
  readonly "recent7d": WireCockpitLocalCountWindow;
  readonly "source": string;
  readonly "subscriptionRef": string | null;
  readonly "today": WireCockpitLocalCountWindow;
};

export type WireCockpitLocalCountWindow = {
  readonly "measure": string;
  readonly "models": ReadonlyArray<WireCockpitLocalCountModel>;
  readonly "tokens": number | null;
};

export type WireCockpitMainModel = {
  readonly "basis": string;
  readonly "coverage": string;
  readonly "effort": string | null;
  readonly "model": string;
  readonly "name": string;
  readonly "recommended": boolean;
  readonly "sessionCount": number;
  readonly "tokenSessionCount": number;
  readonly "totalTokens": number;
  readonly "validUntil": string;
  readonly "windowSessionCount": number;
};

export type WireCockpitModelCost = {
  readonly "approximate"?: boolean;
  readonly "estimatedUsd": number | null;
  readonly "model": string;
  readonly "pricedTokens": number;
  readonly "source": string;
  readonly "trend"?: ReadonlyArray<number>;
  readonly "unpricedTokens": number;
};

export type WireCockpitPastQuotaWeeks = {
  readonly "averageLeft"?: number;
  readonly "counted": number;
  readonly "lasted": number;
  readonly "ranOut": number;
  readonly "state": string;
};

export type WireCockpitPeak = {
  readonly "endsAt": string | null;
  readonly "rowId": string;
  readonly "startsAt": string;
  readonly "status": string;
};

export type WireCockpitPlanModels = {
  readonly "basis": string;
  readonly "generation"?: string;
  readonly "modelIds": ReadonlyArray<string>;
  readonly "planId": string;
};

export type WireCockpitProjectRanking = {
  readonly "recent30d": ReadonlyArray<WireCockpitRankedProject>;
  readonly "recent7d": ReadonlyArray<WireCockpitRankedProject>;
};

export type WireCockpitProviderHistory = {
  readonly "availability": string;
  readonly "tool": string;
};

export type WireCockpitPublication = {
  readonly "contractVersion": number;
  readonly "models": ReadonlyArray<WireCockpitPublicationModel>;
  readonly "publicationId": string;
  readonly "publishedAt": string;
  readonly "source": string;
  readonly "speedTiers"?: ReadonlyArray<WireCockpitSpeedTier>;
  readonly "truncated": boolean;
};

export type WireCockpitPublicationEffort = {
  readonly "aaScore"?: number;
  readonly "ability": number | null;
  readonly "cost": number | null;
  readonly "effort": string;
  readonly "label": string;
  readonly "multiplier"?: number;
  readonly "provisional"?: boolean;
  readonly "star": boolean;
  readonly "time": number | null;
};

export type WireCockpitPublicationModel = {
  readonly "defaultSelected"?: boolean;
  readonly "developerId": string;
  readonly "earlierScore"?: WireCockpitEarlierScore;
  readonly "efforts": ReadonlyArray<WireCockpitPublicationEffort>;
  readonly "id": string;
  readonly "lineageId"?: string;
  readonly "lineageStatus"?: string;
  readonly "name": string;
  readonly "recommended": string;
};

export type WireCockpitQueryParams = {
  readonly "hiddenSubscriptions"?: ReadonlyArray<string>;
  readonly "redBelow"?: 10 | 15 | 20 | 25 | 30 | 40;
};

export type WireCockpitQuotaDay = {
  readonly "day": string;
  readonly "since"?: string;
  readonly "state": "complete" | "since" | "nothing_used" | "no_reading" | "not_enough_readings";
  readonly "today"?: boolean;
  readonly "usedPercent"?: number;
};

export type WireCockpitQuotaDays = {
  readonly "days": ReadonlyArray<WireCockpitQuotaDay>;
  readonly "kind": "weekly" | "monthly";
  readonly "subscriptionRef": string;
  readonly "usedPercent": number;
  readonly "windowId": string;
};

export type WireCockpitRangeUsage = {
  readonly "estimatedUsd"?: number;
  readonly "state": string;
  readonly "tokens": number;
  readonly "unit": string;
};

export type WireCockpitRankedEntity = {
  readonly "name": string;
  readonly "observedOutputTokens": number;
  readonly "observedRequests": number;
  readonly "share": number;
};

export type WireCockpitRankedProject = {
  readonly "effort": string | null;
  readonly "label": string | null;
  readonly "model": string | null;
  readonly "observedOutputTokens": number;
  readonly "ref": string;
  readonly "share": number;
};

export type WireCockpitRecentSession = {
  readonly "costUsd"?: number;
  readonly "effort": string | null;
  readonly "lastObservedAt": string;
  readonly "model": string;
  readonly "modelApprox"?: boolean;
  readonly "modelDisplay"?: string;
  readonly "projectKind"?: "repo" | "workspace" | "independent" | "home" | "none";
  readonly "projectLabel": string | null;
  readonly "projectState"?: "named" | "unnamed" | "hidden" | "none";
  readonly "sessionRef": string;
  readonly "source": string;
  readonly "subscriptionRef": string | null;
  readonly "title"?: string;
  readonly "totalTokens"?: number;
};

export type WireCockpitResetCount = {
  readonly "count": number | null;
  readonly "expiresAt": string | null;
  readonly "kind": string;
};

export type WireCockpitSession = {
  readonly "effort": string | null;
  readonly "fast"?: boolean;
  readonly "lastObservedAt": string;
  readonly "liveSpeed"?: WireLiveSpeed;
  readonly "model": string;
  readonly "modelDisplay"?: string;
  readonly "observedTotalTokens"?: number;
  readonly "projectKind"?: "repo" | "workspace" | "independent" | "home" | "none";
  readonly "projectLabel": string | null;
  readonly "projectState"?: "named" | "unnamed" | "hidden" | "none";
  readonly "rate": number | null;
  readonly "sessionRef": string;
  readonly "source": string;
  readonly "startedAt"?: string;
  readonly "state": string;
  readonly "subscriptionRef": string | null;
  readonly "title"?: string;
};

export type WireCockpitSourceBucket = {
  readonly "at": string;
  readonly "observedOutputTokens": number;
  readonly "origin": string;
  readonly "source": string;
};

export type WireCockpitSourceHistory = {
  readonly "bindingBasis": string;
  readonly "recent30d": WireCockpitHistorySums;
  readonly "recent7d": WireCockpitHistorySums;
  readonly "source": string;
};

export type WireCockpitSpeedBilling = {
  readonly "account": string;
  readonly "basis": string;
  readonly "billsTo": string;
  readonly "ratio": number;
};

export type WireCockpitSpeedEligibility = {
  readonly "note": string;
  readonly "plans": ReadonlyArray<string>;
};

export type WireCockpitSpeedRatio = {
  readonly "qualifier": string;
  readonly "ratio": number | null;
};

export type WireCockpitSpeedTier = {
  readonly "billing": ReadonlyArray<WireCockpitSpeedBilling>;
  readonly "caveats": ReadonlyArray<string>;
  readonly "eligibility": WireCockpitSpeedEligibility;
  readonly "harness": string;
  readonly "id": string;
  readonly "label": string;
  readonly "models": ReadonlyArray<WireCockpitSpeedTierModel>;
  readonly "sources": ReadonlyArray<string>;
  readonly "tier": string;
  readonly "toggle": string;
};

export type WireCockpitSpeedTierModel = {
  readonly "modelId": string | null;
  readonly "speed": WireCockpitSpeedRatio;
  readonly "vendorModelId": string;
};

export type WireCockpitSubscription = {
  readonly "accounts": ReadonlyArray<WireCockpitAccount>;
  readonly "subscriptionRef": string;
};

export type WireCockpitSubscriptionDetails = {
  readonly "credits": WireCockpitCredits | null;
  readonly "mainModel"?: WireCockpitMainModel;
  readonly "reportedModels"?: ReadonlyArray<string>;
  readonly "resetCards"?: WireResetCards;
  readonly "resetCounts": ReadonlyArray<WireCockpitResetCount>;
  readonly "resetCountsTruncated"?: boolean;
  readonly "subscriptionRef": string;
  readonly "today": ReadonlyArray<WireCockpitToday>;
};

export type WireCockpitSubscriptionHistory = {
  readonly "sources": ReadonlyArray<WireCockpitSourceHistory>;
  readonly "subscriptionRef": string;
  readonly "usage"?: WireCockpitSubscriptionUsage;
};

export type WireCockpitSubscriptionUsage = {
  readonly "recent30d": WireCockpitRangeUsage;
  readonly "recent7d": WireCockpitRangeUsage;
  readonly "today": WireCockpitRangeUsage;
};

export type WireCockpitToday = {
  readonly "bindingBasis": string;
  readonly "generationTps": number | null;
  readonly "observedOutputTokens": number;
  readonly "observedTotalTokens"?: number;
  readonly "source": string;
};

export type WireCockpitTokenShare = {
  readonly "base": "all" | "subscription";
  readonly "percent"?: number;
  readonly "state": "known" | "under-one-percent" | "total-incomplete" | "account-unknown";
};

export type WireCockpitUsage = {
  readonly "accountingVersion"?: number;
  readonly "measure": string;
  readonly "pricingPublicationId"?: string;
  readonly "recent30d": WireCockpitUsageWindow;
  readonly "recent7d": WireCockpitUsageWindow;
  readonly "today": WireCockpitUsageWindow;
};

export type WireCockpitUsageBinding = {
  readonly "approximate"?: boolean;
  readonly "costUsd": number | null;
  readonly "pricedTokens": number;
  readonly "reason"?: "signed_out_at_read" | "two_accounts" | "before_cutoff" | "imported_without_session" | "app_not_running";
  readonly "sessions": number;
  readonly "slots"?: ReadonlyArray<number>;
  readonly "source": string;
  readonly "state": "bound" | "unbound" | "ambiguous";
  readonly "subscriptionRef": string | null;
  readonly "tokens": WireCockpitUsageTokens;
};

export type WireCockpitUsageOther = {
  readonly "costState": "priced" | "partial" | "unpriced";
  readonly "costUsd": number | null;
  readonly "count": number;
  readonly "share": number;
  readonly "tokens": WireCockpitUsageTokens;
};

export type WireCockpitUsageProject = {
  readonly "costState": "priced" | "partial" | "unpriced";
  readonly "costUsd": number | null;
  readonly "effort": string | null;
  readonly "firstObservedAt": string;
  readonly "kind": "repo" | "workspace" | "independent" | "home" | "none";
  readonly "label": string | null;
  readonly "lastObservedAt": string;
  readonly "model": string | null;
  readonly "modelApprox": boolean;
  readonly "ref": string;
  readonly "running": boolean;
  readonly "sessions": number;
  readonly "share": number;
  readonly "sources": ReadonlyArray<string>;
  readonly "subscriptionRefs": ReadonlyArray<string>;
  readonly "tokens": WireCockpitUsageTokens;
};

export type WireCockpitUsageProjectScope = {
  readonly "models"?: ReadonlyArray<WireCockpitUsageScopedModel>;
  readonly "otherModels"?: number;
  readonly "otherProjects": number;
  readonly "projects": ReadonlyArray<WireCockpitUsageScopedProject>;
  readonly "sessionCount": number;
  readonly "subscriptionRef": string;
};

export type WireCockpitUsageScopedModel = {
  readonly "effort": string | null;
  readonly "lastObservedAt": string;
  readonly "model": string;
  readonly "modelDisplay"?: string;
  readonly "tokens": number;
};

export type WireCockpitUsageScopedProject = {
  readonly "kind": "repo" | "workspace" | "independent" | "home" | "none";
  readonly "label": string | null;
  readonly "sessions": number;
  readonly "tokens": number;
};

export type WireCockpitUsageSession = {
  readonly "costState": "priced" | "partial" | "unpriced";
  readonly "costUsd": number | null;
  readonly "effort": string | null;
  readonly "firstObservedAt": string;
  readonly "lastModel"?: WireCockpitLastModel;
  readonly "lastObservedAt": string;
  readonly "model": string | null;
  readonly "modelApprox": boolean;
  readonly "modelDisplay"?: string;
  readonly "projectKind": "repo" | "workspace" | "independent" | "home" | "none";
  readonly "projectLabel": string | null;
  readonly "projectRef": string | null;
  readonly "projectState": "named" | "unnamed" | "hidden" | "none";
  readonly "running": boolean;
  readonly "sameMinuteNumber"?: number;
  readonly "sessionRef": string;
  readonly "share": number;
  readonly "source": string;
  readonly "subscriptionRef": string | null;
  readonly "title": string | null;
  readonly "titleOrigin"?: "named" | "first-message" | "unknown";
  readonly "tokenShares"?: ReadonlyArray<WireCockpitTokenShare>;
  readonly "tokens": WireCockpitUsageTokens;
};

export type WireCockpitUsageTokens = {
  readonly "cacheRead": number;
  readonly "cacheWrite": number;
  readonly "complete": boolean;
  readonly "input": number;
  readonly "output": number;
  readonly "total": number;
};

export type WireCockpitUsageWindow = {
  readonly "backgroundReview": WireCockpitBackgroundReview | null;
  readonly "bindings"?: ReadonlyArray<WireCockpitUsageBinding>;
  readonly "costState": "priced" | "partial" | "unpriced";
  readonly "costUsd": number | null;
  readonly "otherProjects": WireCockpitUsageOther;
  readonly "otherSessions": WireCockpitUsageOther;
  readonly "otherSubscriptionProjects"?: number;
  readonly "otherUnboundModels"?: number;
  readonly "projectCount": number;
  readonly "projects": ReadonlyArray<WireCockpitUsageProject>;
  readonly "sessionCount": number;
  readonly "sessions": ReadonlyArray<WireCockpitUsageSession>;
  readonly "subscriptionProjects"?: ReadonlyArray<WireCockpitUsageProjectScope>;
  readonly "tokens": WireCockpitUsageTokens;
  readonly "unboundModels"?: ReadonlyArray<WireCockpitUsageScopedModel>;
};

export type WireCredits = {
  readonly "balance": number | null;
  readonly "baseline"?: number;
  readonly "baselineSince"?: string;
  readonly "currency"?: string;
  readonly "displayUntil"?: string;
  readonly "observedAt"?: string;
  readonly "unit": string;
};

export type WireDesktopNotice = {
  readonly "daysBegun"?: number;
  readonly "expiresAt"?: string;
  readonly "form": "deck" | "glance" | "diagnostics";
  readonly "id": string;
  readonly "kind": "forecast" | "expiring" | "stale";
  readonly "runsOutAt"?: string;
  readonly "subscriptionRef": string;
  readonly "text": WireText;
  readonly "textKey": "quotaTooFast" | "quotaNearlyOut" | "quotaFiveHourRunOut" | "extraResetExpiring" | "dataStale";
  readonly "usedPercent"?: number;
  readonly "windowId"?: string;
};

export type WireDisplayEventCandidate = {
  readonly "at": string;
  readonly "dateOnly"?: boolean;
  readonly "expiresAt": string;
  readonly "kind": "reset" | "restore" | "overage" | "forecast" | "announced" | "confirmed";
  readonly "priority": number;
  readonly "status": "confirmed" | "estimated" | "announced";
  readonly "windowId"?: string;
};

export type WireDisplayMessage = {
  readonly "args": WireDisplayMessageArgs;
  readonly "key": "summary.ready" | "summary.consentChanged" | "summary.readersOff" | "summary.noConsent" | "summary.noQuota" | "summary.reading" | "summary.action";
};

export type WireDisplayMessageArgs = {
  readonly "action"?: WireText;
  readonly "tools"?: WireText;
};

export type WireExpiryState = {
  readonly "nextStep": WireNextStep | null;
  readonly "reason": WireReason;
  readonly "state": "off" | "needs_action" | "needs_consent" | "pending" | "unsupported" | "needs_keychain" | "failed" | "empty" | "stale" | "fresh";
};

export type WireFailure = {
  readonly "action"?: "open_settings_consent" | "open_settings_keychain" | "open_tool" | "install_runtime" | "refresh" | "update_cli" | "none";
  readonly "at": string;
  readonly "class"?: "reading" | "user_must_act" | "nothing_to_do" | "not_applicable";
  readonly "code": "ok" | "estimated" | "usage_not_reported" | "stale_reading" | "observation_time_unknown" | "not_read_yet" | "reader_busy" | "consent_changed" | "no_manual_reading" | "no_usage_windows" | "never_read" | "consent_required" | "consent_denied" | "consent_outdated" | "keychain_unset" | "keychain_denied" | "keychain_canceled" | "keychain_not_found" | "keychain_unavailable" | "keychain_temporarily_unavailable" | "keychain_confirmation_needed" | "login_expired" | "runtime_missing" | "update_required" | "key_missing" | "tool_not_found" | "catalogue_retired" | "http_401" | "saved_key_refused" | "key_save_unconfirmed" | "key_removal_unfinished" | "unsupported_login" | "not_signed_in" | "privacy_blocked" | "catalogue_off" | "not_admitted" | "policy_pending" | "codexbar_not_audited" | "codexbar_not_read" | "codexbar_access_unknown" | "browser_session_consent_required" | "no_reader" | "cleanup_pending" | "file_missing" | "file_unreadable" | "saved_key_waits" | "file_linked" | "parse_error" | "schema_changed" | "http_403" | "http_429" | "http_5xx" | "network" | "timeout" | "not_found" | "rpc_error" | "closed" | "region_refused" | "codex_custom_provider" | "team_unsupported" | "no_plan" | "unsupported_client" | "option_rejected" | "other" | "readers_off" | "no_consent" | "no_dock_rows";
  readonly "nextStep"?: WireText;
  readonly "text"?: WireText;
};

export type WireHint = {
  readonly "installCommand"?: string;
  readonly "installUrl"?: string;
  readonly "signInCommand"?: string;
  readonly "text": WireText;
};

export type WireLiveSpeed = {
  readonly "measuredAt"?: string;
  readonly "short"?: WireText;
  readonly "spoken"?: WireText;
  readonly "state": "idle" | "missing" | "measured";
  readonly "text"?: WireText;
  readonly "tokensPerSecond"?: number;
  readonly "usualTokensPerSecond"?: number;
};

export type WireModelScope = {
  readonly "models": ReadonlyArray<"gemini-2.5-flash" | "gemini-2.5-pro" | "fable" | "opus" | "sonnet" | "unknown">;
};

export type WireName = {
  readonly "en": string;
  readonly "userAuthored"?: boolean;
  readonly "zh": string;
};

export type WireNextStep = {
  readonly "action": "open_settings_consent" | "open_settings_keychain" | "open_tool" | "install_runtime" | "refresh" | "update_cli" | "none";
  readonly "availableAt"?: string | null;
  readonly "disabledReason"?: "cooldown" | "read_only" | "offline" | null;
  readonly "hint"?: WireHint;
  readonly "text": WireText;
};

export type WirePlan = {
  readonly "id": string;
  readonly "name"?: WireName | null;
};

export type WireProposedResetLink = {
  readonly "type": "aihot" | "original" | "official";
  readonly "url": string;
};

export type WireProposedResetSchedule = {
  readonly "from": string;
  readonly "precision": "window" | "date" | "approximate" | "deadline";
  readonly "through": string;
};

export type WireProposedResetSource = {
  readonly "kind": "publication" | "aihot-fallback";
  readonly "links"?: ReadonlyArray<WireProposedResetLink>;
  readonly "publicationId": string;
  readonly "url"?: string;
};

export type WireQuotaAvailabilityNotice = {
  readonly "detail"?: WireText;
  readonly "heading": WireText;
  readonly "priority": number;
  readonly "showWithAvailable"?: boolean;
};

export type WireQuotaBalance = {
  readonly "amount": WireText;
  readonly "label": WireText;
  readonly "read": WireText;
};

export type WireQuotaCell = {
  readonly "planWindowId"?: string;
  readonly "scoped"?: boolean;
  readonly "windowId"?: string;
};

export type WireQuotaConclusion = {
  readonly "modelCount"?: number;
  readonly "payAsYouGo"?: boolean;
  readonly "reason"?: "just_reset" | "too_few_readings";
  readonly "returnsAt"?: string;
  readonly "runsOutAt"?: string;
  readonly "span"?: WireQuotaSpan;
  readonly "state": "used_up" | "model_used_up" | "runs_out" | "cannot_tell" | "lasts";
  readonly "windowId"?: string;
};

export type WireQuotaConclusionAt = {
  readonly "conclusion": WireQuotaConclusion;
  readonly "from": string;
};

export type WireQuotaDisplay = {
  readonly "availabilityNotice"?: WireQuotaAvailabilityNotice;
  readonly "available": boolean;
  readonly "balance"?: WireQuotaBalance;
  readonly "cells": ReadonlyArray<WireQuotaCell>;
  readonly "conclusion"?: WireQuotaConclusion;
  readonly "events"?: ReadonlyArray<WireDisplayEventCandidate>;
  readonly "from"?: string;
  readonly "headline"?: WireQuotaHeadline;
  readonly "limitingWindowId"?: string;
  readonly "order": string;
  readonly "payAsYouGo": boolean;
  readonly "readingUsable": boolean;
  readonly "state": "consent" | "failed" | "stale" | "used_up" | "runs_out" | "normal" | "none";
  readonly "tightestWindowId"?: string;
  readonly "windows": ReadonlyArray<WireQuotaWindowDisplay>;
};

export type WireQuotaHeadline = {
  readonly "state": "consent" | "failed" | "stale" | "used_up" | "runs_out" | "normal" | "none";
  readonly "text": WireText;
  readonly "windowId": string;
};

export type WireQuotaSpan = {
  readonly "count": number;
  readonly "unit": "hours" | "days";
};

export type WireQuotaWindowDisplay = {
  readonly "conclusion"?: WireQuotaConclusion;
  readonly "id": string;
  readonly "runsOutAt"?: string;
  readonly "state": "consent" | "failed" | "stale" | "used_up" | "runs_out" | "normal" | "none";
};

export type WireReason = {
  readonly "class"?: "reading" | "user_must_act" | "nothing_to_do" | "not_applicable";
  readonly "code": "ok" | "estimated" | "usage_not_reported" | "stale_reading" | "observation_time_unknown" | "not_read_yet" | "reader_busy" | "consent_changed" | "no_manual_reading" | "no_usage_windows" | "never_read" | "consent_required" | "consent_denied" | "consent_outdated" | "keychain_unset" | "keychain_denied" | "keychain_canceled" | "keychain_not_found" | "keychain_unavailable" | "keychain_temporarily_unavailable" | "keychain_confirmation_needed" | "login_expired" | "runtime_missing" | "update_required" | "key_missing" | "tool_not_found" | "catalogue_retired" | "http_401" | "saved_key_refused" | "key_save_unconfirmed" | "key_removal_unfinished" | "unsupported_login" | "not_signed_in" | "privacy_blocked" | "catalogue_off" | "not_admitted" | "policy_pending" | "codexbar_not_audited" | "codexbar_not_read" | "codexbar_access_unknown" | "browser_session_consent_required" | "no_reader" | "cleanup_pending" | "file_missing" | "file_unreadable" | "saved_key_waits" | "file_linked" | "parse_error" | "schema_changed" | "http_403" | "http_429" | "http_5xx" | "network" | "timeout" | "not_found" | "rpc_error" | "closed" | "region_refused" | "codex_custom_provider" | "team_unsupported" | "no_plan" | "unsupported_client" | "option_rejected" | "other" | "readers_off" | "no_consent" | "no_dock_rows";
  readonly "lastCause"?: "ok" | "estimated" | "usage_not_reported" | "stale_reading" | "observation_time_unknown" | "not_read_yet" | "reader_busy" | "consent_changed" | "no_manual_reading" | "no_usage_windows" | "never_read" | "consent_required" | "consent_denied" | "consent_outdated" | "keychain_unset" | "keychain_denied" | "keychain_canceled" | "keychain_not_found" | "keychain_unavailable" | "keychain_temporarily_unavailable" | "keychain_confirmation_needed" | "login_expired" | "runtime_missing" | "update_required" | "key_missing" | "tool_not_found" | "catalogue_retired" | "http_401" | "saved_key_refused" | "key_save_unconfirmed" | "key_removal_unfinished" | "unsupported_login" | "not_signed_in" | "privacy_blocked" | "catalogue_off" | "not_admitted" | "policy_pending" | "codexbar_not_audited" | "codexbar_not_read" | "codexbar_access_unknown" | "browser_session_consent_required" | "no_reader" | "cleanup_pending" | "file_missing" | "file_unreadable" | "saved_key_waits" | "file_linked" | "parse_error" | "schema_changed" | "http_403" | "http_429" | "http_5xx" | "network" | "timeout" | "not_found" | "rpc_error" | "closed" | "region_refused" | "codex_custom_provider" | "team_unsupported" | "no_plan" | "unsupported_client" | "option_rejected" | "other" | "readers_off" | "no_consent" | "no_dock_rows";
  readonly "text": WireText;
};

export type WireResetArrival = {
  readonly "arrivedAt"?: string;
  readonly "state": "arrived" | "not_arrived" | "cannot_tell";
  readonly "subscriptionRef": string;
};

export type WireResetCardItem = {
  readonly "expiresAt": string | null;
  readonly "id": string;
};

export type WireResetCardSource = {
  readonly "observedAt": string;
  readonly "source": string;
};

export type WireResetCards = {
  readonly "count": number | null;
  readonly "earliestExpiresAt"?: string;
  readonly "items"?: ReadonlyArray<WireResetCardItem>;
  readonly "sources": ReadonlyArray<WireResetCardSource>;
  readonly "state": string;
  readonly "truncated": boolean;
};

export type WireResetEvent = {
  readonly "arrivals"?: ReadonlyArray<WireResetArrival>;
  readonly "confirmedAt"?: string;
  readonly "confirmedAtBasis"?: "published" | "observed" | "firstSeen";
  readonly "confirms"?: string;
  readonly "expiresAt": string;
  readonly "id": string;
  readonly "kind"?: "reset_credit" | "direct_reset";
  readonly "planIds"?: ReadonlyArray<string>;
  readonly "provider": string;
  readonly "publishedAt": string;
  readonly "rowId": string;
  readonly "schedule"?: WireProposedResetSchedule;
  readonly "source": WireProposedResetSource;
  readonly "status": "announced" | "confirmed";
  readonly "version": 1;
};

export type WireRow = {
  readonly "accounts": ReadonlyArray<WireAccount>;
  readonly "consent": "allowed" | "implicit" | "denied" | "unset" | "not_required" | "retired";
  readonly "expiresAt": string | null;
  readonly "id": string;
  readonly "kind": "tool" | "declared";
  readonly "localUsage"?: string;
  readonly "name": WireName;
  readonly "nextStep": WireNextStep | null;
  readonly "order": number;
  readonly "quotaDisplay"?: ReadonlyArray<WireQuotaDisplay>;
  readonly "reason": WireReason;
  readonly "refreshNotBefore"?: string | null | null;
  readonly "state": "off" | "needs_action" | "needs_consent" | "pending" | "unsupported" | "needs_keychain" | "failed" | "empty" | "stale" | "fresh";
  readonly "stateAfterExpiry": WireExpiryState | null;
  readonly "surfaces": ReadonlyArray<"dock" | "menu" | "settings">;
  readonly "vendorKey": string | null;
};

export type WireRowsProjection = {
  readonly "desktopNotices"?: ReadonlyArray<WireDesktopNotice>;
  readonly "forecasts"?: ReadonlyArray<WireCockpitForecast>;
  readonly "publicationState"?: "absent" | "stale" | "rejected" | "current";
  readonly "resetEvents"?: ReadonlyArray<WireResetEvent>;
  readonly "rows": ReadonlyArray<WireRow>;
  readonly "rowsSummary": WireRowsSummary;
  readonly "rowsVersion": number;
  readonly "unread"?: WireUnreadState;
};

export type WireRowsSummary = {
  readonly "nextStep": WireNextStep | null;
  readonly "reason": WireReason;
  readonly "state": "ok" | "readers_off" | "no_consent" | "empty" | "pending";
  readonly "text": WireText;
};

export type WireText = {
  readonly "en": string;
  readonly "zh": string;
};

export type WireUnreadRecord = {
  readonly "expiresAt": string;
  readonly "id": string;
  readonly "severity": "warning" | "critical";
  readonly "source": string;
  readonly "subscriptionRef": string;
  readonly "windowId": string;
};

export type WireUnreadState = {
  readonly "records": ReadonlyArray<WireUnreadRecord>;
};

export type WireWidgetRefill = {
  readonly "at": string;
  readonly "fromEmpty"?: boolean;
  readonly "windowId": string;
};

export type WireWindow = {
  readonly "current": boolean;
  readonly "displayEnds"?: "reset" | "retention";
  readonly "displayUntil"?: string;
  readonly "durationSeconds": number | null;
  readonly "expiresAt"?: string;
  readonly "full"?: boolean;
  readonly "id": string;
  readonly "label": WireText;
  readonly "limitKey": string;
  readonly "mcpRemaining"?: number | null;
  readonly "modelScope"?: WireModelScope;
  readonly "nextChangeAt"?: string;
  readonly "observedAt": string | null;
  readonly "poolKey": string;
  readonly "remainingPercent": number | null;
  readonly "resetMode": "fixed" | "rolling" | "unknown";
  readonly "resetsAt": string | null;
  readonly "role": "session" | "daily" | "weekly" | "monthly" | "other";
  readonly "source"?: "local_history" | "runtime" | "saved_login" | "api_key" | "other";
  readonly "usedCredits"?: number | null;
  readonly "validUntil": string | null;
};

export const displayMessages = {
  "summary.action": {
    "en": "{tools}: {action}",
    "zh": "{tools}：{action}"
  },
  "summary.consentChanged": {
    "en": "Consent changed; waiting for a stable snapshot",
    "zh": "授权已更改，等待稳定快照"
  },
  "summary.noConsent": {
    "en": "Choose tools to allow in Settings",
    "zh": "在设置中选择允许读取的工具"
  },
  "summary.noQuota": {
    "en": "No quota to show yet",
    "zh": "还没有可显示的额度"
  },
  "summary.reading": {
    "en": "Reading {tools}…",
    "zh": "正在读取 {tools}…"
  },
  "summary.ready": {
    "en": "Readings and actions are available",
    "zh": "读数或操作可用"
  }
} as const satisfies Partial<Record<WireDisplayMessage["key"], WireText>>;

export const definitions: Readonly<Record<string, Schema>> = {
  "Account": {
    "additionalProperties": false,
    "properties": {
      "accountLocator": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "activity": {
        "items": {
          "$ref": "#/$defs/AccountActivity"
        },
        "type": "array"
      },
      "beta": {
        "type": "boolean"
      },
      "credits": {
        "anyOf": [
          {
            "$ref": "#/$defs/Credits"
          },
          {
            "type": "null"
          }
        ]
      },
      "freshUntil": {
        "anyOf": [
          {
            "format": "date-time",
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "kind": {
        "enum": [
          "subscription",
          "api"
        ],
        "type": "string"
      },
      "lastFailure": {
        "anyOf": [
          {
            "$ref": "#/$defs/Failure"
          },
          {
            "type": "null"
          }
        ]
      },
      "liveSpeed": {
        "$ref": "#/$defs/LiveSpeed"
      },
      "nextChangeAt": {
        "format": "date-time",
        "type": "string"
      },
      "observedAt": {
        "anyOf": [
          {
            "format": "date-time",
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "plan": {
        "$ref": "#/$defs/Plan"
      },
      "quotaConclusionPreview": {
        "items": {
          "$ref": "#/$defs/QuotaConclusionAt"
        },
        "maxItems": 16,
        "type": "array"
      },
      "quotaDisplay": {
        "items": {
          "$ref": "#/$defs/QuotaDisplay"
        },
        "maxItems": 24,
        "type": "array"
      },
      "refreshNotBefore": {
        "anyOf": [
          {
            "anyOf": [
              {
                "format": "date-time",
                "type": "string"
              },
              {
                "type": "null"
              }
            ]
          },
          {
            "type": "null"
          }
        ]
      },
      "resetCards": {
        "$ref": "#/$defs/ResetCards"
      },
      "route": {
        "enum": [
          "saved_login_api",
          "runtime_rpc",
          "local_log",
          "api_key_api",
          "local_sqlite",
          "status_line",
          "browser_session",
          "manual",
          "unknown"
        ],
        "type": "string"
      },
      "sourceDetail": {
        "enum": [
          "cli"
        ],
        "type": "string"
      },
      "subscriptionRef": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "today": {
        "$ref": "#/$defs/AccountToday"
      },
      "valueState": {
        "enum": [
          "current",
          "retained",
          "none"
        ],
        "type": "string"
      },
      "widgetRefill": {
        "$ref": "#/$defs/WidgetRefill"
      },
      "windows": {
        "items": {
          "$ref": "#/$defs/Window"
        },
        "type": "array"
      }
    },
    "required": [
      "route",
      "subscriptionRef",
      "accountLocator",
      "plan",
      "beta",
      "credits",
      "valueState",
      "observedAt",
      "freshUntil",
      "lastFailure",
      "windows"
    ],
    "type": "object"
  },
  "AccountActivity": {
    "additionalProperties": false,
    "properties": {
      "bindingVerified": {
        "type": "boolean"
      },
      "expiresAt": {
        "format": "date-time",
        "type": "string"
      },
      "phase": {
        "enum": [
          "model",
          "tool",
          "finished",
          "fallback"
        ],
        "type": "string"
      },
      "recordAt": {
        "format": "date-time",
        "type": "string"
      },
      "sessionRef": {
        "type": "string"
      },
      "subagentAt": {
        "format": "date-time",
        "type": "string"
      },
      "subscriptionRef": {
        "type": "string"
      }
    },
    "required": [
      "sessionRef",
      "subscriptionRef",
      "bindingVerified",
      "phase",
      "recordAt",
      "expiresAt"
    ],
    "type": "object"
  },
  "AccountToday": {
    "additionalProperties": false,
    "properties": {
      "bindingBasis": {
        "enum": [
          "source-wide-current-binding",
          "session-binding"
        ],
        "type": "string"
      },
      "generationTps": {
        "minimum": 0,
        "type": "number"
      },
      "observedOutputTokens": {
        "minimum": 1,
        "type": "integer"
      },
      "observedTotalTokens": {
        "minimum": 0,
        "type": "integer"
      },
      "runningSessions": {
        "minimum": 1,
        "type": "integer"
      }
    },
    "required": [
      "bindingBasis"
    ],
    "type": "object"
  },
  "CockpitAccount": {
    "additionalProperties": false,
    "properties": {
      "account": {
        "$ref": "#/$defs/Account"
      },
      "tool": {
        "type": "string"
      }
    },
    "required": [
      "tool",
      "account"
    ],
    "type": "object"
  },
  "CockpitAlert": {
    "additionalProperties": false,
    "properties": {
      "remainingPercent": {
        "type": "number"
      },
      "severity": {
        "type": "string"
      },
      "source": {
        "type": "string"
      },
      "subscriptionRef": {
        "maxLength": 16,
        "pattern": "^[a-f0-9]{16}$",
        "type": "string"
      },
      "windowId": {
        "type": "string"
      }
    },
    "required": [
      "source",
      "subscriptionRef",
      "windowId",
      "severity",
      "remainingPercent"
    ],
    "type": "object"
  },
  "CockpitBackgroundReview": {
    "additionalProperties": false,
    "properties": {
      "costState": {
        "enum": [
          "priced",
          "partial",
          "unpriced"
        ],
        "type": "string"
      },
      "costUsd": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "lastObservedAt": {
        "format": "date-time",
        "type": "string"
      },
      "model": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "modelApprox": {
        "type": "boolean"
      },
      "runs": {
        "type": "integer"
      },
      "share": {
        "maximum": 1,
        "minimum": 0,
        "type": "number"
      },
      "tokens": {
        "$ref": "#/$defs/CockpitUsageTokens"
      }
    },
    "required": [
      "runs",
      "tokens",
      "share",
      "costUsd",
      "costState",
      "model",
      "modelApprox",
      "lastObservedAt"
    ],
    "type": "object"
  },
  "CockpitComparisonModel": {
    "additionalProperties": false,
    "properties": {
      "current": {
        "anyOf": [
          {
            "$ref": "#/$defs/CockpitCurrentEffort"
          },
          {
            "type": "null"
          }
        ]
      },
      "model": {
        "maxLength": 128,
        "minLength": 1,
        "type": "string"
      },
      "modelDisplay": {
        "maxLength": 48,
        "minLength": 1,
        "type": "string"
      },
      "tokens": {
        "minimum": 0,
        "type": "integer"
      }
    },
    "required": [
      "model",
      "tokens",
      "current"
    ],
    "type": "object"
  },
  "CockpitComparisonScope": {
    "additionalProperties": false,
    "properties": {
      "liveModels": {
        "items": {
          "$ref": "#/$defs/CockpitComparisonModel"
        },
        "maxItems": 32,
        "type": "array"
      },
      "models": {
        "items": {
          "$ref": "#/$defs/CockpitComparisonModel"
        },
        "maxItems": 32,
        "type": "array"
      },
      "otherModels": {
        "minimum": 0,
        "type": "integer"
      },
      "scope": {
        "maxLength": 16,
        "pattern": "^(all|[a-f0-9]{16})$",
        "type": "string"
      }
    },
    "required": [
      "scope",
      "models",
      "otherModels"
    ],
    "type": "object"
  },
  "CockpitCost": {
    "additionalProperties": false,
    "properties": {
      "basis": {
        "type": "string"
      },
      "currency": {
        "type": "string"
      },
      "daily": {
        "items": {
          "$ref": "#/$defs/CockpitCostBucket"
        },
        "maxItems": 480,
        "type": "array"
      },
      "hourly": {
        "items": {
          "$ref": "#/$defs/CockpitCostBucket"
        },
        "maxItems": 384,
        "type": "array"
      },
      "models": {
        "$ref": "#/$defs/CockpitCostModels"
      },
      "pricesAsOf": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ],
        "maxLength": 10
      },
      "publicationStale": {
        "type": "boolean"
      }
    },
    "required": [
      "basis",
      "currency",
      "pricesAsOf",
      "daily",
      "hourly",
      "models"
    ],
    "type": "object"
  },
  "CockpitCostBucket": {
    "additionalProperties": false,
    "properties": {
      "approximate": {
        "type": "boolean"
      },
      "at": {
        "maxLength": 32,
        "type": "string"
      },
      "estimatedUsd": {
        "minimum": 0,
        "type": "number"
      },
      "pricedTokens": {
        "minimum": 0,
        "type": "integer"
      },
      "source": {
        "type": "string"
      },
      "unpricedTokens": {
        "minimum": 0,
        "type": "integer"
      }
    },
    "required": [
      "at",
      "source",
      "estimatedUsd",
      "pricedTokens",
      "unpricedTokens"
    ],
    "type": "object"
  },
  "CockpitCostModels": {
    "additionalProperties": false,
    "properties": {
      "recent30d": {
        "items": {
          "$ref": "#/$defs/CockpitModelCost"
        },
        "maxItems": 64,
        "type": "array"
      },
      "recent7d": {
        "items": {
          "$ref": "#/$defs/CockpitModelCost"
        },
        "maxItems": 64,
        "type": "array"
      },
      "today": {
        "items": {
          "$ref": "#/$defs/CockpitModelCost"
        },
        "maxItems": 64,
        "type": "array"
      }
    },
    "required": [
      "today",
      "recent7d",
      "recent30d"
    ],
    "type": "object"
  },
  "CockpitCredits": {
    "additionalProperties": false,
    "properties": {
      "balance": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "observedAt": {
        "format": "date-time",
        "type": "string"
      }
    },
    "required": [
      "balance",
      "observedAt"
    ],
    "type": "object"
  },
  "CockpitCurrentEffort": {
    "additionalProperties": false,
    "properties": {
      "basis": {
        "type": "string"
      },
      "effort": {
        "maxLength": 64,
        "minLength": 1,
        "type": "string"
      },
      "observedAt": {
        "format": "date-time",
        "type": "string"
      },
      "source": {
        "maxLength": 32,
        "type": "string"
      }
    },
    "required": [
      "effort",
      "basis",
      "source",
      "observedAt"
    ],
    "type": "object"
  },
  "CockpitCycle": {
    "additionalProperties": false,
    "properties": {
      "hadDrop": {
        "type": "boolean"
      },
      "points": {
        "type": "number"
      },
      "resetsAt": {
        "format": "date-time",
        "type": "string"
      },
      "spent": {
        "items": {
          "$ref": "#/$defs/CockpitCycleShare"
        },
        "maxItems": 16,
        "type": "array"
      },
      "startedAt": {
        "format": "date-time",
        "type": "string"
      }
    },
    "required": [
      "startedAt",
      "resetsAt",
      "points",
      "hadDrop",
      "spent"
    ],
    "type": "object"
  },
  "CockpitCycleGroup": {
    "additionalProperties": false,
    "properties": {
      "attribution": {
        "type": "string"
      },
      "cycles": {
        "items": {
          "$ref": "#/$defs/CockpitCycle"
        },
        "maxItems": 10,
        "type": "array"
      },
      "kind": {
        "type": "string"
      },
      "pastQuotaWeeks": {
        "$ref": "#/$defs/CockpitPastQuotaWeeks"
      },
      "subscriptionRef": {
        "maxLength": 16,
        "pattern": "^[a-f0-9]{16}$",
        "type": "string"
      }
    },
    "required": [
      "subscriptionRef",
      "kind",
      "attribution",
      "cycles"
    ],
    "type": "object"
  },
  "CockpitCycleShare": {
    "additionalProperties": false,
    "properties": {
      "effort": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "fast": {
        "type": "boolean"
      },
      "model": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "points": {
        "type": "number"
      }
    },
    "required": [
      "model",
      "effort",
      "fast",
      "points"
    ],
    "type": "object"
  },
  "CockpitData": {
    "additionalProperties": false,
    "properties": {
      "calculatedOn": {
        "maxLength": 10,
        "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$",
        "type": "string"
      },
      "details": {
        "anyOf": [
          {
            "$ref": "#/$defs/CockpitDetails"
          },
          {
            "type": "null"
          }
        ]
      },
      "history": {
        "anyOf": [
          {
            "$ref": "#/$defs/CockpitHistory"
          },
          {
            "type": "null"
          }
        ]
      },
      "projection": {
        "$ref": "#/$defs/RowsProjection"
      },
      "subscriptions": {
        "items": {
          "$ref": "#/$defs/CockpitSubscription"
        },
        "type": "array"
      },
      "summaryMessage": {
        "$ref": "#/$defs/DisplayMessage"
      }
    },
    "required": [
      "projection",
      "subscriptions"
    ],
    "type": "object"
  },
  "CockpitDetails": {
    "additionalProperties": false,
    "properties": {
      "alerts": {
        "items": {
          "$ref": "#/$defs/CockpitAlert"
        },
        "maxItems": 128,
        "type": "array"
      },
      "effortComparisons": {
        "$ref": "#/$defs/CockpitEffortComparisons"
      },
      "forecasts": {
        "items": {
          "$ref": "#/$defs/CockpitForecast"
        },
        "maxItems": 128,
        "type": "array"
      },
      "peaks": {
        "items": {
          "$ref": "#/$defs/CockpitPeak"
        },
        "maxItems": 256,
        "type": "array"
      },
      "planModels": {
        "items": {
          "$ref": "#/$defs/CockpitPlanModels"
        },
        "maxItems": 128,
        "type": "array"
      },
      "publication": {
        "$ref": "#/$defs/CockpitPublication"
      },
      "publicationState": {
        "enum": [
          "absent",
          "stale",
          "rejected",
          "current"
        ],
        "type": "string"
      },
      "publishedModels": {
        "items": {
          "$ref": "#/$defs/CockpitPublicationModel"
        },
        "maxItems": 256,
        "type": "array"
      },
      "recentSessions": {
        "items": {
          "$ref": "#/$defs/CockpitRecentSession"
        },
        "maxItems": 200,
        "type": "array"
      },
      "resetEvents": {
        "items": {
          "$ref": "#/$defs/ResetEvent"
        },
        "maxItems": 64,
        "type": "array"
      },
      "sessionCoverage": {
        "type": "string"
      },
      "sessions": {
        "items": {
          "$ref": "#/$defs/CockpitSession"
        },
        "maxItems": 64,
        "type": "array"
      },
      "sources": {
        "items": {
          "type": "string"
        },
        "maxItems": 4,
        "type": "array",
        "uniqueItems": true
      },
      "subscriptions": {
        "items": {
          "$ref": "#/$defs/CockpitSubscriptionDetails"
        },
        "maxItems": 128,
        "type": "array"
      },
      "version": {
        "maximum": 1,
        "minimum": 1,
        "type": "integer"
      }
    },
    "required": [
      "version",
      "sources",
      "subscriptions",
      "sessions",
      "sessionCoverage",
      "resetEvents",
      "alerts"
    ],
    "type": "object"
  },
  "CockpitEarlierScore": {
    "additionalProperties": false,
    "properties": {
      "ability": {
        "type": "number"
      },
      "asOf": {
        "maxLength": 10,
        "minLength": 10,
        "type": "string"
      },
      "effort": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ],
        "maxLength": 64
      },
      "version": {
        "maxLength": 64,
        "minLength": 1,
        "type": "string"
      }
    },
    "required": [
      "version",
      "asOf",
      "ability",
      "effort"
    ],
    "type": "object"
  },
  "CockpitEffortComparison": {
    "additionalProperties": false,
    "properties": {
      "abilityBaseline": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "abilityDelta": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "abilityPercent": {
        "anyOf": [
          {
            "type": "integer"
          },
          {
            "type": "null"
          }
        ]
      },
      "abilityRatio": {
        "type": "number"
      },
      "abilityRelative": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "abilityTarget": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "costCurrent": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "costRatio": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "costTarget": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "effort": {
        "maxLength": 64,
        "minLength": 1,
        "type": "string"
      },
      "speedRatio": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "timeCurrent": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "timeTarget": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      }
    },
    "required": [
      "effort",
      "abilityBaseline",
      "abilityTarget",
      "abilityDelta",
      "abilityRelative",
      "abilityPercent",
      "costCurrent",
      "costTarget",
      "costRatio",
      "timeCurrent",
      "timeTarget",
      "speedRatio"
    ],
    "type": "object"
  },
  "CockpitEffortComparisons": {
    "additionalProperties": false,
    "properties": {
      "fallbackLadders": {
        "items": {
          "$ref": "#/$defs/CockpitEffortLadder"
        },
        "maxItems": 256,
        "type": "array"
      },
      "hiddenSubscriptions": {
        "items": {
          "maxLength": 16,
          "pattern": "^[a-f0-9]{16}$",
          "type": "string"
        },
        "maxItems": 128,
        "type": "array",
        "uniqueItems": true
      },
      "ladders": {
        "items": {
          "$ref": "#/$defs/CockpitEffortLadder"
        },
        "maxItems": 1024,
        "type": "array"
      },
      "publicationId": {
        "maxLength": 128,
        "minLength": 1,
        "type": "string"
      },
      "recent30d": {
        "items": {
          "$ref": "#/$defs/CockpitComparisonScope"
        },
        "maxItems": 129,
        "type": "array"
      },
      "recent7d": {
        "items": {
          "$ref": "#/$defs/CockpitComparisonScope"
        },
        "maxItems": 129,
        "type": "array"
      },
      "today": {
        "items": {
          "$ref": "#/$defs/CockpitComparisonScope"
        },
        "maxItems": 129,
        "type": "array"
      },
      "truncated": {
        "type": "boolean"
      }
    },
    "required": [
      "publicationId",
      "today",
      "recent7d",
      "recent30d",
      "ladders",
      "truncated"
    ],
    "type": "object"
  },
  "CockpitEffortLadder": {
    "additionalProperties": false,
    "properties": {
      "baseline": {
        "$ref": "#/$defs/CockpitLadderBaseline"
      },
      "current": {
        "maxLength": 64,
        "type": "string"
      },
      "efforts": {
        "items": {
          "type": "string"
        },
        "maxItems": 32,
        "type": "array"
      },
      "model": {
        "maxLength": 128,
        "minLength": 1,
        "type": "string"
      },
      "targets": {
        "items": {
          "$ref": "#/$defs/CockpitEffortComparison"
        },
        "maxItems": 32,
        "type": "array"
      }
    },
    "required": [
      "model",
      "current",
      "efforts",
      "targets"
    ],
    "type": "object"
  },
  "CockpitEntityRanking": {
    "additionalProperties": false,
    "properties": {
      "attribution": {
        "type": "string"
      },
      "measure": {
        "type": "string"
      },
      "recent30d": {
        "$ref": "#/$defs/CockpitEntityWindow"
      },
      "recent7d": {
        "$ref": "#/$defs/CockpitEntityWindow"
      }
    },
    "required": [
      "measure",
      "attribution",
      "recent7d",
      "recent30d"
    ],
    "type": "object"
  },
  "CockpitEntityWindow": {
    "additionalProperties": false,
    "properties": {
      "entities": {
        "type": "integer"
      },
      "top": {
        "items": {
          "$ref": "#/$defs/CockpitRankedEntity"
        },
        "maxItems": 10,
        "type": "array"
      },
      "totalObservedOutputTokens": {
        "type": "integer"
      }
    },
    "required": [
      "entities",
      "totalObservedOutputTokens",
      "top"
    ],
    "type": "object"
  },
  "CockpitForecast": {
    "additionalProperties": false,
    "properties": {
      "basis": {
        "enum": [
          "recent-rate",
          "cycle-average",
          "none"
        ],
        "type": "string"
      },
      "observedAt": {
        "format": "date-time",
        "type": "string"
      },
      "pace": {
        "enum": [
          "tight",
          "on_track",
          "surplus",
          "exhausted",
          "full"
        ],
        "type": "string"
      },
      "runsOutAt": {
        "anyOf": [
          {
            "format": "date-time",
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "source": {
        "type": "string"
      },
      "subscriptionRef": {
        "maxLength": 16,
        "pattern": "^[a-f0-9]{16}$",
        "type": "string"
      },
      "windowId": {
        "type": "string"
      }
    },
    "required": [
      "source",
      "subscriptionRef",
      "windowId",
      "runsOutAt",
      "pace",
      "basis",
      "observedAt"
    ],
    "type": "object"
  },
  "CockpitHistory": {
    "additionalProperties": false,
    "properties": {
      "cost": {
        "$ref": "#/$defs/CockpitCost"
      },
      "coverage": {
        "type": "string"
      },
      "cycles": {
        "items": {
          "$ref": "#/$defs/CockpitCycleGroup"
        },
        "maxItems": 64,
        "type": "array"
      },
      "daily": {
        "items": {
          "$ref": "#/$defs/CockpitSourceBucket"
        },
        "maxItems": 728,
        "type": "array"
      },
      "dailyFrom": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "hourly": {
        "items": {
          "$ref": "#/$defs/CockpitSourceBucket"
        },
        "maxItems": 2884,
        "type": "array"
      },
      "localCounts": {
        "items": {
          "$ref": "#/$defs/CockpitLocalCountSource"
        },
        "maxItems": 16,
        "type": "array"
      },
      "models": {
        "$ref": "#/$defs/CockpitEntityRanking"
      },
      "projects": {
        "$ref": "#/$defs/CockpitProjectRanking"
      },
      "providerHistory": {
        "items": {
          "$ref": "#/$defs/CockpitProviderHistory"
        },
        "maxItems": 128,
        "type": "array"
      },
      "quotaDays": {
        "items": {
          "$ref": "#/$defs/CockpitQuotaDays"
        },
        "maxItems": 128,
        "type": "array"
      },
      "recordingSince": {
        "anyOf": [
          {
            "format": "date-time",
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "sources": {
        "items": {
          "type": "string"
        },
        "maxItems": 4,
        "type": "array",
        "uniqueItems": true
      },
      "subscriptions": {
        "items": {
          "$ref": "#/$defs/CockpitSubscriptionHistory"
        },
        "maxItems": 128,
        "type": "array"
      },
      "tools": {
        "$ref": "#/$defs/CockpitEntityRanking"
      },
      "usage": {
        "$ref": "#/$defs/CockpitUsage"
      },
      "version": {
        "maximum": 1,
        "minimum": 1,
        "type": "integer"
      }
    },
    "required": [
      "version",
      "sources",
      "coverage",
      "recordingSince",
      "subscriptions",
      "models",
      "tools",
      "dailyFrom",
      "daily",
      "hourly",
      "projects",
      "cycles"
    ],
    "type": "object"
  },
  "CockpitHistorySums": {
    "additionalProperties": false,
    "properties": {
      "cacheHitRatio": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "cacheReadTokens": {
        "anyOf": [
          {
            "type": "integer"
          },
          {
            "type": "null"
          }
        ]
      },
      "cacheWriteTokens": {
        "anyOf": [
          {
            "type": "integer"
          },
          {
            "type": "null"
          }
        ]
      },
      "eligibleRequests": {
        "type": "integer"
      },
      "generationTps": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "inputTokens": {
        "anyOf": [
          {
            "type": "integer"
          },
          {
            "type": "null"
          }
        ]
      },
      "observedRequests": {
        "type": "integer"
      },
      "outputTokens": {
        "type": "integer"
      },
      "reasoningTokens": {
        "type": "integer"
      },
      "totalTokens": {
        "type": "integer"
      }
    },
    "required": [
      "inputTokens",
      "outputTokens",
      "cacheReadTokens",
      "cacheWriteTokens",
      "cacheHitRatio",
      "generationTps",
      "observedRequests",
      "eligibleRequests"
    ],
    "type": "object"
  },
  "CockpitLadderBaseline": {
    "additionalProperties": false,
    "properties": {
      "basis": {
        "type": "string"
      },
      "effort": {
        "maxLength": 64,
        "minLength": 1,
        "type": "string"
      }
    },
    "required": [
      "effort",
      "basis"
    ],
    "type": "object"
  },
  "CockpitLastModel": {
    "additionalProperties": false,
    "properties": {
      "approx": {
        "type": "boolean"
      },
      "effort": {
        "type": "string"
      },
      "fast": {
        "type": "boolean"
      },
      "model": {
        "maxLength": 128,
        "minLength": 1,
        "type": "string"
      },
      "modelDisplay": {
        "maxLength": 48,
        "minLength": 1,
        "type": "string"
      }
    },
    "required": [],
    "type": "object"
  },
  "CockpitLocalCountModel": {
    "additionalProperties": false,
    "properties": {
      "model": {
        "maxLength": 128,
        "minLength": 1,
        "type": "string"
      },
      "tokens": {
        "minimum": 0,
        "type": "integer"
      }
    },
    "required": [
      "model",
      "tokens"
    ],
    "type": "object"
  },
  "CockpitLocalCountSource": {
    "additionalProperties": false,
    "properties": {
      "availability": {
        "type": "string"
      },
      "recent30d": {
        "$ref": "#/$defs/CockpitLocalCountWindow"
      },
      "recent7d": {
        "$ref": "#/$defs/CockpitLocalCountWindow"
      },
      "source": {
        "type": "string"
      },
      "subscriptionRef": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ],
        "maxLength": 16,
        "pattern": "^[a-f0-9]{16}$"
      },
      "today": {
        "$ref": "#/$defs/CockpitLocalCountWindow"
      }
    },
    "required": [
      "source",
      "subscriptionRef",
      "availability",
      "today",
      "recent7d",
      "recent30d"
    ],
    "type": "object"
  },
  "CockpitLocalCountWindow": {
    "additionalProperties": false,
    "properties": {
      "measure": {
        "type": "string"
      },
      "models": {
        "items": {
          "$ref": "#/$defs/CockpitLocalCountModel"
        },
        "maxItems": 64,
        "type": "array"
      },
      "tokens": {
        "anyOf": [
          {
            "type": "integer"
          },
          {
            "type": "null"
          }
        ],
        "minimum": 0
      }
    },
    "required": [
      "measure",
      "tokens",
      "models"
    ],
    "type": "object"
  },
  "CockpitMainModel": {
    "additionalProperties": false,
    "properties": {
      "basis": {
        "type": "string"
      },
      "coverage": {
        "type": "string"
      },
      "effort": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "model": {
        "type": "string"
      },
      "name": {
        "type": "string"
      },
      "recommended": {
        "type": "boolean"
      },
      "sessionCount": {
        "minimum": 1,
        "type": "integer"
      },
      "tokenSessionCount": {
        "minimum": 1,
        "type": "integer"
      },
      "totalTokens": {
        "minimum": 1,
        "type": "integer"
      },
      "validUntil": {
        "format": "date-time",
        "type": "string"
      },
      "windowSessionCount": {
        "minimum": 1,
        "type": "integer"
      }
    },
    "required": [
      "model",
      "name",
      "effort",
      "recommended",
      "sessionCount",
      "totalTokens",
      "windowSessionCount",
      "tokenSessionCount",
      "basis",
      "coverage",
      "validUntil"
    ],
    "type": "object"
  },
  "CockpitModelCost": {
    "additionalProperties": false,
    "properties": {
      "approximate": {
        "type": "boolean"
      },
      "estimatedUsd": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ],
        "minimum": 0
      },
      "model": {
        "maxLength": 128,
        "minLength": 1,
        "type": "string"
      },
      "pricedTokens": {
        "minimum": 0,
        "type": "integer"
      },
      "source": {
        "type": "string"
      },
      "trend": {
        "items": {
          "type": "integer"
        },
        "maxItems": 30,
        "type": "array"
      },
      "unpricedTokens": {
        "minimum": 0,
        "type": "integer"
      }
    },
    "required": [
      "model",
      "source",
      "estimatedUsd",
      "pricedTokens",
      "unpricedTokens"
    ],
    "type": "object"
  },
  "CockpitPastQuotaWeeks": {
    "additionalProperties": false,
    "properties": {
      "averageLeft": {
        "maximum": 100,
        "minimum": 1,
        "type": "integer"
      },
      "counted": {
        "maximum": 10,
        "minimum": 0,
        "type": "integer"
      },
      "lasted": {
        "maximum": 10,
        "minimum": 0,
        "type": "integer"
      },
      "ranOut": {
        "maximum": 10,
        "minimum": 0,
        "type": "integer"
      },
      "state": {
        "pattern": "^(some_ran_out|none_ran_out|all_ran_out|insufficient|unavailable)$",
        "type": "string"
      }
    },
    "required": [
      "state",
      "counted",
      "ranOut",
      "lasted"
    ],
    "type": "object"
  },
  "CockpitPeak": {
    "additionalProperties": false,
    "properties": {
      "endsAt": {
        "anyOf": [
          {
            "format": "date-time",
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "rowId": {
        "maxLength": 128,
        "minLength": 1,
        "type": "string"
      },
      "startsAt": {
        "format": "date-time",
        "type": "string"
      },
      "status": {
        "type": "string"
      }
    },
    "required": [
      "rowId",
      "startsAt",
      "endsAt",
      "status"
    ],
    "type": "object"
  },
  "CockpitPlanModels": {
    "additionalProperties": false,
    "properties": {
      "basis": {
        "maxLength": 16,
        "type": "string"
      },
      "generation": {
        "maxLength": 128,
        "type": "string"
      },
      "modelIds": {
        "items": {
          "type": "string"
        },
        "maxItems": 256,
        "minItems": 1,
        "type": "array"
      },
      "planId": {
        "maxLength": 128,
        "minLength": 1,
        "type": "string"
      }
    },
    "required": [
      "planId",
      "basis",
      "modelIds"
    ],
    "type": "object"
  },
  "CockpitProjectRanking": {
    "additionalProperties": false,
    "properties": {
      "recent30d": {
        "items": {
          "$ref": "#/$defs/CockpitRankedProject"
        },
        "maxItems": 10,
        "type": "array"
      },
      "recent7d": {
        "items": {
          "$ref": "#/$defs/CockpitRankedProject"
        },
        "maxItems": 10,
        "type": "array"
      }
    },
    "required": [
      "recent7d",
      "recent30d"
    ],
    "type": "object"
  },
  "CockpitProviderHistory": {
    "additionalProperties": false,
    "properties": {
      "availability": {
        "type": "string"
      },
      "tool": {
        "type": "string"
      }
    },
    "required": [
      "tool",
      "availability"
    ],
    "type": "object"
  },
  "CockpitPublication": {
    "additionalProperties": false,
    "properties": {
      "contractVersion": {
        "maximum": 1,
        "minimum": 1,
        "type": "integer"
      },
      "models": {
        "items": {
          "$ref": "#/$defs/CockpitPublicationModel"
        },
        "maxItems": 3,
        "type": "array"
      },
      "publicationId": {
        "maxLength": 128,
        "minLength": 1,
        "type": "string"
      },
      "publishedAt": {
        "format": "date-time",
        "type": "string"
      },
      "source": {
        "maxLength": 32,
        "minLength": 1,
        "type": "string"
      },
      "speedTiers": {
        "items": {
          "$ref": "#/$defs/CockpitSpeedTier"
        },
        "maxItems": 32,
        "type": "array"
      },
      "truncated": {
        "type": "boolean"
      }
    },
    "required": [
      "contractVersion",
      "publicationId",
      "publishedAt",
      "source",
      "models",
      "truncated"
    ],
    "type": "object"
  },
  "CockpitPublicationEffort": {
    "additionalProperties": false,
    "properties": {
      "aaScore": {
        "type": "number"
      },
      "ability": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "cost": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "effort": {
        "maxLength": 64,
        "minLength": 1,
        "type": "string"
      },
      "label": {
        "maxLength": 64,
        "type": "string"
      },
      "multiplier": {
        "type": "number"
      },
      "provisional": {
        "type": "boolean"
      },
      "star": {
        "type": "boolean"
      },
      "time": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      }
    },
    "required": [
      "effort",
      "label",
      "star",
      "ability",
      "cost",
      "time"
    ],
    "type": "object"
  },
  "CockpitPublicationModel": {
    "additionalProperties": false,
    "properties": {
      "defaultSelected": {
        "type": "boolean"
      },
      "developerId": {
        "maxLength": 128,
        "minLength": 1,
        "type": "string"
      },
      "earlierScore": {
        "$ref": "#/$defs/CockpitEarlierScore"
      },
      "efforts": {
        "items": {
          "$ref": "#/$defs/CockpitPublicationEffort"
        },
        "maxItems": 32,
        "type": "array"
      },
      "id": {
        "maxLength": 128,
        "minLength": 1,
        "type": "string"
      },
      "lineageId": {
        "maxLength": 128,
        "minLength": 1,
        "type": "string"
      },
      "lineageStatus": {
        "maxLength": 16,
        "type": "string"
      },
      "name": {
        "maxLength": 200,
        "minLength": 1,
        "type": "string"
      },
      "recommended": {
        "maxLength": 64,
        "type": "string"
      }
    },
    "required": [
      "id",
      "name",
      "developerId",
      "recommended",
      "efforts"
    ],
    "type": "object"
  },
  "CockpitQueryParams": {
    "additionalProperties": false,
    "properties": {
      "hiddenSubscriptions": {
        "items": {
          "maxLength": 16,
          "pattern": "^[a-f0-9]{16}$",
          "type": "string"
        },
        "maxItems": 128,
        "type": "array",
        "uniqueItems": true
      },
      "redBelow": {
        "enum": [
          10,
          15,
          20,
          25,
          30,
          40
        ],
        "type": "integer"
      }
    },
    "required": [],
    "type": "object"
  },
  "CockpitQuotaDay": {
    "additionalProperties": false,
    "properties": {
      "day": {
        "maxLength": 10,
        "type": "string"
      },
      "since": {
        "format": "date-time",
        "type": "string"
      },
      "state": {
        "enum": [
          "complete",
          "since",
          "nothing_used",
          "no_reading",
          "not_enough_readings"
        ],
        "type": "string"
      },
      "today": {
        "type": "boolean"
      },
      "usedPercent": {
        "maximum": 100,
        "minimum": 0,
        "type": "number"
      }
    },
    "required": [
      "day",
      "state"
    ],
    "type": "object"
  },
  "CockpitQuotaDays": {
    "additionalProperties": false,
    "properties": {
      "days": {
        "items": {
          "$ref": "#/$defs/CockpitQuotaDay"
        },
        "maxItems": 32,
        "type": "array"
      },
      "kind": {
        "enum": [
          "weekly",
          "monthly"
        ],
        "type": "string"
      },
      "subscriptionRef": {
        "maxLength": 16,
        "pattern": "^[a-f0-9]{16}$",
        "type": "string"
      },
      "usedPercent": {
        "maximum": 100,
        "minimum": 0,
        "type": "number"
      },
      "windowId": {
        "maxLength": 160,
        "type": "string"
      }
    },
    "required": [
      "subscriptionRef",
      "kind",
      "windowId",
      "usedPercent",
      "days"
    ],
    "type": "object"
  },
  "CockpitRangeUsage": {
    "additionalProperties": false,
    "properties": {
      "estimatedUsd": {
        "type": "number"
      },
      "state": {
        "type": "string"
      },
      "tokens": {
        "minimum": 0,
        "type": "integer"
      },
      "unit": {
        "type": "string"
      }
    },
    "required": [
      "state",
      "tokens",
      "unit"
    ],
    "type": "object"
  },
  "CockpitRankedEntity": {
    "additionalProperties": false,
    "properties": {
      "name": {
        "type": "string"
      },
      "observedOutputTokens": {
        "type": "integer"
      },
      "observedRequests": {
        "type": "integer"
      },
      "share": {
        "type": "number"
      }
    },
    "required": [
      "name",
      "observedRequests",
      "observedOutputTokens",
      "share"
    ],
    "type": "object"
  },
  "CockpitRankedProject": {
    "additionalProperties": false,
    "properties": {
      "effort": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "label": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "model": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "observedOutputTokens": {
        "type": "integer"
      },
      "ref": {
        "maxLength": 64,
        "type": "string"
      },
      "share": {
        "type": "number"
      }
    },
    "required": [
      "ref",
      "label",
      "model",
      "effort",
      "observedOutputTokens",
      "share"
    ],
    "type": "object"
  },
  "CockpitRecentSession": {
    "additionalProperties": false,
    "properties": {
      "costUsd": {
        "type": "number"
      },
      "effort": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "lastObservedAt": {
        "format": "date-time",
        "type": "string"
      },
      "model": {
        "type": "string"
      },
      "modelApprox": {
        "type": "boolean"
      },
      "modelDisplay": {
        "maxLength": 48,
        "minLength": 1,
        "type": "string"
      },
      "projectKind": {
        "enum": [
          "repo",
          "workspace",
          "independent",
          "home",
          "none"
        ],
        "type": "string"
      },
      "projectLabel": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "projectState": {
        "enum": [
          "named",
          "unnamed",
          "hidden",
          "none"
        ],
        "type": "string"
      },
      "sessionRef": {
        "maxLength": 16,
        "pattern": "^[a-f0-9]{16}$",
        "type": "string"
      },
      "source": {
        "type": "string"
      },
      "subscriptionRef": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ],
        "maxLength": 16,
        "pattern": "^[a-f0-9]{16}$"
      },
      "title": {
        "maxLength": 96,
        "minLength": 1,
        "type": "string"
      },
      "totalTokens": {
        "minimum": 0,
        "type": "integer"
      }
    },
    "required": [
      "sessionRef",
      "source",
      "subscriptionRef",
      "model",
      "effort",
      "projectLabel",
      "lastObservedAt"
    ],
    "type": "object"
  },
  "CockpitResetCount": {
    "additionalProperties": false,
    "properties": {
      "count": {
        "anyOf": [
          {
            "type": "integer"
          },
          {
            "type": "null"
          }
        ]
      },
      "expiresAt": {
        "anyOf": [
          {
            "format": "date-time",
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "kind": {
        "type": "string"
      }
    },
    "required": [
      "kind",
      "count",
      "expiresAt"
    ],
    "type": "object"
  },
  "CockpitSession": {
    "additionalProperties": false,
    "properties": {
      "effort": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "fast": {
        "type": "boolean"
      },
      "lastObservedAt": {
        "format": "date-time",
        "type": "string"
      },
      "liveSpeed": {
        "$ref": "#/$defs/LiveSpeed"
      },
      "model": {
        "type": "string"
      },
      "modelDisplay": {
        "maxLength": 48,
        "minLength": 1,
        "type": "string"
      },
      "observedTotalTokens": {
        "minimum": 0,
        "type": "integer"
      },
      "projectKind": {
        "enum": [
          "repo",
          "workspace",
          "independent",
          "home",
          "none"
        ],
        "type": "string"
      },
      "projectLabel": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "projectState": {
        "enum": [
          "named",
          "unnamed",
          "hidden",
          "none"
        ],
        "type": "string"
      },
      "rate": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "sessionRef": {
        "maxLength": 16,
        "pattern": "^[a-f0-9]{16}$",
        "type": "string"
      },
      "source": {
        "type": "string"
      },
      "startedAt": {
        "format": "date-time",
        "type": "string"
      },
      "state": {
        "type": "string"
      },
      "subscriptionRef": {
        "anyOf": [
          {
            "maxLength": 16,
            "pattern": "^[a-f0-9]{16}$",
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "title": {
        "maxLength": 96,
        "minLength": 1,
        "type": "string"
      }
    },
    "required": [
      "sessionRef",
      "source",
      "subscriptionRef",
      "model",
      "effort",
      "projectLabel",
      "lastObservedAt",
      "state",
      "rate"
    ],
    "type": "object"
  },
  "CockpitSourceBucket": {
    "additionalProperties": false,
    "properties": {
      "at": {
        "maxLength": 32,
        "type": "string"
      },
      "observedOutputTokens": {
        "type": "integer"
      },
      "origin": {
        "type": "string"
      },
      "source": {
        "type": "string"
      }
    },
    "required": [
      "at",
      "source",
      "origin",
      "observedOutputTokens"
    ],
    "type": "object"
  },
  "CockpitSourceHistory": {
    "additionalProperties": false,
    "properties": {
      "bindingBasis": {
        "type": "string"
      },
      "recent30d": {
        "$ref": "#/$defs/CockpitHistorySums"
      },
      "recent7d": {
        "$ref": "#/$defs/CockpitHistorySums"
      },
      "source": {
        "type": "string"
      }
    },
    "required": [
      "source",
      "bindingBasis",
      "recent7d",
      "recent30d"
    ],
    "type": "object"
  },
  "CockpitSpeedBilling": {
    "additionalProperties": false,
    "properties": {
      "account": {
        "maxLength": 32,
        "type": "string"
      },
      "basis": {
        "maxLength": 32,
        "type": "string"
      },
      "billsTo": {
        "maxLength": 32,
        "type": "string"
      },
      "ratio": {
        "type": "number"
      }
    },
    "required": [
      "account",
      "billsTo",
      "basis",
      "ratio"
    ],
    "type": "object"
  },
  "CockpitSpeedEligibility": {
    "additionalProperties": false,
    "properties": {
      "note": {
        "maxLength": 500,
        "type": "string"
      },
      "plans": {
        "items": {
          "type": "string"
        },
        "maxItems": 32,
        "type": "array"
      }
    },
    "required": [
      "plans",
      "note"
    ],
    "type": "object"
  },
  "CockpitSpeedRatio": {
    "additionalProperties": false,
    "properties": {
      "qualifier": {
        "maxLength": 32,
        "type": "string"
      },
      "ratio": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      }
    },
    "required": [
      "ratio",
      "qualifier"
    ],
    "type": "object"
  },
  "CockpitSpeedTier": {
    "additionalProperties": false,
    "properties": {
      "billing": {
        "items": {
          "$ref": "#/$defs/CockpitSpeedBilling"
        },
        "maxItems": 8,
        "type": "array"
      },
      "caveats": {
        "items": {
          "type": "string"
        },
        "maxItems": 16,
        "type": "array"
      },
      "eligibility": {
        "$ref": "#/$defs/CockpitSpeedEligibility"
      },
      "harness": {
        "maxLength": 64,
        "type": "string"
      },
      "id": {
        "maxLength": 128,
        "type": "string"
      },
      "label": {
        "maxLength": 128,
        "type": "string"
      },
      "models": {
        "items": {
          "$ref": "#/$defs/CockpitSpeedTierModel"
        },
        "maxItems": 256,
        "type": "array"
      },
      "sources": {
        "items": {
          "type": "string"
        },
        "maxItems": 16,
        "type": "array"
      },
      "tier": {
        "maxLength": 64,
        "type": "string"
      },
      "toggle": {
        "maxLength": 128,
        "type": "string"
      }
    },
    "required": [
      "id",
      "harness",
      "tier",
      "label",
      "toggle",
      "eligibility",
      "models",
      "billing",
      "caveats",
      "sources"
    ],
    "type": "object"
  },
  "CockpitSpeedTierModel": {
    "additionalProperties": false,
    "properties": {
      "modelId": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ],
        "maxLength": 128
      },
      "speed": {
        "$ref": "#/$defs/CockpitSpeedRatio"
      },
      "vendorModelId": {
        "maxLength": 128,
        "type": "string"
      }
    },
    "required": [
      "vendorModelId",
      "modelId",
      "speed"
    ],
    "type": "object"
  },
  "CockpitSubscription": {
    "additionalProperties": false,
    "properties": {
      "accounts": {
        "items": {
          "$ref": "#/$defs/CockpitAccount"
        },
        "type": "array"
      },
      "subscriptionRef": {
        "maxLength": 16,
        "pattern": "^[a-f0-9]{16}$",
        "type": "string"
      }
    },
    "required": [
      "subscriptionRef",
      "accounts"
    ],
    "type": "object"
  },
  "CockpitSubscriptionDetails": {
    "additionalProperties": false,
    "properties": {
      "credits": {
        "anyOf": [
          {
            "$ref": "#/$defs/CockpitCredits"
          },
          {
            "type": "null"
          }
        ]
      },
      "mainModel": {
        "$ref": "#/$defs/CockpitMainModel"
      },
      "reportedModels": {
        "items": {
          "type": "string"
        },
        "maxItems": 256,
        "type": "array"
      },
      "resetCards": {
        "$ref": "#/$defs/ResetCards"
      },
      "resetCounts": {
        "items": {
          "$ref": "#/$defs/CockpitResetCount"
        },
        "maxItems": 64,
        "type": "array"
      },
      "resetCountsTruncated": {
        "type": "boolean"
      },
      "subscriptionRef": {
        "maxLength": 16,
        "pattern": "^[a-f0-9]{16}$",
        "type": "string"
      },
      "today": {
        "items": {
          "$ref": "#/$defs/CockpitToday"
        },
        "maxItems": 4,
        "type": "array"
      }
    },
    "required": [
      "subscriptionRef",
      "resetCounts",
      "credits",
      "today"
    ],
    "type": "object"
  },
  "CockpitSubscriptionHistory": {
    "additionalProperties": false,
    "properties": {
      "sources": {
        "items": {
          "$ref": "#/$defs/CockpitSourceHistory"
        },
        "maxItems": 4,
        "type": "array"
      },
      "subscriptionRef": {
        "maxLength": 16,
        "pattern": "^[a-f0-9]{16}$",
        "type": "string"
      },
      "usage": {
        "$ref": "#/$defs/CockpitSubscriptionUsage"
      }
    },
    "required": [
      "subscriptionRef",
      "sources"
    ],
    "type": "object"
  },
  "CockpitSubscriptionUsage": {
    "additionalProperties": false,
    "properties": {
      "recent30d": {
        "$ref": "#/$defs/CockpitRangeUsage"
      },
      "recent7d": {
        "$ref": "#/$defs/CockpitRangeUsage"
      },
      "today": {
        "$ref": "#/$defs/CockpitRangeUsage"
      }
    },
    "required": [
      "today",
      "recent7d",
      "recent30d"
    ],
    "type": "object"
  },
  "CockpitToday": {
    "additionalProperties": false,
    "properties": {
      "bindingBasis": {
        "type": "string"
      },
      "generationTps": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "observedOutputTokens": {
        "type": "integer"
      },
      "observedTotalTokens": {
        "minimum": 0,
        "type": "integer"
      },
      "source": {
        "type": "string"
      }
    },
    "required": [
      "source",
      "observedOutputTokens",
      "generationTps",
      "bindingBasis"
    ],
    "type": "object"
  },
  "CockpitTokenShare": {
    "additionalProperties": false,
    "properties": {
      "base": {
        "enum": [
          "all",
          "subscription"
        ],
        "type": "string"
      },
      "percent": {
        "maximum": 100,
        "minimum": 1,
        "type": "integer"
      },
      "state": {
        "enum": [
          "known",
          "under-one-percent",
          "total-incomplete",
          "account-unknown"
        ],
        "type": "string"
      }
    },
    "required": [
      "base",
      "state"
    ],
    "type": "object"
  },
  "CockpitUsage": {
    "additionalProperties": false,
    "properties": {
      "accountingVersion": {
        "minimum": 1,
        "type": "integer"
      },
      "measure": {
        "type": "string"
      },
      "pricingPublicationId": {
        "maxLength": 128,
        "minLength": 1,
        "type": "string"
      },
      "recent30d": {
        "$ref": "#/$defs/CockpitUsageWindow"
      },
      "recent7d": {
        "$ref": "#/$defs/CockpitUsageWindow"
      },
      "today": {
        "$ref": "#/$defs/CockpitUsageWindow"
      }
    },
    "required": [
      "measure",
      "today",
      "recent7d",
      "recent30d"
    ],
    "type": "object"
  },
  "CockpitUsageBinding": {
    "additionalProperties": false,
    "properties": {
      "approximate": {
        "type": "boolean"
      },
      "costUsd": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "pricedTokens": {
        "minimum": 0,
        "type": "integer"
      },
      "reason": {
        "enum": [
          "signed_out_at_read",
          "two_accounts",
          "before_cutoff",
          "imported_without_session",
          "app_not_running"
        ],
        "type": "string"
      },
      "sessions": {
        "minimum": 0,
        "type": "integer"
      },
      "slots": {
        "items": {
          "type": "integer"
        },
        "maxItems": 24,
        "type": "array"
      },
      "source": {
        "type": "string"
      },
      "state": {
        "enum": [
          "bound",
          "unbound",
          "ambiguous"
        ],
        "type": "string"
      },
      "subscriptionRef": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ],
        "maxLength": 16,
        "pattern": "^[a-f0-9]{16}$"
      },
      "tokens": {
        "$ref": "#/$defs/CockpitUsageTokens"
      }
    },
    "required": [
      "source",
      "subscriptionRef",
      "state",
      "sessions",
      "tokens",
      "costUsd",
      "pricedTokens"
    ],
    "type": "object"
  },
  "CockpitUsageOther": {
    "additionalProperties": false,
    "properties": {
      "costState": {
        "enum": [
          "priced",
          "partial",
          "unpriced"
        ],
        "type": "string"
      },
      "costUsd": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "count": {
        "type": "integer"
      },
      "share": {
        "maximum": 1,
        "minimum": 0,
        "type": "number"
      },
      "tokens": {
        "$ref": "#/$defs/CockpitUsageTokens"
      }
    },
    "required": [
      "count",
      "tokens",
      "share",
      "costUsd",
      "costState"
    ],
    "type": "object"
  },
  "CockpitUsageProject": {
    "additionalProperties": false,
    "properties": {
      "costState": {
        "enum": [
          "priced",
          "partial",
          "unpriced"
        ],
        "type": "string"
      },
      "costUsd": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "effort": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "firstObservedAt": {
        "format": "date-time",
        "type": "string"
      },
      "kind": {
        "enum": [
          "repo",
          "workspace",
          "independent",
          "home",
          "none"
        ],
        "type": "string"
      },
      "label": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "lastObservedAt": {
        "format": "date-time",
        "type": "string"
      },
      "model": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "modelApprox": {
        "type": "boolean"
      },
      "ref": {
        "maxLength": 64,
        "type": "string"
      },
      "running": {
        "type": "boolean"
      },
      "sessions": {
        "type": "integer"
      },
      "share": {
        "maximum": 1,
        "minimum": 0,
        "type": "number"
      },
      "sources": {
        "items": {
          "type": "string"
        },
        "maxItems": 16,
        "type": "array"
      },
      "subscriptionRefs": {
        "items": {
          "type": "string"
        },
        "maxItems": 16,
        "type": "array"
      },
      "tokens": {
        "$ref": "#/$defs/CockpitUsageTokens"
      }
    },
    "required": [
      "ref",
      "kind",
      "label",
      "sessions",
      "sources",
      "subscriptionRefs",
      "firstObservedAt",
      "lastObservedAt",
      "running",
      "tokens",
      "share",
      "costUsd",
      "costState",
      "model",
      "modelApprox",
      "effort"
    ],
    "type": "object"
  },
  "CockpitUsageProjectScope": {
    "additionalProperties": false,
    "properties": {
      "models": {
        "items": {
          "$ref": "#/$defs/CockpitUsageScopedModel"
        },
        "maxItems": 128,
        "type": "array"
      },
      "otherModels": {
        "minimum": 0,
        "type": "integer"
      },
      "otherProjects": {
        "minimum": 0,
        "type": "integer"
      },
      "projects": {
        "items": {
          "$ref": "#/$defs/CockpitUsageScopedProject"
        },
        "maxItems": 200,
        "type": "array"
      },
      "sessionCount": {
        "minimum": 0,
        "type": "integer"
      },
      "subscriptionRef": {
        "maxLength": 16,
        "pattern": "^[a-f0-9]{16}$",
        "type": "string"
      }
    },
    "required": [
      "subscriptionRef",
      "sessionCount",
      "projects",
      "otherProjects"
    ],
    "type": "object"
  },
  "CockpitUsageScopedModel": {
    "additionalProperties": false,
    "properties": {
      "effort": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "lastObservedAt": {
        "format": "date-time",
        "type": "string"
      },
      "model": {
        "maxLength": 128,
        "minLength": 1,
        "type": "string"
      },
      "modelDisplay": {
        "maxLength": 48,
        "minLength": 1,
        "type": "string"
      },
      "tokens": {
        "minimum": 0,
        "type": "integer"
      }
    },
    "required": [
      "model",
      "tokens",
      "effort",
      "lastObservedAt"
    ],
    "type": "object"
  },
  "CockpitUsageScopedProject": {
    "additionalProperties": false,
    "properties": {
      "kind": {
        "enum": [
          "repo",
          "workspace",
          "independent",
          "home",
          "none"
        ],
        "type": "string"
      },
      "label": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "sessions": {
        "minimum": 1,
        "type": "integer"
      },
      "tokens": {
        "minimum": 0,
        "type": "integer"
      }
    },
    "required": [
      "kind",
      "label",
      "tokens",
      "sessions"
    ],
    "type": "object"
  },
  "CockpitUsageSession": {
    "additionalProperties": false,
    "properties": {
      "costState": {
        "enum": [
          "priced",
          "partial",
          "unpriced"
        ],
        "type": "string"
      },
      "costUsd": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "effort": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "firstObservedAt": {
        "format": "date-time",
        "type": "string"
      },
      "lastModel": {
        "$ref": "#/$defs/CockpitLastModel"
      },
      "lastObservedAt": {
        "format": "date-time",
        "type": "string"
      },
      "model": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "modelApprox": {
        "type": "boolean"
      },
      "modelDisplay": {
        "maxLength": 48,
        "minLength": 1,
        "type": "string"
      },
      "projectKind": {
        "enum": [
          "repo",
          "workspace",
          "independent",
          "home",
          "none"
        ],
        "type": "string"
      },
      "projectLabel": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "projectRef": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ],
        "maxLength": 64
      },
      "projectState": {
        "enum": [
          "named",
          "unnamed",
          "hidden",
          "none"
        ],
        "type": "string"
      },
      "running": {
        "type": "boolean"
      },
      "sameMinuteNumber": {
        "minimum": 1,
        "type": "integer"
      },
      "sessionRef": {
        "maxLength": 16,
        "pattern": "^[a-f0-9]{16}$",
        "type": "string"
      },
      "share": {
        "maximum": 1,
        "minimum": 0,
        "type": "number"
      },
      "source": {
        "type": "string"
      },
      "subscriptionRef": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ],
        "maxLength": 16,
        "pattern": "^[a-f0-9]{16}$"
      },
      "title": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "titleOrigin": {
        "enum": [
          "named",
          "first-message",
          "unknown"
        ],
        "type": "string"
      },
      "tokenShares": {
        "items": {
          "$ref": "#/$defs/CockpitTokenShare"
        },
        "maxItems": 2,
        "type": "array"
      },
      "tokens": {
        "$ref": "#/$defs/CockpitUsageTokens"
      }
    },
    "required": [
      "sessionRef",
      "source",
      "subscriptionRef",
      "projectRef",
      "projectKind",
      "projectLabel",
      "projectState",
      "title",
      "firstObservedAt",
      "lastObservedAt",
      "running",
      "tokens",
      "share",
      "costUsd",
      "costState",
      "model",
      "modelApprox",
      "effort"
    ],
    "type": "object"
  },
  "CockpitUsageTokens": {
    "additionalProperties": false,
    "properties": {
      "cacheRead": {
        "minimum": 0,
        "type": "integer"
      },
      "cacheWrite": {
        "minimum": 0,
        "type": "integer"
      },
      "complete": {
        "type": "boolean"
      },
      "input": {
        "minimum": 0,
        "type": "integer"
      },
      "output": {
        "minimum": 0,
        "type": "integer"
      },
      "total": {
        "minimum": 0,
        "type": "integer"
      }
    },
    "required": [
      "total",
      "input",
      "output",
      "cacheRead",
      "cacheWrite",
      "complete"
    ],
    "type": "object"
  },
  "CockpitUsageWindow": {
    "additionalProperties": false,
    "properties": {
      "backgroundReview": {
        "anyOf": [
          {
            "$ref": "#/$defs/CockpitBackgroundReview"
          },
          {
            "type": "null"
          }
        ]
      },
      "bindings": {
        "items": {
          "$ref": "#/$defs/CockpitUsageBinding"
        },
        "type": "array"
      },
      "costState": {
        "enum": [
          "priced",
          "partial",
          "unpriced"
        ],
        "type": "string"
      },
      "costUsd": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "otherProjects": {
        "$ref": "#/$defs/CockpitUsageOther"
      },
      "otherSessions": {
        "$ref": "#/$defs/CockpitUsageOther"
      },
      "otherSubscriptionProjects": {
        "minimum": 0,
        "type": "integer"
      },
      "otherUnboundModels": {
        "minimum": 0,
        "type": "integer"
      },
      "projectCount": {
        "type": "integer"
      },
      "projects": {
        "items": {
          "$ref": "#/$defs/CockpitUsageProject"
        },
        "maxItems": 200,
        "type": "array"
      },
      "sessionCount": {
        "type": "integer"
      },
      "sessions": {
        "items": {
          "$ref": "#/$defs/CockpitUsageSession"
        },
        "maxItems": 200,
        "type": "array"
      },
      "subscriptionProjects": {
        "items": {
          "$ref": "#/$defs/CockpitUsageProjectScope"
        },
        "maxItems": 128,
        "type": "array"
      },
      "tokens": {
        "$ref": "#/$defs/CockpitUsageTokens"
      },
      "unboundModels": {
        "items": {
          "$ref": "#/$defs/CockpitUsageScopedModel"
        },
        "maxItems": 128,
        "type": "array"
      }
    },
    "required": [
      "tokens",
      "costUsd",
      "costState",
      "sessionCount",
      "projectCount",
      "projects",
      "sessions",
      "otherProjects",
      "otherSessions",
      "backgroundReview"
    ],
    "type": "object"
  },
  "Credits": {
    "additionalProperties": false,
    "properties": {
      "balance": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "baseline": {
        "minimum": 0,
        "type": "number"
      },
      "baselineSince": {
        "format": "date-time",
        "type": "string"
      },
      "currency": {
        "pattern": "^[A-Z]{3}$",
        "type": "string"
      },
      "displayUntil": {
        "format": "date-time",
        "type": "string"
      },
      "observedAt": {
        "format": "date-time",
        "type": "string"
      },
      "unit": {
        "type": "string"
      }
    },
    "required": [
      "balance",
      "unit"
    ],
    "type": "object"
  },
  "DesktopNotice": {
    "additionalProperties": false,
    "properties": {
      "daysBegun": {
        "minimum": 1,
        "type": "integer"
      },
      "expiresAt": {
        "format": "date-time",
        "type": "string"
      },
      "form": {
        "enum": [
          "deck",
          "glance",
          "diagnostics"
        ],
        "type": "string"
      },
      "id": {
        "maxLength": 32,
        "pattern": "^[a-f0-9]{32}$",
        "type": "string"
      },
      "kind": {
        "enum": [
          "forecast",
          "expiring",
          "stale"
        ],
        "type": "string"
      },
      "runsOutAt": {
        "format": "date-time",
        "type": "string"
      },
      "subscriptionRef": {
        "maxLength": 16,
        "pattern": "^[a-f0-9]{16}$",
        "type": "string"
      },
      "text": {
        "$ref": "#/$defs/Text"
      },
      "textKey": {
        "enum": [
          "quotaTooFast",
          "quotaNearlyOut",
          "quotaFiveHourRunOut",
          "extraResetExpiring",
          "dataStale"
        ],
        "type": "string"
      },
      "usedPercent": {
        "maximum": 100,
        "minimum": 0,
        "type": "number"
      },
      "windowId": {
        "maxLength": 128,
        "type": "string"
      }
    },
    "required": [
      "id",
      "kind",
      "subscriptionRef",
      "textKey",
      "text",
      "form"
    ],
    "type": "object"
  },
  "DisplayEventCandidate": {
    "additionalProperties": false,
    "properties": {
      "at": {
        "format": "date-time",
        "type": "string"
      },
      "dateOnly": {
        "type": "boolean"
      },
      "expiresAt": {
        "format": "date-time",
        "type": "string"
      },
      "kind": {
        "enum": [
          "reset",
          "restore",
          "overage",
          "forecast",
          "announced",
          "confirmed"
        ],
        "type": "string"
      },
      "priority": {
        "maximum": 2,
        "minimum": 0,
        "type": "integer"
      },
      "status": {
        "enum": [
          "confirmed",
          "estimated",
          "announced"
        ],
        "type": "string"
      },
      "windowId": {
        "type": "string"
      }
    },
    "required": [
      "kind",
      "status",
      "priority",
      "at",
      "expiresAt"
    ],
    "type": "object"
  },
  "DisplayMessage": {
    "additionalProperties": false,
    "properties": {
      "args": {
        "$ref": "#/$defs/DisplayMessageArgs"
      },
      "key": {
        "enum": [
          "summary.ready",
          "summary.consentChanged",
          "summary.readersOff",
          "summary.noConsent",
          "summary.noQuota",
          "summary.reading",
          "summary.action"
        ],
        "type": "string"
      }
    },
    "required": [
      "key",
      "args"
    ],
    "type": "object"
  },
  "DisplayMessageArgs": {
    "additionalProperties": false,
    "properties": {
      "action": {
        "$ref": "#/$defs/Text"
      },
      "tools": {
        "$ref": "#/$defs/Text"
      }
    },
    "required": [],
    "type": "object"
  },
  "ExpiryState": {
    "additionalProperties": false,
    "properties": {
      "nextStep": {
        "anyOf": [
          {
            "$ref": "#/$defs/NextStep"
          },
          {
            "type": "null"
          }
        ]
      },
      "reason": {
        "$ref": "#/$defs/Reason"
      },
      "state": {
        "enum": [
          "off",
          "needs_action",
          "needs_consent",
          "pending",
          "unsupported",
          "needs_keychain",
          "failed",
          "empty",
          "stale",
          "fresh"
        ],
        "type": "string"
      }
    },
    "required": [
      "state",
      "reason",
      "nextStep"
    ],
    "type": "object"
  },
  "Failure": {
    "additionalProperties": false,
    "properties": {
      "action": {
        "enum": [
          "open_settings_consent",
          "open_settings_keychain",
          "open_tool",
          "install_runtime",
          "refresh",
          "update_cli",
          "none"
        ],
        "type": "string"
      },
      "at": {
        "format": "date-time",
        "type": "string"
      },
      "class": {
        "enum": [
          "reading",
          "user_must_act",
          "nothing_to_do",
          "not_applicable"
        ],
        "type": "string"
      },
      "code": {
        "enum": [
          "ok",
          "estimated",
          "usage_not_reported",
          "stale_reading",
          "observation_time_unknown",
          "not_read_yet",
          "reader_busy",
          "consent_changed",
          "no_manual_reading",
          "no_usage_windows",
          "never_read",
          "consent_required",
          "consent_denied",
          "consent_outdated",
          "keychain_unset",
          "keychain_denied",
          "keychain_canceled",
          "keychain_not_found",
          "keychain_unavailable",
          "keychain_temporarily_unavailable",
          "keychain_confirmation_needed",
          "login_expired",
          "runtime_missing",
          "update_required",
          "key_missing",
          "tool_not_found",
          "catalogue_retired",
          "http_401",
          "saved_key_refused",
          "key_save_unconfirmed",
          "key_removal_unfinished",
          "unsupported_login",
          "not_signed_in",
          "privacy_blocked",
          "catalogue_off",
          "not_admitted",
          "policy_pending",
          "codexbar_not_audited",
          "codexbar_not_read",
          "codexbar_access_unknown",
          "browser_session_consent_required",
          "no_reader",
          "cleanup_pending",
          "file_missing",
          "file_unreadable",
          "saved_key_waits",
          "file_linked",
          "parse_error",
          "schema_changed",
          "http_403",
          "http_429",
          "http_5xx",
          "network",
          "timeout",
          "not_found",
          "rpc_error",
          "closed",
          "region_refused",
          "codex_custom_provider",
          "team_unsupported",
          "no_plan",
          "unsupported_client",
          "option_rejected",
          "other",
          "readers_off",
          "no_consent",
          "no_dock_rows"
        ],
        "type": "string"
      },
      "nextStep": {
        "$ref": "#/$defs/Text"
      },
      "text": {
        "$ref": "#/$defs/Text"
      }
    },
    "required": [
      "code",
      "at"
    ],
    "type": "object"
  },
  "Hint": {
    "additionalProperties": false,
    "properties": {
      "installCommand": {
        "maxLength": 128,
        "type": "string"
      },
      "installUrl": {
        "maxLength": 128,
        "pattern": "^https://",
        "type": "string"
      },
      "signInCommand": {
        "maxLength": 64,
        "type": "string"
      },
      "text": {
        "$ref": "#/$defs/Text"
      }
    },
    "required": [
      "text"
    ],
    "type": "object"
  },
  "LiveSpeed": {
    "additionalProperties": false,
    "properties": {
      "measuredAt": {
        "format": "date-time",
        "type": "string"
      },
      "short": {
        "$ref": "#/$defs/Text"
      },
      "spoken": {
        "$ref": "#/$defs/Text"
      },
      "state": {
        "enum": [
          "idle",
          "missing",
          "measured"
        ],
        "type": "string"
      },
      "text": {
        "$ref": "#/$defs/Text"
      },
      "tokensPerSecond": {
        "minimum": 0,
        "type": "number"
      },
      "usualTokensPerSecond": {
        "minimum": 0,
        "type": "number"
      }
    },
    "required": [
      "state"
    ],
    "type": "object"
  },
  "ModelScope": {
    "additionalProperties": false,
    "properties": {
      "models": {
        "items": {
          "enum": [
            "gemini-2.5-flash",
            "gemini-2.5-pro",
            "fable",
            "opus",
            "sonnet",
            "unknown"
          ],
          "type": "string"
        },
        "maxItems": 32,
        "minItems": 1,
        "type": "array",
        "uniqueItems": true
      }
    },
    "required": [
      "models"
    ],
    "type": "object"
  },
  "Name": {
    "additionalProperties": false,
    "properties": {
      "en": {
        "type": "string"
      },
      "userAuthored": {
        "type": "boolean"
      },
      "zh": {
        "type": "string"
      }
    },
    "required": [
      "en",
      "zh"
    ],
    "type": "object"
  },
  "NextStep": {
    "additionalProperties": false,
    "properties": {
      "action": {
        "enum": [
          "open_settings_consent",
          "open_settings_keychain",
          "open_tool",
          "install_runtime",
          "refresh",
          "update_cli",
          "none"
        ],
        "type": "string"
      },
      "availableAt": {
        "anyOf": [
          {
            "format": "date-time",
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "disabledReason": {
        "anyOf": [
          {
            "enum": [
              "cooldown",
              "read_only",
              "offline"
            ],
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "hint": {
        "$ref": "#/$defs/Hint"
      },
      "text": {
        "$ref": "#/$defs/Text"
      }
    },
    "required": [
      "action",
      "text"
    ],
    "type": "object"
  },
  "Plan": {
    "additionalProperties": false,
    "properties": {
      "id": {
        "type": "string"
      },
      "name": {
        "anyOf": [
          {
            "$ref": "#/$defs/Name"
          },
          {
            "type": "null"
          }
        ]
      }
    },
    "required": [
      "id"
    ],
    "type": "object"
  },
  "ProposedResetLink": {
    "additionalProperties": false,
    "properties": {
      "type": {
        "enum": [
          "aihot",
          "original",
          "official"
        ],
        "type": "string"
      },
      "url": {
        "maxLength": 2048,
        "pattern": "^https://[A-Za-z0-9.-]+(/[A-Za-z0-9/_-]*)?$",
        "type": "string"
      }
    },
    "required": [
      "type",
      "url"
    ],
    "type": "object"
  },
  "ProposedResetSchedule": {
    "additionalProperties": false,
    "properties": {
      "from": {
        "format": "date-time",
        "type": "string"
      },
      "precision": {
        "enum": [
          "window",
          "date",
          "approximate",
          "deadline"
        ],
        "type": "string"
      },
      "through": {
        "format": "date-time",
        "type": "string"
      }
    },
    "required": [
      "precision",
      "from",
      "through"
    ],
    "type": "object"
  },
  "ProposedResetSource": {
    "additionalProperties": false,
    "properties": {
      "kind": {
        "enum": [
          "publication",
          "aihot-fallback"
        ],
        "type": "string"
      },
      "links": {
        "description": "Present only when the client declares resetEventLinksV1; admitted links come from verified publication URL fields.",
        "items": {
          "$ref": "#/$defs/ProposedResetLink"
        },
        "maxItems": 3,
        "type": "array",
        "uniqueItems": true
      },
      "publicationId": {
        "pattern": "^[a-f0-9]{24}$",
        "type": "string"
      },
      "url": {
        "maxLength": 2048,
        "pattern": "^https://[A-Za-z0-9.-]+(/[A-Za-z0-9._~/%+:-]*)?$",
        "type": "string"
      }
    },
    "required": [
      "kind",
      "publicationId"
    ],
    "type": "object"
  },
  "QuotaAvailabilityNotice": {
    "additionalProperties": false,
    "properties": {
      "detail": {
        "$ref": "#/$defs/Text"
      },
      "heading": {
        "$ref": "#/$defs/Text"
      },
      "priority": {
        "type": "integer"
      },
      "showWithAvailable": {
        "type": "boolean"
      }
    },
    "required": [
      "priority",
      "heading"
    ],
    "type": "object"
  },
  "QuotaBalance": {
    "additionalProperties": false,
    "properties": {
      "amount": {
        "$ref": "#/$defs/Text"
      },
      "label": {
        "$ref": "#/$defs/Text"
      },
      "read": {
        "$ref": "#/$defs/Text"
      }
    },
    "required": [
      "label",
      "amount",
      "read"
    ],
    "type": "object"
  },
  "QuotaCell": {
    "additionalProperties": false,
    "properties": {
      "planWindowId": {
        "type": "string"
      },
      "scoped": {
        "type": "boolean"
      },
      "windowId": {
        "type": "string"
      }
    },
    "required": [],
    "type": "object"
  },
  "QuotaConclusion": {
    "additionalProperties": false,
    "properties": {
      "modelCount": {
        "minimum": 1,
        "type": "integer"
      },
      "payAsYouGo": {
        "type": "boolean"
      },
      "reason": {
        "enum": [
          "just_reset",
          "too_few_readings"
        ],
        "type": "string"
      },
      "returnsAt": {
        "format": "date-time",
        "type": "string"
      },
      "runsOutAt": {
        "format": "date-time",
        "type": "string"
      },
      "span": {
        "$ref": "#/$defs/QuotaSpan"
      },
      "state": {
        "enum": [
          "used_up",
          "model_used_up",
          "runs_out",
          "cannot_tell",
          "lasts"
        ],
        "type": "string"
      },
      "windowId": {
        "maxLength": 160,
        "type": "string"
      }
    },
    "required": [
      "state"
    ],
    "type": "object"
  },
  "QuotaConclusionAt": {
    "additionalProperties": false,
    "properties": {
      "conclusion": {
        "$ref": "#/$defs/QuotaConclusion"
      },
      "from": {
        "format": "date-time",
        "type": "string"
      }
    },
    "required": [
      "from",
      "conclusion"
    ],
    "type": "object"
  },
  "QuotaDisplay": {
    "additionalProperties": false,
    "properties": {
      "availabilityNotice": {
        "$ref": "#/$defs/QuotaAvailabilityNotice"
      },
      "available": {
        "type": "boolean"
      },
      "balance": {
        "$ref": "#/$defs/QuotaBalance"
      },
      "cells": {
        "items": {
          "$ref": "#/$defs/QuotaCell"
        },
        "maxItems": 2,
        "minItems": 2,
        "type": "array"
      },
      "conclusion": {
        "$ref": "#/$defs/QuotaConclusion"
      },
      "events": {
        "items": {
          "$ref": "#/$defs/DisplayEventCandidate"
        },
        "maxItems": 256,
        "type": "array"
      },
      "from": {
        "format": "date-time",
        "type": "string"
      },
      "headline": {
        "$ref": "#/$defs/QuotaHeadline"
      },
      "limitingWindowId": {
        "type": "string"
      },
      "order": {
        "maxLength": 24,
        "type": "string"
      },
      "payAsYouGo": {
        "type": "boolean"
      },
      "readingUsable": {
        "type": "boolean"
      },
      "state": {
        "enum": [
          "consent",
          "failed",
          "stale",
          "used_up",
          "runs_out",
          "normal",
          "none"
        ],
        "type": "string"
      },
      "tightestWindowId": {
        "type": "string"
      },
      "windows": {
        "items": {
          "$ref": "#/$defs/QuotaWindowDisplay"
        },
        "type": "array"
      }
    },
    "required": [
      "state",
      "available",
      "payAsYouGo",
      "readingUsable",
      "order",
      "cells",
      "windows"
    ],
    "type": "object"
  },
  "QuotaHeadline": {
    "additionalProperties": false,
    "properties": {
      "state": {
        "enum": [
          "consent",
          "failed",
          "stale",
          "used_up",
          "runs_out",
          "normal",
          "none"
        ],
        "type": "string"
      },
      "text": {
        "$ref": "#/$defs/Text"
      },
      "windowId": {
        "type": "string"
      }
    },
    "required": [
      "windowId",
      "state",
      "text"
    ],
    "type": "object"
  },
  "QuotaSpan": {
    "additionalProperties": false,
    "properties": {
      "count": {
        "minimum": 1,
        "type": "integer"
      },
      "unit": {
        "enum": [
          "hours",
          "days"
        ],
        "type": "string"
      }
    },
    "required": [
      "count",
      "unit"
    ],
    "type": "object"
  },
  "QuotaWindowDisplay": {
    "additionalProperties": false,
    "properties": {
      "conclusion": {
        "$ref": "#/$defs/QuotaConclusion"
      },
      "id": {
        "type": "string"
      },
      "runsOutAt": {
        "format": "date-time",
        "type": "string"
      },
      "state": {
        "enum": [
          "consent",
          "failed",
          "stale",
          "used_up",
          "runs_out",
          "normal",
          "none"
        ],
        "type": "string"
      }
    },
    "required": [
      "id",
      "state"
    ],
    "type": "object"
  },
  "Reason": {
    "additionalProperties": false,
    "properties": {
      "class": {
        "enum": [
          "reading",
          "user_must_act",
          "nothing_to_do",
          "not_applicable"
        ],
        "type": "string"
      },
      "code": {
        "enum": [
          "ok",
          "estimated",
          "usage_not_reported",
          "stale_reading",
          "observation_time_unknown",
          "not_read_yet",
          "reader_busy",
          "consent_changed",
          "no_manual_reading",
          "no_usage_windows",
          "never_read",
          "consent_required",
          "consent_denied",
          "consent_outdated",
          "keychain_unset",
          "keychain_denied",
          "keychain_canceled",
          "keychain_not_found",
          "keychain_unavailable",
          "keychain_temporarily_unavailable",
          "keychain_confirmation_needed",
          "login_expired",
          "runtime_missing",
          "update_required",
          "key_missing",
          "tool_not_found",
          "catalogue_retired",
          "http_401",
          "saved_key_refused",
          "key_save_unconfirmed",
          "key_removal_unfinished",
          "unsupported_login",
          "not_signed_in",
          "privacy_blocked",
          "catalogue_off",
          "not_admitted",
          "policy_pending",
          "codexbar_not_audited",
          "codexbar_not_read",
          "codexbar_access_unknown",
          "browser_session_consent_required",
          "no_reader",
          "cleanup_pending",
          "file_missing",
          "file_unreadable",
          "saved_key_waits",
          "file_linked",
          "parse_error",
          "schema_changed",
          "http_403",
          "http_429",
          "http_5xx",
          "network",
          "timeout",
          "not_found",
          "rpc_error",
          "closed",
          "region_refused",
          "codex_custom_provider",
          "team_unsupported",
          "no_plan",
          "unsupported_client",
          "option_rejected",
          "other",
          "readers_off",
          "no_consent",
          "no_dock_rows"
        ],
        "type": "string"
      },
      "lastCause": {
        "enum": [
          "ok",
          "estimated",
          "usage_not_reported",
          "stale_reading",
          "observation_time_unknown",
          "not_read_yet",
          "reader_busy",
          "consent_changed",
          "no_manual_reading",
          "no_usage_windows",
          "never_read",
          "consent_required",
          "consent_denied",
          "consent_outdated",
          "keychain_unset",
          "keychain_denied",
          "keychain_canceled",
          "keychain_not_found",
          "keychain_unavailable",
          "keychain_temporarily_unavailable",
          "keychain_confirmation_needed",
          "login_expired",
          "runtime_missing",
          "update_required",
          "key_missing",
          "tool_not_found",
          "catalogue_retired",
          "http_401",
          "saved_key_refused",
          "key_save_unconfirmed",
          "key_removal_unfinished",
          "unsupported_login",
          "not_signed_in",
          "privacy_blocked",
          "catalogue_off",
          "not_admitted",
          "policy_pending",
          "codexbar_not_audited",
          "codexbar_not_read",
          "codexbar_access_unknown",
          "browser_session_consent_required",
          "no_reader",
          "cleanup_pending",
          "file_missing",
          "file_unreadable",
          "saved_key_waits",
          "file_linked",
          "parse_error",
          "schema_changed",
          "http_403",
          "http_429",
          "http_5xx",
          "network",
          "timeout",
          "not_found",
          "rpc_error",
          "closed",
          "region_refused",
          "codex_custom_provider",
          "team_unsupported",
          "no_plan",
          "unsupported_client",
          "option_rejected",
          "other",
          "readers_off",
          "no_consent",
          "no_dock_rows"
        ],
        "type": "string"
      },
      "text": {
        "$ref": "#/$defs/Text"
      }
    },
    "required": [
      "code",
      "text"
    ],
    "type": "object"
  },
  "ResetArrival": {
    "additionalProperties": false,
    "properties": {
      "arrivedAt": {
        "format": "date-time",
        "type": "string"
      },
      "state": {
        "enum": [
          "arrived",
          "not_arrived",
          "cannot_tell"
        ],
        "type": "string"
      },
      "subscriptionRef": {
        "maxLength": 160,
        "type": "string"
      }
    },
    "required": [
      "subscriptionRef",
      "state"
    ],
    "type": "object"
  },
  "ResetCardItem": {
    "additionalProperties": false,
    "properties": {
      "expiresAt": {
        "anyOf": [
          {
            "format": "date-time",
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "id": {
        "maxLength": 64,
        "pattern": "^[a-f0-9]{64}$",
        "type": "string"
      }
    },
    "required": [
      "id",
      "expiresAt"
    ],
    "type": "object"
  },
  "ResetCardSource": {
    "additionalProperties": false,
    "properties": {
      "observedAt": {
        "format": "date-time",
        "type": "string"
      },
      "source": {
        "type": "string"
      }
    },
    "required": [
      "source",
      "observedAt"
    ],
    "type": "object"
  },
  "ResetCards": {
    "additionalProperties": false,
    "properties": {
      "count": {
        "anyOf": [
          {
            "type": "integer"
          },
          {
            "type": "null"
          }
        ],
        "maximum": 10000,
        "minimum": 0
      },
      "earliestExpiresAt": {
        "format": "date-time",
        "type": "string"
      },
      "items": {
        "items": {
          "$ref": "#/$defs/ResetCardItem"
        },
        "maxItems": 64,
        "type": "array"
      },
      "sources": {
        "items": {
          "$ref": "#/$defs/ResetCardSource"
        },
        "maxItems": 16,
        "type": "array"
      },
      "state": {
        "type": "string"
      },
      "truncated": {
        "type": "boolean"
      }
    },
    "required": [
      "state",
      "count",
      "truncated",
      "sources"
    ],
    "type": "object"
  },
  "ResetEvent": {
    "additionalProperties": false,
    "properties": {
      "arrivals": {
        "items": {
          "$ref": "#/$defs/ResetArrival"
        },
        "maxItems": 128,
        "type": "array"
      },
      "confirmedAt": {
        "description": "Confirmed events only: the publication's confirmation time, or when the CLI first read the confirmation (see confirmedAtBasis).",
        "format": "date-time",
        "type": "string"
      },
      "confirmedAtBasis": {
        "enum": [
          "published",
          "observed",
          "firstSeen"
        ],
        "type": "string"
      },
      "confirms": {
        "pattern": "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$",
        "type": "string"
      },
      "expiresAt": {
        "format": "date-time",
        "type": "string"
      },
      "id": {
        "pattern": "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$",
        "type": "string"
      },
      "kind": {
        "description": "reset_credit: extra resets were issued (news, not a window restart); direct_reset: usage limits reset. Absent from older producers, read as direct_reset.",
        "enum": [
          "reset_credit",
          "direct_reset"
        ],
        "type": "string"
      },
      "planIds": {
        "items": {
          "pattern": "^[a-z][a-z0-9-]{0,47}$",
          "type": "string"
        },
        "maxItems": 32,
        "minItems": 1,
        "type": "array",
        "uniqueItems": true
      },
      "provider": {
        "pattern": "^[a-z][a-z0-9-]{0,47}$",
        "type": "string"
      },
      "publishedAt": {
        "format": "date-time",
        "type": "string"
      },
      "rowId": {
        "pattern": "^[a-z][a-z0-9-]{0,47}$",
        "type": "string"
      },
      "schedule": {
        "$ref": "#/$defs/ProposedResetSchedule"
      },
      "source": {
        "$ref": "#/$defs/ProposedResetSource"
      },
      "status": {
        "enum": [
          "announced",
          "confirmed"
        ],
        "type": "string"
      },
      "version": {
        "enum": [
          1
        ],
        "type": "integer"
      }
    },
    "required": [
      "version",
      "id",
      "rowId",
      "status",
      "publishedAt",
      "expiresAt",
      "source",
      "provider"
    ],
    "type": "object"
  },
  "Row": {
    "additionalProperties": false,
    "properties": {
      "accounts": {
        "items": {
          "$ref": "#/$defs/Account"
        },
        "type": "array"
      },
      "consent": {
        "enum": [
          "allowed",
          "implicit",
          "denied",
          "unset",
          "not_required",
          "retired"
        ],
        "type": "string"
      },
      "expiresAt": {
        "anyOf": [
          {
            "format": "date-time",
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "id": {
        "type": "string"
      },
      "kind": {
        "enum": [
          "tool",
          "declared"
        ],
        "type": "string"
      },
      "localUsage": {
        "maxLength": 32,
        "type": "string"
      },
      "name": {
        "$ref": "#/$defs/Name"
      },
      "nextStep": {
        "anyOf": [
          {
            "$ref": "#/$defs/NextStep"
          },
          {
            "type": "null"
          }
        ]
      },
      "order": {
        "type": "integer"
      },
      "quotaDisplay": {
        "items": {
          "$ref": "#/$defs/QuotaDisplay"
        },
        "maxItems": 24,
        "type": "array"
      },
      "reason": {
        "$ref": "#/$defs/Reason"
      },
      "refreshNotBefore": {
        "anyOf": [
          {
            "anyOf": [
              {
                "format": "date-time",
                "type": "string"
              },
              {
                "type": "null"
              }
            ]
          },
          {
            "type": "null"
          }
        ]
      },
      "state": {
        "enum": [
          "off",
          "needs_action",
          "needs_consent",
          "pending",
          "unsupported",
          "needs_keychain",
          "failed",
          "empty",
          "stale",
          "fresh"
        ],
        "type": "string"
      },
      "stateAfterExpiry": {
        "anyOf": [
          {
            "$ref": "#/$defs/ExpiryState"
          },
          {
            "type": "null"
          }
        ]
      },
      "surfaces": {
        "items": {
          "enum": [
            "dock",
            "menu",
            "settings"
          ],
          "type": "string"
        },
        "type": "array"
      },
      "vendorKey": {
        "anyOf": [
          {
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      }
    },
    "required": [
      "id",
      "kind",
      "order",
      "name",
      "vendorKey",
      "surfaces",
      "consent",
      "state",
      "reason",
      "nextStep",
      "accounts",
      "expiresAt",
      "stateAfterExpiry"
    ],
    "type": "object"
  },
  "RowsProjection": {
    "additionalProperties": false,
    "properties": {
      "desktopNotices": {
        "items": {
          "$ref": "#/$defs/DesktopNotice"
        },
        "maxItems": 128,
        "type": "array"
      },
      "forecasts": {
        "items": {
          "$ref": "#/$defs/CockpitForecast"
        },
        "maxItems": 128,
        "type": "array"
      },
      "publicationState": {
        "enum": [
          "absent",
          "stale",
          "rejected",
          "current"
        ],
        "type": "string"
      },
      "resetEvents": {
        "items": {
          "$ref": "#/$defs/ResetEvent"
        },
        "maxItems": 64,
        "type": "array",
        "uniqueItems": true
      },
      "rows": {
        "items": {
          "$ref": "#/$defs/Row"
        },
        "type": "array"
      },
      "rowsSummary": {
        "$ref": "#/$defs/RowsSummary"
      },
      "rowsVersion": {
        "type": "integer"
      },
      "unread": {
        "$ref": "#/$defs/UnreadState"
      }
    },
    "required": [
      "rowsVersion",
      "rows",
      "rowsSummary"
    ],
    "type": "object"
  },
  "RowsSummary": {
    "additionalProperties": false,
    "properties": {
      "nextStep": {
        "anyOf": [
          {
            "$ref": "#/$defs/NextStep"
          },
          {
            "type": "null"
          }
        ]
      },
      "reason": {
        "$ref": "#/$defs/Reason"
      },
      "state": {
        "enum": [
          "ok",
          "readers_off",
          "no_consent",
          "empty",
          "pending"
        ],
        "type": "string"
      },
      "text": {
        "$ref": "#/$defs/Text"
      }
    },
    "required": [
      "state",
      "reason",
      "text",
      "nextStep"
    ],
    "type": "object"
  },
  "Text": {
    "additionalProperties": false,
    "properties": {
      "en": {
        "type": "string"
      },
      "zh": {
        "type": "string"
      }
    },
    "required": [
      "en",
      "zh"
    ],
    "type": "object"
  },
  "UnreadRecord": {
    "additionalProperties": false,
    "properties": {
      "expiresAt": {
        "format": "date-time",
        "type": "string"
      },
      "id": {
        "maxLength": 32,
        "pattern": "^[a-f0-9]{32}$",
        "type": "string"
      },
      "severity": {
        "enum": [
          "warning",
          "critical"
        ],
        "type": "string"
      },
      "source": {
        "maxLength": 32,
        "minLength": 1,
        "type": "string"
      },
      "subscriptionRef": {
        "maxLength": 16,
        "pattern": "^[a-f0-9]{16}$",
        "type": "string"
      },
      "windowId": {
        "maxLength": 128,
        "minLength": 1,
        "type": "string"
      }
    },
    "required": [
      "id",
      "source",
      "subscriptionRef",
      "windowId",
      "severity",
      "expiresAt"
    ],
    "type": "object"
  },
  "UnreadState": {
    "additionalProperties": false,
    "properties": {
      "records": {
        "items": {
          "$ref": "#/$defs/UnreadRecord"
        },
        "maxItems": 128,
        "type": "array"
      }
    },
    "required": [
      "records"
    ],
    "type": "object"
  },
  "WidgetRefill": {
    "additionalProperties": false,
    "properties": {
      "at": {
        "format": "date-time",
        "type": "string"
      },
      "fromEmpty": {
        "type": "boolean"
      },
      "windowId": {
        "maxLength": 160,
        "type": "string"
      }
    },
    "required": [
      "windowId",
      "at"
    ],
    "type": "object"
  },
  "Window": {
    "additionalProperties": false,
    "properties": {
      "current": {
        "type": "boolean"
      },
      "displayEnds": {
        "enum": [
          "reset",
          "retention"
        ],
        "type": "string"
      },
      "displayUntil": {
        "format": "date-time",
        "type": "string"
      },
      "durationSeconds": {
        "anyOf": [
          {
            "type": "integer"
          },
          {
            "type": "null"
          }
        ]
      },
      "expiresAt": {
        "format": "date-time",
        "type": "string"
      },
      "full": {
        "type": "boolean"
      },
      "id": {
        "type": "string"
      },
      "label": {
        "$ref": "#/$defs/Text"
      },
      "limitKey": {
        "type": "string"
      },
      "mcpRemaining": {
        "anyOf": [
          {
            "type": "integer"
          },
          {
            "type": "null"
          }
        ],
        "minimum": 0
      },
      "modelScope": {
        "$ref": "#/$defs/ModelScope"
      },
      "nextChangeAt": {
        "format": "date-time",
        "type": "string"
      },
      "observedAt": {
        "anyOf": [
          {
            "format": "date-time",
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "poolKey": {
        "type": "string"
      },
      "remainingPercent": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ]
      },
      "resetMode": {
        "enum": [
          "fixed",
          "rolling",
          "unknown"
        ],
        "type": "string"
      },
      "resetsAt": {
        "anyOf": [
          {
            "format": "date-time",
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      },
      "role": {
        "enum": [
          "session",
          "daily",
          "weekly",
          "monthly",
          "other"
        ],
        "type": "string"
      },
      "source": {
        "enum": [
          "local_history",
          "runtime",
          "saved_login",
          "api_key",
          "other"
        ],
        "type": "string"
      },
      "usedCredits": {
        "anyOf": [
          {
            "type": "number"
          },
          {
            "type": "null"
          }
        ],
        "minimum": 0
      },
      "validUntil": {
        "anyOf": [
          {
            "format": "date-time",
            "type": "string"
          },
          {
            "type": "null"
          }
        ]
      }
    },
    "required": [
      "id",
      "role",
      "durationSeconds",
      "label",
      "limitKey",
      "poolKey",
      "resetMode",
      "remainingPercent",
      "resetsAt",
      "observedAt",
      "current",
      "validUntil"
    ],
    "type": "object"
  }
};

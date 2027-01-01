// SPDX-License-Identifier: MIT
import * as catalogue from '../../../generated/catalogue.js';
import type { Appearance } from '../../bridge.js';
import { teCopy, tePageNames } from './common.js';
import { teUsageWords } from './usage.js';

function sessionWords(locale: Appearance['locale']) {
  // The left and right columns read from top to bottom in the same order as the detail fields.
  const [project, tool, model, status] = catalogue.whereDetailFields(locale).split(' · ');
  return {
    project, tool, model, status, projects: catalogue.whereProjects(locale),
    speed: teCopy[locale].speed, usage: tePageNames[locale][1], records: catalogue.whereRecords(locale),
    noToday: teUsageWords[locale].noToday,
    unknownAccount: catalogue.whereUnknownAccount(locale), tokenUnit: catalogue.whereTokenUnit(locale),
    listed: catalogue.whereListed(locale),
    unlistedModel: catalogue.whereUnlistedModel(locale),
    unknownModel: catalogue.whereUnknownModel(locale),
    noLinkedSessions: catalogue.whereNoLinkedSessions(locale),
    localUnattributed: catalogue.whereLocalUnattributed(locale),
    tokens: catalogue.whereTokens(locale),
    independent: catalogue.whereIndependent(locale),
    home: catalogue.whereHome(locale),
    unnamed: catalogue.whereUnnamed(locale),
    hidden: catalogue.whereHidden(locale),
    running: catalogue.whereRunning(locale),
    projectTotalsUnavailable: catalogue.whereProjectTotalsUnavailable(locale),
    noSessions: catalogue.whereNoSessions(locale),
    noProjects: catalogue.whereNoProjects(locale),
    noConfirmedProjects: catalogue.whereNoConfirmedProjects(locale),
    zeroConfirmed: catalogue.whereZeroConfirmed(locale),
    quotaUnboundHistory: catalogue.whereQuotaUnboundHistory(locale),
    unboundHistory: catalogue.whereUnboundHistory(locale),
    mixedReasons: catalogue.whereMixedReasons(locale),
    moreProjects: catalogue.whereMoreProjects(locale),
    oneSession: catalogue.whereOneSession(locale),
    oneProject: catalogue.whereOneProject(locale),
    oneOtherProject: catalogue.whereOneOtherProject(locale),
    oneSessionNotListed: catalogue.whereOneSessionNotListed(locale),
    sessionsMayBeUnlisted: catalogue.whereSessionsMayBeUnlisted(locale),
  };
}

export const teWhereWords = {
  en: {
    ...sessionWords('en'),
    moreSessions: 'More not listed', noProject: 'No project',
    allCount: "All {count}",
    last: "{at} ago", count: "{n} sessions", countSeparator: " · ",
    unboundOne: catalogue.whereUnboundOne('en'), unboundCount: (n: number) => catalogue.whereUnboundCount('en', { n: String(n) }),
    bindingReasons: { signed_out_at_read: "No account was verified when read.", two_accounts: "Two accounts used the same session.", before_cutoff: "The records predate account verification.", imported_without_session: "The import lacks a session ID." },
    unboundAtLeast: (n: number) => n === 1 ? catalogue.whereUnboundAtLeastOne('en') : catalogue.whereUnboundAtLeast('en', { count: String(n) }),
    projectCount: "{n} projects", otherProjects: "{n} other projects",
    sessionsNotListed: "{n} not listed",
    listedSessionCount: "{count} listed",
  },
  "zh-CN": {
    ...sessionWords('zh-CN'),
    moreSessions: '还有会话未列出', noProject: '没有项目',
    allCount: "全部 {count} 个",
    last: "{at}前",
    count: "{n} 个会话", countSeparator: " ",
    unboundOne: catalogue.whereUnboundOne('zh-CN'), unboundCount: (n: number) => catalogue.whereUnboundCount('zh-CN', { n: String(n) }),
    bindingReasons: { signed_out_at_read: "读取时没有已验证的账号。", two_accounts: "同一会话使用过两个账号。", before_cutoff: "记录早于账号验证。", imported_without_session: "导入的记录缺少会话编号。" },
    unboundAtLeast: (n: number) => n === 1 ? catalogue.whereUnboundAtLeastOne('zh-CN') : catalogue.whereUnboundAtLeast('zh-CN', { count: String(n) }),
    projectCount: "{n} 个项目", otherProjects: "其余 {n} 个项目",
    sessionsNotListed: "{n} 个会话未列出",
    listedSessionCount: "已列出 {count}",
  },
} as const;

export function unconfirmedReason(locale: keyof typeof teWhereWords, bindings: readonly { reason?: string }[]) {
  const words = teWhereWords[locale];
  const reasons = new Set(bindings.map(binding => binding.reason));
  const reason = bindings[0]?.reason as keyof typeof words.bindingReasons;
  return reasons.size === 1 && words.bindingReasons[reason] || words.mixedReasons;
}

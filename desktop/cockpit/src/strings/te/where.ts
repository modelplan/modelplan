// SPDX-License-Identifier: MIT
import { usageExcludedAppNotRunning, usageExcludedOtherReasons } from '../../../generated/catalogue.js';

export const teWhereWords = {
  en: {
    unlistedModel: ' · Unlisted', unknownModel: 'Unknown model', noLinkedSessions: "No session details recorded",
    localUnattributed: "Local counts cannot be linked to an account’s sessions (unattributed).", allCount: "All {count}", status: "Status", tokens: "Tokens", model: "Model",
    independent: "Independent chats", home: "Home folder", noProject: "No project", unnamed: "Unnamed project",
    hidden: "Project name hidden", running: "Running", last: "{at} ago", elapsed: (_minutes: number, span: string) => span, count: "{n} sessions", oneSession: "1 session", countSeparator: " · ", activeCount: "{n} running", activeFirstCount: "{n} running first", projectTotalsUnavailable: "Project totals unavailable",
    listed: "From the listed sessions", noSessions: "No sessions recorded", noToday: "Nothing recorded today yet", noProjects: "No projects recorded", noConfirmedProjects: "No confirmed projects",
    zeroConfirmed: "0 confirmed sessions", quotaUnboundHistory: "History can’t be linked to an account", unboundHistory: "Records without an account",
    bindingReasons: { signed_out_at_read: "No account was verified when read.", two_accounts: "Two accounts used the same session.", before_cutoff: "The records predate account verification.", imported_without_session: "The import lacks a session ID." },
    mixedReasons: "The records lack a single verified account.",
    moreSessions: "More not listed", moreProjects: "More projects fall outside this list",
    projectCount: "{n} projects", oneProject: "1 project", otherProjects: "{n} other projects", oneOtherProject: "1 other project", idle: "All idle",
    oneSessionNotListed: "1 not listed", sessionsNotListed: "{n} not listed",
    sessionsMayBeUnlisted: "May not be all", listedSessionCount: "{count} listed",
  },
  "zh-CN": {
    unlistedModel: ' · 未收录', unknownModel: '未知模型', noLinkedSessions: "没有会话明细",
    localUnattributed: "本地计数无法归到账号的会话。", allCount: "全部 {count} 个", status: "状态", tokens: "token", model: "模型",
    independent: "独立对话", home: "主目录", noProject: "没有项目", unnamed: "未命名项目",
    hidden: "项目名已隐藏", running: "运行中", last: "{at}前",
    elapsed: (minutes: number, span: string) => minutes >= 1440 ? `${Math.floor(minutes / 1440)} 天` : minutes >= 60 ? `${Math.floor(minutes / 60)} 小时` : span, count: "{n} 个会话", oneSession: "1 个会话", countSeparator: " ", activeCount: "运行中 {n} 个", activeFirstCount: "运行中的 {n} 个排在前面", projectTotalsUnavailable: "没有项目合计",
    listed: "按列表中的会话统计", noSessions: "没有会话记录", noToday: "还没有今天的记录", noProjects: "没有项目记录", noConfirmedProjects: "没有已确认的项目",
    zeroConfirmed: "0 个已确认会话", quotaUnboundHistory: "分不清历史属于哪个账号", unboundHistory: "没对上账号的记录",
    bindingReasons: { signed_out_at_read: "读取时没有已验证的账号。", two_accounts: "同一会话使用过两个账号。", before_cutoff: "记录早于账号验证。", imported_without_session: "导入的记录缺少会话编号。" },
    mixedReasons: "无法确认记录属于同一个已验证的账号。",
    moreSessions: "还有会话未列出", moreProjects: "还有项目未列出",
    projectCount: "{n} 个项目", oneProject: "1 个项目", otherProjects: "其余 {n} 个项目", oneOtherProject: "其余 1 个项目", idle: "都空闲",
    oneSessionNotListed: "1 个会话未列出", sessionsNotListed: "{n} 个会话未列出",
    sessionsMayBeUnlisted: "可能还有会话没列出", listedSessionCount: "已列出 {count}",
  },
} as const;

type UnboundBinding = { reason?: string; sessions: number };
const sessionsByReason = (bindings: readonly UnboundBinding[]) => {
  const sessions = new Map<string | undefined, number>();
  for (const { reason, sessions: count } of bindings) sessions.set(reason, (sessions.get(reason) ?? 0) + count);
  return sessions;
};

// The order that decides between reasons with equally many sessions: the app not running, then the order of the other
// sentences above, then a reason this page has no sentence for.
const reasonRank = (reason?: string) => {
  if (reason === 'app_not_running') return -1;
  const rank = Object.keys(teWhereWords.en.bindingReasons).indexOf(reason ?? '');
  return rank < 0 ? Number.MAX_SAFE_INTEGER : rank;
};

// True when no other reason left out more sessions than the app not running.
export function appNotRunningLeads(bindings: readonly UnboundBinding[]) {
  const sessions = sessionsByReason(bindings);
  const absent = sessions.get('app_not_running') ?? 0;
  return absent > 0 && [...sessions.values()].every(count => count <= absent);
}

// Whole sentences set one after another, as each language writes them.
export const joinSentences = (locale: keyof typeof teWhereWords, sentences: readonly string[]) =>
  sentences.filter(Boolean).join(locale === 'en' ? ' ' : '');

// The line for records without an account: the most frequent reason's sentence, then how many sessions have another.
export function unconfirmedReason(locale: keyof typeof teWhereWords, bindings: readonly UnboundBinding[]) {
  const words = teWhereWords[locale];
  const wording = (reason?: string) => reason === 'app_not_running' ? usageExcludedAppNotRunning(locale) :
    words.bindingReasons[reason as keyof typeof words.bindingReasons] || words.mixedReasons;
  const sessions = sessionsByReason(bindings);
  if (sessions.size === 1) return wording(bindings[0]!.reason);
  const ranked = [...sessions].filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1] || reasonRank(a[0]) - reasonRank(b[0]));
  // With no session to count, nothing says which sentence leads.
  if (!ranked.length) return words.mixedReasons;
  const lead = wording(ranked[0]![0]);
  const others = ranked.slice(1).reduce((sum, [, count]) => sum + count, 0);
  return others ? joinSentences(locale, [lead, usageExcludedOtherReasons(locale, { count: others })]) : lead;
}

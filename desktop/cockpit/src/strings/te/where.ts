// SPDX-License-Identifier: MIT
export const teWhereWords = {
  en: {
    unlistedModel: ' · Unlisted', unknownModel: 'Unknown model', noLinkedSessions: 'Sessions can’t be linked to an account',
    allCount: "All {count}", sessions: "Sessions", projects: "Projects", tokens: "Tokens", model: "Model",
    independent: "Independent chats", home: "Home folder", noProject: "No project", unnamed: "Unnamed project",
    hidden: "Project name hidden", running: "Running", last: "{at} ago", count: "{n} sessions", oneSession: "1 session", countSeparator: " · ", activeCount: "{n} running", projectTotalsUnavailable: "Project totals unavailable",
    listed: "From the listed sessions", noSessions: "No sessions recorded", noToday: "Nothing recorded today yet", noProjects: "No projects recorded",
    unboundZCode: "ZCode history can’t be linked to an account", unboundOne: "1 unassigned session",
    unboundCount: "{n} unassigned sessions", unboundAtLeast: "At least {n} unassigned sessions",
    moreSessions: "More sessions fall outside this list", moreProjects: "More projects fall outside this list",
    oneSessionNotListed: "1 session not listed", sessionsNotListed: "{n} sessions not listed",
    sessionsMayBeUnlisted: "This page may have unlisted sessions", listedSessionCount: "{count} listed",
  },
  "zh-CN": {
    unlistedModel: ' · 未收录', unknownModel: '未知型号', noLinkedSessions: '会话无法归到账号',
    allCount: "全部 {count} 家", sessions: "会话", projects: "项目", tokens: "token", model: "型号",
    independent: "独立对话", home: "主目录", noProject: "没有项目", unnamed: "未命名项目",
    hidden: "项目名已隐藏", running: "运行中", last: "{at}前", count: "{n} 个会话", oneSession: "1 个会话", countSeparator: " ", activeCount: "运行中 {n} 个", projectTotalsUnavailable: "暂无项目合计",
    listed: "按列表中的会话统计", noSessions: "没有会话记录", noToday: "还没有今天的记录", noProjects: "没有项目记录",
    unboundZCode: "ZCode 历史无法归到账号", unboundOne: "1 个会话未归属",
    unboundCount: "{n} 个会话未归属", unboundAtLeast: "至少 {n} 个会话未归属",
    moreSessions: "还有会话未列出", moreProjects: "还有项目未列出",
    oneSessionNotListed: "1 个会话未列出", sessionsNotListed: "{n} 个会话未列出",
    sessionsMayBeUnlisted: "本页可能还有会话未列出", listedSessionCount: "已列出 {count}",
  },
} as const;

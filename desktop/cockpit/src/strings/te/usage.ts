// SPDX-License-Identifier: MIT
import { consentWaiting } from '../../../generated/catalogue.js';
export const teUsageWords = {
  en: {
    now: "Today",
    toolWide: "all use on this Mac",
    allCount: "All {count}", allTotal: "All {count}",
    asOf: "As of {date}", since: "Since {date}", recordedSince: "Recorded since {date}",
    share: "Share ", estimate: "est.",
    hourly: "Hourly", daily: "Daily", noRecord: "No record",
    historyConsent: "Allow local history in Settings", historyMissing: "Local history not found", historyFormat: "Local history format is not supported", historyUnavailable: "Local history is unavailable", historyPending: "Waiting for local history", historyPartial: "Local history is incomplete", historyEmpty: "No local records in the last 30 days", historyNotCounted: "Local history has records that these totals do not count yet", historyNotOffered: "ModelPlan cannot read local usage for this tool",
    notAllowed: "Not allowed yet", notCounted: "Not counted", notCountedFor: "Not counted: {tools}", notCountedOne: "Not counted: 1 tool", notCountedCount: "Not counted: {n} tools", notProvided: "Not provided", incomplete: "Incomplete", off: "Off", cannotRead: "Can't read", pending: "Not read yet", historyNotAllowedFor: "Allow history: {tools}", historyNotAllowedCount: "Allow history: {n} tools", listSeparator: ", ",
    reportedTotal: "total tokens", captionInputOutput: "in + out tokens", localExcluded: "Local counts not included", someModelsMissing: "Some models not listed", inputOutput: "input + output tokens", localObserved: "Observed locally", tokens: "tokens", output: "output tokens", outputShort: "output", empty: "No recorded usage", noFigures: "No figures to total yet", noToday: "Nothing recorded today yet", noTodayHome: ["Nothing recorded", "today yet"], noModels: "No model breakdown", noTimeBreakdown: "No time breakdown", notInTotal: "not in total", noConfirmedUse: "No confirmed use",
    waiting: consentWaiting("en"), estimateLabel: "Est.", peak: "Hatch = peak", priceStale: "Prices may be out of date",
  },
  "zh-CN": {
    now: "今",
    toolWide: "本机全部用量",
    allCount: "全部 {count} 个", allTotal: "{count} 个订阅合计",
    asOf: "截至 {date}", since: "自 {date} 起", recordedSince: "自 {date} 起记录",
    share: "占 ", estimate: "估算",
    hourly: "每小时", daily: "每天", noRecord: "没有记录",
    historyConsent: "请在设置中允许读取本地历史", historyMissing: "没有找到本机历史", historyFormat: "本机历史的格式还读不了", historyUnavailable: "读不到本机历史", historyPending: "正在读取本机历史", historyPartial: "本机历史不完整", historyEmpty: "近 30 天本机没有记录", historyNotCounted: "本机有记录，但还没算进这里的合计", historyNotOffered: "ModelPlan 无法读取这个工具的本机用量",
    notAllowed: "还没允许", notCounted: "未计入", notCountedFor: "未计入：{tools}", notCountedOne: "未计入：1 个工具", notCountedCount: "未计入：{n} 个工具", notProvided: "不提供", incomplete: "不完整", off: "已关闭", cannotRead: "读不到", pending: "还没读取", historyNotAllowedFor: "历史待授权：{tools}", historyNotAllowedCount: "历史待授权：{n} 个工具", listSeparator: "、",
    reportedTotal: "总 token", captionInputOutput: "输入 + 输出 token", localExcluded: "不含本地计数", someModelsMissing: "部分模型未列出", inputOutput: "输入 + 输出 token", localObserved: "本地观测", tokens: "token", output: "输出 token", outputShort: "输出", empty: "没有用量记录", noFigures: "还没有能加总的数据", noToday: "还没有今天的记录", noTodayHome: ["还没有今天的记录"], noModels: "没有模型明细", noTimeBreakdown: "没有时间明细", notInTotal: "未计入合计", noConfirmedUse: "没有已确认的用量",
    waiting: consentWaiting("zh-CN"), estimateLabel: "估算", peak: "斜线 = 高峰", priceStale: "价格可能已过期",
  },
} as const;

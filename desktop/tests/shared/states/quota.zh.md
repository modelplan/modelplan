<!-- SPDX-License-Identifier: MIT -->
<!-- 由 quota.json 生成，请勿手改。重新生成：node desktop/tests/shared/states/quota-view.mjs -->

# 额度页状态表（91 个状态）

## 1. current-all

- 中文字样：额度 · 全部；5时 / 周 / 能撑到重置吗；2 小时后
- 英文字样：Quota · All; 5h / Week / Will it last?; in 2h
- 情形：All view; fresh readings
- 要看到：Name with " ›", plan; 5h and long-window remaining % with bar and, under the bar, the time to reset alone; a fourth column headed "Will it last?" with one statement per row (rows all-*), the same under every range; there is no dash under the provider mark at rest. When the pointer is over the row or its key, or when either has focus, a short dash lights up under the mark to identify the numbered key for that row.
- 操作：Subscription › P10
- 不能出现：Usage column, token figures, the caption of a tool without usage data
- 出处：design v5; #4205
- 代码与设计不同处：The fourth column is still usage over 7 days (#4205).

## 2. all-lasts

- 中文字样：预计够用到重置
- 英文字样：Should last until the reset
- 情形：All view; the subscription lasts to its reset
- 要看到：Column 4 says it in muted type, on one line in Chinese and on two in English
- 操作：Subscription › P10
- 不能出现："!" beside a window
- 出处：#4205
- 代码与设计不同处：There is no column "Will it last?" (#4205).

## 3. all-early

- 中文字样：提前约 2 天用完；周额度 · 预计
- 英文字样：May run out; ~2d early · weekly
- 情形：All view; a window runs out about two days before its reset
- 要看到：Column 4 in two lines: the statement, then how much earlier, the window, and that it is an estimate; "!" beside the window that runs out early
- 操作：Subscription › P10
- 不能出现：a second statement
- 出处：#4205
- 代码与设计不同处：There is no column "Will it last?" (#4205).

## 4. all-early-hours

- 中文字样：提前约 18 小时用完；周额度 · 预计
- 英文字样：May run out; ~18h early · weekly
- 情形：All view; a window runs out some hours before its reset
- 要看到：As all-early, in hours. Where the Chinese line is too wide, 约 goes, never the unit
- 操作：Subscription › P10
- 不能出现：a second statement
- 出处：#4205
- 代码与设计不同处：There is no column "Will it last?" (#4205).

## 5. all-used-up

- 中文字样：已用完；2 小时后恢复
- 英文字样：Used up; Resets in 2h
- 情形：All view; a plan window has 0 left
- 要看到：Column 4; one statement per row, the first that applies of used up, one model used up, early, cannot tell, lasts
- 操作：Subscription › P10
- 不能出现：the other statements
- 出处：#4205
- 代码与设计不同处：There is no column "Will it last?" (#4205).

## 6. all-model-used-up

- 中文字样：专项额度用完；2 小时后恢复
- 英文字样：1 model used up; Resets in 2h
- 情形：All view; the quota of one model has 0 left
- 要看到：Column 4
- 操作：Subscription › P10
- 不能出现：the other statements
- 出处：#4205
- 代码与设计不同处：There is no column "Will it last?" (#4205).

## 7. all-models-used-up

- 中文字样：专项额度用完；2 小时后恢复
- 英文字样：2 models used up; Resets in 2h
- 情形：All view; the quotas of two or more models have 0 left
- 要看到：Column 4: in English the number of models; the time is the earliest reset among them
- 操作：Subscription › P10
- 不能出现：the other statements
- 出处：#4205, #4674
- 代码与设计不同处：There is no column "Will it last?" (#4205).

## 8. all-paid-use

- 中文字样：已用完，按量付费；2 小时后恢复
- 英文字样：Now pay as you go; Resets in 2h
- 情形：All view; a plan window is used up and extra use is billed
- 要看到：Column 4
- 操作：Subscription › P10
- 不能出现：the other statements
- 出处：#4205
- 代码与设计不同处：There is no column "Will it last?" (#4205).

## 9. all-just-reset

- 中文字样：周额度刚重置 / 5 小时额度刚重置
- 英文字样：Week just reset / 5h just reset
- 情形：All view; the forecast is missing solely because the week or five-hour window has just started. Less than 10% of the window has elapsed and less than 50% of the quota is used. For any other reason use all-cannot-tell.
- 要看到：Column 4 shows the statement for the week / five-hour window in place of all-cannot-tell.
- 操作：Subscription › P10
- 不能出现："!", lamp, any statement about whether the quota lasts
- 出处：Maintainer 2027-01-01; #4578; #4205
- 代码与设计不同处：The fourth column shows usage over 7 days (#4205).

## 10. all-cannot-tell

- 中文字样：暂时无法估算
- 英文字样：Can't tell yet
- 情形：All view; too little is read to say whether the quota lasts
- 要看到：Column 4
- 操作：Subscription › P10
- 不能出现："!", the statement that it lasts
- 出处：#4205
- 代码与设计不同处：There is no column "Will it last?" (#4205).

## 11. all-unreadable

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：All view; the subscription cannot be read
- 要看到：Column 4 is empty; the reason stays in the row
- 操作：Subscription › P10
- 不能出现：every statement of column 4
- 出处：#4205
- 代码与设计不同处：The fourth column shows usage for such a row (#4205).

## 12. current-one

- 中文字样：额度 · {名称}；5时 / 周；剩 60%；2 小时后重置；预计够用到重置
- 英文字样：Quota · {name}; 5 hours / Week; 60% left; Resets in 2h; Should last until the reset
- 情形：One subscription; fresh reading; every window lasts
- 要看到：Name, plan; one row per window with what is left, bar, time to reset and one statement (rows one-*); spare resets below; the Today and Used per day rows (rows today-* and days-*); time strip
- 操作：Window row shows the gap
- 不能出现：other subscriptions; the token rows (today and 7-day usage with their model and effort) and the link to Usage
- 出处：design v5; #4205
- 代码与设计不同处：Chinese writes "5 小时" for the window; the figure has no "剩" / "left" and the time no "重置" / "Resets"; no statement stands beside a window; the token rows are still shown (#4205).

## 13. one-early

- 中文字样：预计提前约 2 天用完
- 英文字样：May run out ~2d early
- 情形：One subscription; a window runs out about two days before its reset
- 要看到："!" beside the window; its statement says how much earlier, as an estimate
- 操作：none
- 不能出现：the statement that it lasts
- 出处：#4205
- 代码与设计不同处：The page writes no statement beside a window (#4205).

## 14. one-early-hours

- 中文字样：预计提前约 18 小时用完
- 英文字样：May run out ~18h early
- 情形：One subscription; a window runs out some hours before its reset
- 要看到：As one-early, in hours
- 操作：none
- 不能出现：the statement that it lasts
- 出处：#4205
- 代码与设计不同处：The page writes no statement beside a window (#4205).

## 15. one-just-reset

- 中文字样：周额度刚重置 / 5 小时额度刚重置
- 英文字样：Week just reset / 5h just reset
- 情形：One subscription; the forecast is missing solely because the week or five-hour window has just started. Less than 10% of the window has elapsed and less than 50% of the quota is used. For any other reason use one-cannot-tell.
- 要看到：The statement beside that window for the week / five-hour window replaces one-cannot-tell.
- 操作：none
- 不能出现："!", lamp, any statement about whether the quota lasts
- 出处：Maintainer 2027-01-01; #4578; #4205
- 代码与设计不同处：The page writes no statement beside a window (#4205).

## 16. one-cannot-tell

- 中文字样：暂时无法估算
- 英文字样：Can't tell yet if it will last
- 情形：One subscription; too little is read to say whether a window lasts
- 要看到：The statement of that window says so
- 操作：none
- 不能出现："!", the statement that it lasts
- 出处：#4205
- 代码与设计不同处：The page writes no statement beside a window (#4205).

## 17. show-used

- 中文字样：已用 48%
- 英文字样：48% used
- 情形：The setting "show used"; fresh reading
- 要看到：The large figure says what is used; the bar still shows what is left
- 操作：none
- 不能出现：what is left as a figure
- 出处：#4205
- 代码与设计不同处：Chinese writes "48% 已用" (#4205).

## 18. today-used

- 中文字样：今天；用了周额度的 12%
- 英文字样：Today; Used 12% of the weekly quota
- 情形：One subscription of Codex or Claude Code, read since the start of today
- 要看到：A Today row: the share of the weekly quota used today. Without a weekly quota, the same sentence about the monthly one
- 操作：none
- 不能出现：token counts
- 出处：#4205
- 代码与设计不同处：The page has no share of the quota for today (#4205).

## 19. today-late

- 中文字样：09:10 起用了周额度的 12%
- 英文字样：Used 12% of the weekly quota since 09:10
- 情形：The first reading of today came at 09:10
- 要看到：The Today row says from when it counts
- 操作：none
- 不能出现：a figure for the whole day
- 出处：#4205
- 代码与设计不同处：The page has no share of the quota for today (#4205).

## 20. today-failed

- 中文字样：截至 14:00 用了周额度的 12%
- 英文字样：Used 12% of the weekly quota as of 14:00
- 情形：The last read failed; an earlier reading of today is kept
- 要看到：The Today row keeps its last figure, greyed like the other kept figures, and says from what time it is
- 操作：none
- 不能出现：a figure that reads as current
- 出处：#4205, #4674
- 代码与设计不同处：The page has no share of the quota for today (#4205).

## 21. today-late-failed

- 中文字样：09:10 至 14:00 用了周额度的 12%
- 英文字样：Used 12% of the weekly quota, 09:10 to 14:00
- 情形：The first reading of today came at 09:10 and the last read failed; the reading of 14:00 is kept
- 要看到：The Today row keeps its last figure, greyed like the other kept figures and not cut, and says from what time to what time it counts
- 操作：none
- 不能出现：a figure for the whole day; a figure that reads as current
- 出处：#4205, #4703
- 代码与设计不同处：The page has no share of the quota for today (#4205).

## 22. today-nothing

- 中文字样：用了周额度的 0%
- 英文字样：Used 0% of the weekly quota
- 情形：Read since the start of today, nothing used
- 要看到：The Today row says zero
- 操作：none
- 不能出现：an empty row
- 出处：#4205
- 代码与设计不同处：The page has no share of the quota for today (#4205).

## 23. today-no-reading

- 中文字样：今天还没有读数
- 英文字样：No readings yet today
- 情形：No reading today
- 要看到：The Today row says so
- 操作：none
- 不能出现：a percentage for today
- 出处：#4205
- 代码与设计不同处：The page has no share of the quota for today (#4205).

## 24. today-incomplete

- 中文字样：记录不足
- 英文字样：Incomplete readings
- 情形：Not enough readings today to say how much was used
- 要看到：The Today row says so
- 操作：none
- 不能出现：a percentage for today
- 出处：#4205
- 代码与设计不同处：The page has no share of the quota for today (#4205).

## 25. days-used

- 中文字样：本周期近日用量；12/27 6% · 12/28 21% · 12/29 9%；本周期已用 48%
- 英文字样：Used per day; recent days; Dec 27 6% · Dec 28 21% · Dec 29 9%; 48% used since the last reset
- 情形：One subscription of Codex or Claude Code with daily figures since the last reset
- 要看到：A row with the newest three days only, each with its local date and its share, and the share used since the last reset; "recent days" is the muted second line of the English heading
- 操作：none
- 不能出现：weekdays, bars, older days
- 出处：#4205
- 代码与设计不同处：The page has no row of days (#4205).

## 26. days-late

- 中文字样：12/28 14:00 起 9%
- 英文字样：Dec 28 9% since 14:00
- 情形：The first reading of one of the three days came late, at 14:00 on Dec 28
- 要看到：That day says from when it counts; the other days stay as they are
- 操作：none
- 不能出现：a bare share for that day
- 出处：#4205, #4674
- 代码与设计不同处：The page has no row of days (#4205).

## 27. days-incomplete

- 中文字样：记录不足
- 英文字样：incomplete
- 情形：One of the days shown has not enough readings
- 要看到：That day says so in place of its share
- 操作：none
- 不能出现：a percentage for that day
- 出处：#4205
- 代码与设计不同处：The page has no row of days (#4205).

## 28. days-first

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：The first day of a cycle
- 要看到：No row of days
- 操作：none
- 不能出现：the row of days
- 出处：#4205

## 29. daily-none

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：A tool other than Codex and Claude Code, or a subscription with neither a weekly nor a monthly quota
- 要看到：No Today row and no row of days
- 操作：none
- 不能出现：Today row, row of days, token rows
- 出处：#4205
- 代码与设计不同处：The page shows the token rows of today and 7 days for such a tool (#4205).

## 30. weeks-some

- 中文字样：8 周中 3 周用完，其余平均剩约 35%
- 英文字样：Lasted 5 of 8 weeks · avg. ~35% left
- 情形：At least three weeks can be counted and some ran out
- 要看到：One muted sentence under the weekly window, the second line of its statement
- 操作：none
- 不能出现：a chart of weeks
- 出处：#4205
- 代码与设计不同处：The page says nothing about past weeks (#4205).

## 31. weeks-all-lasted

- 中文字样：8 周都没用完，平均剩约 41%
- 英文字样：Lasted 8 of 8 weeks · avg. ~41% left
- 情形：At least three weeks can be counted and none ran out
- 要看到：The sentence of past weeks
- 操作：none
- 不能出现：a chart of weeks
- 出处：#4205
- 代码与设计不同处：The page says nothing about past weeks (#4205).

## 32. weeks-all-out

- 中文字样：8 周每周都用完
- 英文字样：Ran out in all 8 weeks
- 情形：Every counted week ran out
- 要看到：The sentence of past weeks
- 操作：none
- 不能出现：an average of what was left
- 出处：#4205
- 代码与设计不同处：The page says nothing about past weeks (#4205).

## 33. weeks-too-few

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Fewer than three weeks can be counted
- 要看到：No sentence of past weeks
- 操作：none
- 不能出现：the sentence of past weeks
- 出处：#4205

## 34. conclusion-calm

- 中文字样：够用到下次重置（一个）/ 都够用到下次重置（多个）（按当前速度）
- 英文字样：Lasts to the reset / All last to their reset (at current pace)
- 情形：No run-out, used-up return or announcement ahead
- 要看到：Bottom line states that readings last to the reset
- 操作：Previous / next event keys
- 不能出现：subscription name
- 出处：design v5
- 代码与设计不同处：Code differs: the Deck says "{range}内没有已知变化" / "No known changes in the next 7d". Prototype words stand until the owner says otherwise. With a reset ahead the bottom line names that event instead ("Codex 周额 日 10:40 重置").

## 35. conclusion-run-out

- 中文字样：{名称} › 周额度约 周五 15:30 用完（按当前速度）
- 英文字样：{name} › weekly quota runs out ~Fri 15:30 (at this pace)
- 情形：A fresh window will run out before its reset; All view
- 要看到："!" on the window; over the time strip one line with the name and " ›", the window, the estimated time and the basis
- 操作：Subscription › P10
- 不能出现：calm sentence
- 出处：design v5; #4205
- 代码与设计不同处：The line reads "At this pace, {name} weekly runs out ~Fri 15:30" (#4205).

## 36. run-out-one

- 中文字样：周额度约 周六 11:30 用完（按当前速度）
- 英文字样：Weekly quota runs out ~Sat 11:30 (at this pace)
- 情形：One subscription; a fresh window will run out before its reset
- 要看到："!" beside the window; over the time strip the same line without a name
- 操作：none
- 不能出现：the subscription name, the calm sentence
- 出处：#4205
- 代码与设计不同处：The line opens with "At this pace" (#4205).

## 37. run-out-long-name

- 中文字样：Claude Code › 周额度约 周五 21:00 用完
- 英文字样：Claude Code › weekly quota runs out ~Fri 21:00
- 情形：All view; the window that runs out belongs to a long name such as "Claude Code"
- 要看到：The line keeps the name, the window and the time; the basis is in the hover
- 操作：Hover shows the basis
- 不能出现："（按当前速度）" / "(at this pace)" on the line
- 出处：#4205
- 代码与设计不同处：The line reads "At this pace, Claude Code weekly runs out ~Fri 21:00" (#4205).

## 38. preview-used-up

- 中文字样：预演 周五 21:00 · Codex 预计已用完，周日 21:00 恢复（估算）
- 英文字样：Preview Fri 21:00 · Codex likely used up until Sun 21:00
- 情形：The time strip previews a later moment at which the subscription is used up
- 要看到：The line gives the previewed moment, the name, that it is likely used up and until when. The window forecasts follow the preview; today's and used figures do not. A window that the previewed forecast does not cover has no statement beside it. The drawn line may use the shorter form "likely out until" / "才恢复"; the full words of this row stand in the hover text
- 操作：none
- 不能出现：the calm sentence
- 出处：#4205
- 代码与设计不同处：The preview line does not say this (#4205).

## 39. preview-quota-left

- 中文字样：预演 周三 14:00 · 有额度
- 英文字样：Preview Wed 14:00 · quota left
- 情形：The time strip previews a later moment at which there is quota
- 要看到：The line gives the previewed moment and that there is quota. A window that the previewed forecast does not cover has no statement beside it
- 操作：none
- 不能出现：a used-up sentence
- 出处：#4205
- 代码与设计不同处：The preview line does not say this (#4205).

## 40. line-paid-use

- 中文字样：07:29 恢复额度（现在按量付费）
- 英文字样：quota resets 07:29 (now pay as you go)
- 情形：Extra use is billed; the line over the time strip says when the plan quota returns
- 要看到：The line gives the time and that use is billed now
- 操作：none
- 不能出现：PAYG
- 出处：#4205
- 代码与设计不同处：English writes "back within quota" and "(pay-as-you-go now)" (#4205).

## 41. old

- 中文字样：12 分钟前 / 上次 09:20
- 英文字样：12m ago / last 09:20
- 情形：Last valid reading is 10 minutes old or more, last read not failed
- 要看到：Grey numbers, age in place of the plan; no "!"
- 操作：none
- 不能出现：run-out warning, running lamp
- 出处：design v5; decision (D943)

## 42. failed-reading-user-must-act

- 中文字样：? 登录过期 · 上次成功 09:20；灰色数字是上次读到的，读到新数会自动更新
- 英文字样：? Sign-in expired · last ok 09:20; Greyed numbers are from then; a new read replaces them
- 情形：Read before; login expired or permission lost; last reading still valid
- 要看到："?"; grey numbers; cause; time of last good read; one action
- 操作：重试 ⏎ / Retry; 订阅管理 / Subscriptions
- 不能出现：run-out warning, pace note
- 出处：design v5; decision (D943)

## 43. failed-reading-no-action

- 中文字样：连不上服务 · 上次成功 09:20
- 英文字样：Can't reach the service · last ok 09:20
- 情形：Last reading still valid after a network failure, a format failure an app update can fix, a service ending, or a tool version that is too old
- 要看到：Grey numbers with the old mark, cause and last successful read. Show the recovery step when supplied. Retry for a network failure or after updating an outdated tool.
- 操作：现在重试 / Retry now; 检查更新 / Check for updates (repairable format failure or ended service); 订阅管理 / Subscriptions (same cases without an updater)
- 不能出现："?" mark, run-out warning, extra line about grey numbers, second button
- 出处：Coordinator decision 2026-12-30, #4196; D943 for network failures. On main the Deck can offer Retry for a format failure or omit the action for an ended service.

## 44. failed-no-valid-reading-must-act

- 中文字样：登录过期 · 上次成功 12/18；那次读到的数已经过期，重新登录后会再读
- 英文字样：Sign-in expired · last ok 12/18; The last numbers have expired; sign in to read again
- 情形：Read before; no reading still valid; user must act
- 要看到："?", cause, date of last good read, one action; no numbers
- 操作：重试 ⏎ or 打开系统设置
- 不能出现：numbers, bars, times
- 出处：decision (D943); owner 2026-12-24

## 45. saved-key-waits

- 中文字样：保存的密钥需要授权 · 上次成功 12/18；可能有以前保存的密钥。授权读取 API 密钥后才会显示额度。
- 英文字样：Saved key needs permission · last ok 12/18; An older saved key may be here. Allow API key reading to show the quota.
- 情形：An older saved key is unresolved and no reading remains valid
- 要看到：Question mark, cause, last successful read and the next step. No figures. The lower route stays blocked.
- 操作：订阅管理 / Subscriptions
- 不能出现：Quota figures and automatic fallback
- 出处：#4291; #4300 #issuecomment-8249240998, #issuecomment-8251932686
- 代码与设计不同处：The engine can select a lower route instead of reporting the unresolved saved key.

## 46. failed-without-last-reading

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Failed and never read successfully
- 要看到：Subscription not shown
- 操作：Handled in Subscriptions
- 不能出现：whole row
- 出处：decision (D943)

## 47. failed-no-information-no-action

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Read before, nothing still valid, user need not act
- 要看到：Subscription not shown
- 操作：none
- 不能出现：whole row
- 出处：decision (D943)
- 代码与设计不同处：Code on main differs: a subscription with nothing still valid is still listed: the ZCode placeholder with "?", any other tool as a row with its failed date and no numbers.

## 48. all-failed-kept

- 中文字样：现在都读不到
- 英文字样：Nothing can be read now
- 情形：Every listed subscription only has kept readings from failed reads
- 要看到：Grey rows; bottom line says nothing can be read
- 操作：Subscription › P10
- 不能出现：run-out and reset conclusions
- 出处：design v5

## 49. never-read

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Connected or detected, no reading yet
- 要看到：Not shown on the Deck quota list
- 操作：none
- 不能出现：whole row, "?" mark
- 出处：decision (D943)

## 50. consent-first-run

- 中文字样：找到 3 个订阅的登录，读之前先逐个问你
- 英文字样：Found 3 sign-ins; we ask about each one before reading
- 情形：First run; tools found, none allowed
- 要看到：One first-run page, then consent per tool
- 操作：Open a tool to review
- 不能出现：quota numbers
- 出处：decision (D940-2); design v5
- 代码与设计不同处：Code on main differs: with the app's subscription list the page says "No subscriptions yet" and lists no tool.

## 51. no-permission-consent-later

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：A tool not yet allowed while other subscriptions have readings
- 要看到：Not shown (no information)
- 操作：Allow in Subscriptions
- 不能出现：whole row
- 出处：decision (D943)

## 52. no-permission-system

- 中文字样：没有读取权限；系统设置 › 隐私与安全性 › 完全磁盘访问 › 打开 ModelPlan
- 英文字样：No permission to read; System Settings › Privacy & Security › Full Disk Access › ModelPlan
- 情形：Read before; file or Full Disk Access permission lost
- 要看到："?", cause, where to grant it, grey numbers if still valid
- 操作：打开系统设置 ⏎ / Open System Settings
- 不能出现：run-out warning
- 出处：design v5

## 53. no-permission-keychain

- 中文字样：需要钥匙串访问权限；在订阅管理中查看该工具的钥匙串访问权限
- 英文字样：Keychain access needed; Review this tool’s Keychain access in Subscriptions.
- 情形：Read before; Keychain access missing
- 要看到："?", cause, pointer to Subscriptions
- 操作：订阅管理 / Subscriptions
- 不能出现：retry button
- 出处：owner 2026-12-24

## 54. hidden-one

- 中文字样：已隐藏 · 已停止读取
- 英文字样：Hidden · reading paused
- 情形：One subscription hidden, others visible
- 要看到：Hidden one absent; others unchanged. Subscriptions window says hidden
- 操作：Restore in Subscriptions
- 不能出现：its row, lane, conclusion
- 出处：decision (D831); design v5

## 55. all-hidden

- 中文字样：订阅已全部隐藏；在订阅管理里恢复显示
- 英文字样：All subscriptions are hidden; Restore one in Subscriptions
- 情形：Every connected subscription hidden
- 要看到：Deck says all are hidden
- 操作：订阅管理 / Subscriptions
- 不能出现：rows, strip
- 出处：owner 2026-12-24

## 56. some-hidden-rest-empty

- 中文字样：没有额度可以显示；有订阅已隐藏，到订阅管理里查看
- 英文字样：No quota to show; Some are hidden. Check Subscriptions
- 情形：Some hidden; the rest have no information
- 要看到：Says there is nothing to show
- 操作：订阅管理 / Subscriptions
- 不能出现：rows, strip
- 出处：owner 2026-12-24

## 57. none-has-information

- 中文字样：没有额度可以显示
- 英文字样：No quota to show
- 情形：Subscriptions connected, none hidden, none has information
- 要看到：No rows; one line says there is nothing to show
- 操作：订阅管理 / Subscriptions
- 不能出现：rows, strip
- 出处：design v5; owner 2026-12-24

## 58. no-tool

- 中文字样：接入一个工具 / 去设置里打开
- 英文字样：Add a tool / Turn on in Settings
- 情形：No tool found, or tool readers off
- 要看到：Says how to add or turn on
- 操作：Opens Settings
- 不能出现：rows, strip
- 出处：design v5
- 代码与设计不同处：Code differs: "还没有订阅 · 在订阅管理里接入一家" / "No subscriptions yet · Add one in Subscriptions".

## 59. reading

- 中文字样：正在读取额度…；ModelPlan 会自动重试
- 英文字样：Reading quotas…; ModelPlan retries on its own
- 情形：Engine busy, no rows yet
- 要看到：Waiting line
- 操作：none
- 不能出现：rows, strip
- 出处：owner 2026-12-24

## 60. used-up

- 中文字样：用完；2 小时后；等它恢复；{名称} 周额 周四 12:42 恢复
- 英文字样：Used; in 2h; wait for the reset; {name} weekly resets Thu 12:42
- 情形：A plan window has 0 left
- 要看到："用完", empty bar; under the bar the time alone; column 4 says it (row all-used-up); the line gives the return time
- 操作：Subscription › P10
- 不能出现：percentage, run-out warning
- 出处：design v5; #4205
- 代码与设计不同处：Code on main differs: under the bar it writes "Resets in 2h" for the time alone; the line reads "{name} back Thu 12:42" / "{名称} 四 12:42 恢复" (no window name, a one-character Chinese weekday) (#4205).

## 61. used-up-unknown-return

- 中文字样：用完；恢复时间未知
- 英文字样：Used; unknown
- 情形：Used up, return time unknown
- 要看到："用完" and unknown time
- 操作：none
- 不能出现：countdown, time needle
- 出处：design v5
- 代码与设计不同处：Code writes "Time unknown" where the prototype writes "unknown". Chinese writes "时间未知" for "恢复时间未知".

## 62. paid-use-api

- 中文字样：按量付费，没有额度；今天；7天；估算，按官方价
- 英文字样：pay as you go, no quota; Today; 7d; estimate, list price
- 情形：Pay-per-use API account, no quota
- 要看到：Today and 7-day spend; no reset
- 操作：Subscription › P10
- 不能出现：bars, percentages, reset
- 出处：design v5
- 代码与设计不同处：Code differs: it shows wallet balance and no spend (see prepaid-balance).

## 63. paid-use-overage

- 中文字样：超额按量 · 2 小时后恢复
- 英文字样：Overage · resets in 2h
- 情形：Plan window exhausted but extra use is billed
- 要看到：0% and paid-overage note with return time
- 操作：none
- 不能出现："用完" in place of the percentage
- 出处：owner 2026-12-24

## 64. prepaid-balance

- 中文字样：¥12.50 钱包余额；按量付费；不设重置
- 英文字样：¥12.50 Wallet balance; Pay as you go; No reset cycle
- 情形：Account with a prepaid wallet balance
- 要看到：Balance; pay as you go; no reset
- 操作：Subscription › P10
- 不能出现：bars, reset times, spend
- 出处：owner 2026-12-24
- 代码与设计不同处：Code on main differs: the opened page shows local spend, or "No record", in place of the balance. The last words are "No reset" / "没有重置" ("Pay as you go · No reset" / "按量付费 · 没有重置" on the opened page).

## 65. monthly-only

- 中文字样：月；每 30 天
- 英文字样：Month; every 30d
- 情形：Only monthly quota
- 要看到：Month column and column 4 only; 30-day range on that page
- 操作：Subscription › P10
- 不能出现：5h and week columns
- 出处：design v5; #4205
- 代码与设计不同处：Code on main differs: English writes "Every 30 days"; the second column is usage (#4205).

## 66. monthly-mixed

- 中文字样：周 / 月；月 · 12天后
- 英文字样：Week / Month; mo · in 12d
- 情形：Weekly and monthly subscriptions together
- 要看到：Second column headed both; monthly cell prefixed
- 操作：Subscription › P10
- 不能出现：none
- 出处：design v5

## 67. monthly-overage

- 中文字样：按量付费可用；现在用不了；额度内可用
- 英文字样：Available, pay-as-you-go; Unavailable now; Available
- 情形：Copilot has used 300 of 300 requests and resets in five days, with or without paid extra use
- 要看到：On 30 days, a paid band or an unavailable band up to the reset, then the included band
- 操作：Point at each band
- 不能出现：Included use before the reset
- 出处：#3829

## 68. announced-reset

- 中文字样：官方预告 今天 16:00–周五 16:00 重置
- 英文字样：Announced reset today 16:00–Fri 16:00
- 情形：Announced window before it begins
- 要看到：Local time. Today is 今天 / today. Up to 6 days ahead use the weekday, later 1月8日 16:00 / Jan 8, 16:00. Same day: 周五 16:00–20:00. Links follow the sentence, white 10 pt type, 10 pt apart, 24 pt press height. AIHot ↗, X ↗, 官方页 ↗ / Official ↗ in order. Omit missing links, including all three when none exist. Keep links after the news dot expires. Diamond at the end of the window on all three scales. Line centre x 36.5, text x 46. Dark centre, 9 pt path, white 1 pt stroke and dark outer edge. Shorten the sentence first, then cut the name. Time and links stay whole. In All the name leads to links if they drop out. The announcement stays in time order. The same drawing on the strip and line is black and silver alike, with no red. Pressing the diamond goes to the end of the window.
- 操作：Previous / next event; Open the source in the browser and keep the surface open
- 不能出现：Typed diamond, raw address, unconfirmed suffix
- 出处：#4384 #issuecomment-8245962562
- 代码与设计不同处：The Deck uses the old event text and has no source links in the line.

## 69. announced-reset-short

- 中文字样：官方预告 周五 16:00 前重置
- 英文字样：Announced reset by Fri 16:00
- 情形：Window has begun or the full line does not fit
- 要看到：Local time. Today is 今天 / today. Up to 6 days ahead use the weekday, later 1月8日 16:00 / Jan 8, 16:00. Same day: 周五 16:00–20:00. Links follow the sentence, white 10 pt type, 10 pt apart, 24 pt press height. AIHot ↗, X ↗, 官方页 ↗ / Official ↗ in order. Omit missing links, including all three when none exist. Keep links after the news dot expires. Diamond at the end of the window on all three scales. Line centre x 36.5, text x 46. Dark centre, 9 pt path, white 1 pt stroke and dark outer edge. Shorten the sentence first, then cut the name. Time and links stay whole. In All the name leads to links if they drop out. The announcement stays in time order. The same drawing on the strip and line is black and silver alike, with no red. Pressing the diamond goes to the end of the window.
- 操作：Previous / next event; Open the source in the browser and keep the surface open
- 不能出现：Typed diamond, raw address, unconfirmed suffix
- 出处：#4384 #issuecomment-8245962562
- 代码与设计不同处：The Deck uses the old event text and has no source links in the line.

## 70. announced-reset-due

- 中文字样：官方预告 周五 16:00 已到，等待确认
- 英文字样：Reset was due Fri 16:00, unconfirmed
- 情形：Window ended, still unconfirmed, up to 24 hours
- 要看到：Local time. Today is 今天 / today. Up to 6 days ahead use the weekday, later 1月8日 16:00 / Jan 8, 16:00. Same day: 周五 16:00–20:00. Links follow the sentence, white 10 pt type, 10 pt apart, 24 pt press height. AIHot ↗, X ↗, 官方页 ↗ / Official ↗ in order. Omit missing links, including all three when none exist. Keep links after the news dot expires. Shorten the sentence first, then cut the name. Time and links stay whole. In All the name leads to links if they drop out. The announcement stays in time order.
- 操作：Previous / next event; Open the source in the browser and keep the surface open
- 不能出现：Diamond, raw address, (unconfirmed) suffix
- 出处：#4384 #issuecomment-8245962562
- 代码与设计不同处：The Deck uses the old event text and has no source links in the line.

## 71. confirmed-reset

- 中文字样：周五 03:10 额外重置（已确认）
- 英文字样：Extra reset Fri 03:10 (confirmed)
- 情形：Confirmed, not yet on this account
- 要看到：Local time. Today is 今天 / today. Up to 6 days ahead use the weekday, later 1月8日 16:00 / Jan 8, 16:00. Same day: 周五 16:00–20:00. Links follow the sentence, white 10 pt type, 10 pt apart, 24 pt press height. AIHot ↗, X ↗, 官方页 ↗ / Official ↗ in order. Omit missing links, including all three when none exist. Keep links after the news dot expires. Start at x 30. Lead unless a quota runs out or is used up. Shorten the sentence first, then cut the name. Time and links stay whole. In All the name leads to links if they drop out.
- 操作：Previous / next event; Open the source in the browser and keep the surface open
- 不能出现：Diamond and unconfirmed suffix
- 出处：#4384 #issuecomment-8245962562
- 代码与设计不同处：The time is shown but the line has no source links.

## 72. confirmed-reset-no-time

- 中文字样：额外重置（已确认）
- 英文字样：extra reset (confirmed)
- 情形：Confirmed extra reset with neither an account restart time nor a feed confirmation time
- 要看到：Keep the confirmation on the same line without a clock.
- 操作：Open the source in the browser and keep the surface open
- 不能出现：Clock, publication time, time of reading or reconnecting, unconfirmed suffix
- 出处：#4573 #issuecomment-8275445782
- 代码与设计不同处：The Quota conclusion omits a confirmed reset without a schedule.

## 73. arrived-reset

- 中文字样：本账号 周五 03:10 起已重置
- 英文字样：Reset on this account since Fri 03:10
- 情形：Reset reached this account, with or without public confirmation
- 要看到：Local time. Today is 今天 / today. Up to 6 days ahead use the weekday, later 1月8日 16:00 / Jan 8, 16:00. Same day: 周五 16:00–20:00. Links follow the sentence, white 10 pt type, 10 pt apart, 24 pt press height. AIHot ↗, X ↗, 官方页 ↗ / Official ↗ in order. Omit missing links, including all three when none exist. Keep links after the news dot expires. Start at x 30. Lead unless a quota runs out or is used up. Shorten the sentence first, then cut the name. Time and links stay whole. In All the name leads to links if they drop out.
- 操作：Previous / next event; Open the source in the browser and keep the surface open
- 不能出现：Diamond and unconfirmed suffix
- 出处：#4384 #issuecomment-8245962562
- 代码与设计不同处：The Deck uses the old event text and has no source links in the line.

## 74. announced-reset-preview

- 中文字样：官方预告：Codex 会在今天 16:00 到周五 16:00 之间重置。如果包含你的账号，周额度剩下的部分到时作废。
- 英文字样：Announced: Codex resets between today 16:00 and Fri 16:00. If it covers your account, what is left of the weekly quota is lost then.
- 情形：Hover or speech for the announced window
- 要看到：The full range and conditional loss of the remaining quota.
- 操作：Press the diamond to go to the end of the window
- 不能出现：Midpoint and midnight placement
- 出处：#4384 #issuecomment-8245962562
- 代码与设计不同处：The preview uses the previous announcement wording.

## 75. date-reset-today

- 中文字样：今天
- 英文字样：today
- 情形：Date-only reset today on the seven-day tape
- 要看到：Use today instead of the repeated weekday. The marker is at the start, clear of the now line and lane names. No clock time.
- 操作：Previous / next event
- 不能出现：Weekday for today
- 出处：#4288; #4374 #issuecomment-8248578470

## 76. format-step-no-updater

- 中文字样：更新 ModelPlan
- 英文字样：Update ModelPlan
- 情形：Kept or expired format failure without an updater
- 要看到：Keep the manual recovery step on the Deck and in the opened Subscriptions row. With an updater the check button is available.
- 操作：订阅管理 / Subscriptions
- 不能出现：Check for updates without its button
- 出处：#4288; #4374 #issuecomment-8248578470
- 代码与设计不同处：The step can name the unavailable check button.

## 77. peak-known

- 中文字样：斜线 = 高峰 工作日 10–18
- 英文字样：Hatching = peak, weekdays 10–18
- 情形：One subscription, known peak hours, range up to 7 days
- 要看到：Hatching and legend
- 操作：none
- 不能出现：legend on All view and 30-day range
- 出处：design v5
- 代码与设计不同处：Code on main differs: the legend gives clock hours ("10:00–18:00"), never "weekdays 10–18".

## 78. peak-unavailable

- 中文字样：读不到高峰规则
- 英文字样：Peak rules unavailable
- 情形：Peak rules cannot be read
- 要看到：Says rules are unavailable
- 操作：none
- 不能出现：hatching
- 出处：owner 2026-12-24

## 79. peak-tentative

- 中文字样：斜线 = 高峰 {时段}（暂定）
- 英文字样：Hatching = peak, {hours} (tentative)
- 情形：Peak hours tentative
- 要看到：Legend marked tentative
- 操作：none
- 不能出现：none
- 出处：owner 2026-12-24

## 80. rows-1

- 中文字样：够用到下次重置
- 英文字样：Lasts to the reset
- 情形：Exactly one subscription, All view on Deck
- 要看到：All list with one row; single-subscription sentence
- 操作：Subscription › P10
- 不能出现：paging
- 出处：design v5
- 代码与设计不同处：Code titles a single-subscription list as "额度 · {name}" rather than "额度 · 全部". With a reset ahead the bottom line names it ("Codex 周额 日 10:40 重置"), not "够用到下次重置".

## 81. rows-2-4

- 中文字样：额度 · 全部；都够用到下次重置
- 英文字样：Quota · All; All last to their reset
- 情形：Two to four subscriptions
- 要看到：One row each; strip lanes
- 操作：Subscription › P10
- 不能出现：paging
- 出处：design v5
- 代码与设计不同处：Code on main differs: the bottom line names the next event ("{name} weekly resets Sun 10:40") or says "No known changes in the next 7 days" (see conclusion-calm).

## 82. rows-5-plus

- 中文字样：1–4 / 6；（第 2 页）
- 英文字样：1–4 / 6; (page 2)
- 情形：Five or more subscriptions
- 要看到：Pages of four; range marker; event on another page says which
- 操作：翻页 / Next key
- 不能出现：subscriptions outside the page
- 出处：design v5
- 代码与设计不同处：Code differs: marker is page count "1/2". (The dense eight-row list in the prototype is the Glance, not this page.) The English page key reads "Page", not "Next".

## 83. long-name

- 中文字样：{名称前段}…
- 英文字样：{start of name}…
- 情形：Name wider than its column
- 要看到：Name cut with ellipsis; times are never cut; twins add a short tag
- 操作：Subscription › P10
- 不能出现：end of name; secondary grey text when no room
- 出处：design v5

## 84. all-monthly-amount-no-limit

- 中文字样：本月 {amount} 点数；未报告上限
- 英文字样：{amount} credits this month; No limit reported
- 情形：Quota · All, the only figure is the month's credit use without a reported limit
- 要看到：Keep the name and plan as in current-all. The long column gives the monthly amount. Column 4 and the line over the time strip both say No limit reported. Exclude this subscription from both available and used-up counts. It does not make the availability heading unknown.
- 操作：Subscription › P10
- 不能出现：Percentage, forecast
- 出处：#4637; #4642; #4645
- 代码与设计不同处：The long column and the two status lines lack the monthly amount and no-limit wording.

## 85. key-removal-unfinished

- 中文字样：?；密钥移除未完成；重新粘贴或移除
- 英文字样：?; Key removal did not finish; Paste it again, or remove it
- 情形：A saved reader key is withheld after unfinished removal
- 要看到：The user must act. Kept numbers are grey with a question mark. Show the cause and next step.
- 操作：订阅管理 / Subscriptions
- 不能出现：Running lamp, run-out badge
- 出处：#4633; #4640; #4645
- 代码与设计不同处：The Deck omits the question mark on the kept reading.

## 86. quota-model-key-comparison

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：A model key is pressed on Quota
- 要看到：Quota stays open. The lower half shows the model comparison. Only for a model with a Models entry does the name in the comparison title carry › and open Models at that model. Without an entry the title shows the plain name, with no › and no button. If the entry has no figures, the comparison shows the words the Models page already uses for that. Press the same key or Esc to return.
- 操作：P20, P21
- 不能出现：Any other lower view during comparison
- 出处：#4218; #4646; presses.json P20, P21; docs/design/4241-beta8-pages.md
- 代码与设计不同处：The key lights the model without opening the comparison. The title lacks the link to Models.

## 87. all-early-announced-reset

- 中文字样：提前约 2 天用完；周额度 · 预计；官方预告 周五 16:00 前重置（如果包含你的账号）
- 英文字样：May run out; ~2d early · weekly; announced reset by Fri 16:00 (if it covers your account)
- 情形：All view; a window runs out about two days before its regular reset; an announced reset of this plan is ahead: its time is before the regular reset and this account's own reading says it has not arrived
- 要看到：Column 4 keeps the two lines of all-early, and "!" stays beside the window. The column has no room for a third line, so the announced time and its condition are in the hover and in speech. An announcement never removes the warning; hours read as all-early-hours
- 操作：Subscription › P10
- 不能出现：the announcement in place of the warning
- 出处：#4668
- 代码与设计不同处：The page says no such statement and names no announced time with it. [differs: engine]

## 88. one-early-announced-reset

- 中文字样：预计提前约 2 天用完；官方预告 周五 16:00 前重置
- 英文字样：May run out ~2d early; announced reset by Fri 16:00
- 情形：One subscription; a window runs out about two days before its regular reset; an announced reset of this plan is ahead: its time is before the regular reset and this account's own reading says it has not arrived
- 要看到："!" beside the window; under its statement one line with the announced time, in the short form. "(if it covers your account)" does not fit there and is in the hover and in speech. Hours read as one-early-hours
- 操作：none
- 不能出现：the announcement in place of the warning, the statement that it lasts
- 出处：#4668
- 代码与设计不同处：The window shows its run-out time, not this statement, and no announced time. [differs: engine]

## 89. conclusion-run-out-announced-reset

- 中文字样：{名称} › 约 周五 15:30 用完；官方预告 周四 16:00 前重置
- 英文字样：{name} › runs out ~Fri 15:30; announced reset by Thu 16:00
- 情形：A fresh window will run out before its regular reset; All view; an announced reset of this plan is ahead: its time is before the regular reset and this account's own reading says it has not arrived
- 要看到："!" on the window; over the time strip one line with both times. The window name, the basis and "(if it covers your account)" move to the hover (row run-out-announced-reset-hover). Neither time is cut: a line still too wide takes the smaller caption size
- 操作：Subscription › P10
- 不能出现：calm sentence, the announcement in place of the warning
- 出处：#4668
- 代码与设计不同处：The line names the earlier of the announcement and the run-out alone. [differs: engine]

## 90. run-out-one-announced-reset

- 中文字样：约 周六 11:30 用完；官方预告 周四 16:00 前重置
- 英文字样：Runs out ~Sat 11:30; announced reset by Thu 16:00
- 情形：One subscription; a fresh window will run out before its regular reset; an announced reset of this plan is ahead: its time is before the regular reset and this account's own reading says it has not arrived
- 要看到："!" beside the window; over the time strip the line of conclusion-run-out-announced-reset without a name
- 操作：none
- 不能出现：the subscription name, the calm sentence
- 出处：#4668
- 代码与设计不同处：The line names the earlier of the announcement and the run-out alone. [differs: engine]

## 91. run-out-announced-reset-hover

- 中文字样：{名称} › 周额度约 周五 15:30 用完（按当前速度）；官方预告 周四 16:00 前重置（如果包含你的账号）
- 英文字样：{name} › weekly quota runs out ~Fri 15:30 (at this pace); announced reset by Thu 16:00 (if it covers your account)
- 情形：Hover or speech of the line of conclusion-run-out-announced-reset
- 要看到：The full sentence: the window, the estimated run-out and its basis, the announced time and the condition. A date without a clock time names the day alone; no time the source did not give
- 操作：none
- 不能出现：an invented clock time
- 出处：#4668
- 代码与设计不同处：No hover holds this sentence. [differs: engine]

<!-- SPDX-License-Identifier: MIT -->
<!-- 由 quota.json 生成，请勿手改。重新生成：node desktop/tests/shared/states/quota-view.mjs -->

# 额度页状态表（40 个状态）

## 1. current-all

- 中文字样：额度 · 全部；5时 / 周 / 用量 · 7天；2 小时后；不提供用量
- 英文字样：Quota · All; 5h / Week / Usage · 7 days; in 2h; Not reported
- 情形：All view; fresh readings
- 要看到：Name, plan; 5h and long-window remaining % with bar and time to reset; usage column with a caption for a tool that does not report usage; there is no dash under the provider mark at rest. When the pointer is over the row or its key, or when either has focus, a short dash lights up under the mark to identify the numbered key for that row.
- 操作：Row opens that subscription
- 不能出现：none
- 出处：design v5; usage caption #3688

## 2. current-one

- 中文字样：额度 · {名称}；每 5 小时 / 每 7 天；比匀速用得慢 / 比匀速用得快；今天的主力模型旁显示当前推理强度（如已知），7 天的主力模型只显示名称
- 英文字样：Quota · {name}; every 5h / every 7d; under pace / over pace; Today shows the top model and its current effort when known. 7 days shows only the top model name
- 情形：One subscription; fresh reading
- 要看到：Name, plan; each window, remaining, reset, pace note; reserve; today and 7-day usage; each row names the model with the most tokens in its range when known. Today also shows its current effort when known. The 7-day row shows only the model name; time strip
- 操作：Window row shows the gap; usage row opens Usage
- 不能出现：other subscriptions
- 出处：design v5; #3815
- 代码与设计不同处：Code differs: it writes "Below/Above even pace" in English and writes nothing within 5 points of even pace. Chinese writes "用得比时间慢" / "用得比时间快" for the two pace notes.

## 3. conclusion-calm

- 中文字样：够用到下次重置（一个）/ 都够用到下次重置（多个）（按当前速度）
- 英文字样：Lasts to the reset / All last to their reset (at current pace)
- 情形：No run-out, used-up return or announcement ahead
- 要看到：Bottom line states that readings last to the reset
- 操作：Previous / next event keys
- 不能出现：subscription name
- 出处：design v5
- 代码与设计不同处：Code differs: the Deck says "{range}内没有已知变化" / "No known changes in the next 7d". Prototype words stand until the owner says otherwise. With a reset ahead the bottom line names that event instead ("Codex 周额 日 10:40 重置").

## 4. conclusion-run-out

- 中文字样：按当前速度，{名称} 每周额度约 周五 15:30 用完
- 英文字样：At this pace, {name} weekly runs out ~Fri 15:30
- 情形：A fresh window will run out before its reset
- 要看到："!" on the window; line with window, estimated time, basis
- 操作：Name opens that subscription
- 不能出现：calm sentence
- 出处：design v5

## 5. old

- 中文字样：12 分钟前 / 上次 09:20
- 英文字样：12m ago / last 09:20
- 情形：Last valid reading is 10 minutes old or more, last read not failed
- 要看到：Grey numbers, age in place of the plan; no "!"
- 操作：none
- 不能出现：run-out warning, running lamp
- 出处：design v5; decision (D943)

## 6. failed-reading-user-must-act

- 中文字样：? 登录过期 · 上次成功 09:20；灰色数字是上次读到的，读到新数会自动更新
- 英文字样：? Sign-in expired · last ok 09:20; Greyed numbers are from then; a new read replaces them
- 情形：Read before; login expired or permission lost; last reading still valid
- 要看到："?"; grey numbers; cause; time of last good read; one action
- 操作：重试 ⏎ / Retry; 订阅管理 / Subscriptions
- 不能出现：run-out warning, pace note
- 出处：design v5; decision (D943)

## 7. failed-reading-no-action

- 中文字样：连不上服务 · 上次成功 09:20
- 英文字样：Can't reach the service · last ok 09:20
- 情形：Read before; network failure or format failure that no app update fixes; last reading still valid
- 要看到：Grey numbers with the old mark; cause line; no "?"
- 操作：现在重试 / Retry now
- 不能出现："?" mark, run-out warning
- 出处：decision (D943); owner 2026-12-24

## 8. failed-reading-app-update

- 中文字样：返回格式变了 · 上次成功 09:20；更新 ModelPlan
- 英文字样：The returned format changed · last ok 09:20; Update ModelPlan
- 情形：Read before; vendor-format or parse failure that an app update can fix; last reading still valid
- 要看到：Grey numbers with the old mark; the present cause, last successful read and recovery step
- 操作：检查更新 / Check for updates; without an updater 订阅管理 / Subscriptions
- 不能出现："?" mark, run-out warning, second button
- 出处：coordinator decision 2026-12-30, #4196

## 9. failed-no-valid-reading-must-act

- 中文字样：登录过期 · 上次成功 12/18；那次读到的数已经过期，重新登录后会再读
- 英文字样：Sign-in expired · last ok 12/18; The last numbers have expired; sign in to read again
- 情形：Read before; no reading still valid; user must act
- 要看到："?", cause, date of last good read, one action; no numbers
- 操作：重试 ⏎ or 打开系统设置
- 不能出现：numbers, bars, times
- 出处：decision (D943); owner 2026-12-24

## 10. failed-without-last-reading

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Failed and never read successfully
- 要看到：Subscription not shown
- 操作：Handled in Subscriptions
- 不能出现：whole row
- 出处：decision (D943)

## 11. failed-no-information-no-action

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Read before, nothing still valid, user need not act
- 要看到：Subscription not shown
- 操作：none
- 不能出现：whole row
- 出处：decision (D943)
- 代码与设计不同处：Code on main differs: a subscription with nothing still valid is still listed: the ZCode placeholder with "?", any other tool as a row with its failed date and no numbers.

## 12. all-failed-kept

- 中文字样：现在都读不到
- 英文字样：Nothing can be read now
- 情形：Every listed subscription only has kept readings from failed reads
- 要看到：Grey rows; bottom line says nothing can be read
- 操作：Row opens that subscription
- 不能出现：run-out and reset conclusions
- 出处：design v5

## 13. never-read

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Connected or detected, no reading yet
- 要看到：Not shown on the Deck quota list
- 操作：none
- 不能出现：whole row, "?" mark
- 出处：decision (D943)

## 14. consent-first-run

- 中文字样：找到 3 个订阅的登录，读之前先逐个问你
- 英文字样：Found 3 sign-ins; we ask about each one before reading
- 情形：First run; tools found, none allowed
- 要看到：One first-run page, then consent per tool
- 操作：Open a tool to review
- 不能出现：quota numbers
- 出处：decision (D940-2); design v5
- 代码与设计不同处：Code on main differs: with the app's subscription list the page says "No subscriptions yet" and lists no tool.

## 15. no-permission-consent-later

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：A tool not yet allowed while other subscriptions have readings
- 要看到：Not shown (no information)
- 操作：Allow in Subscriptions
- 不能出现：whole row
- 出处：decision (D943)

## 16. no-permission-system

- 中文字样：没有读取权限；系统设置 › 隐私与安全性 › 完全磁盘访问 › 打开 ModelPlan
- 英文字样：No permission to read; System Settings › Privacy & Security › Full Disk Access › ModelPlan
- 情形：Read before; file or Full Disk Access permission lost
- 要看到："?", cause, where to grant it, grey numbers if still valid
- 操作：打开系统设置 ⏎ / Open System Settings
- 不能出现：run-out warning
- 出处：design v5

## 17. no-permission-keychain

- 中文字样：需要钥匙串访问权限；在订阅管理中查看该工具的钥匙串访问权限
- 英文字样：Keychain access needed; Review this tool’s Keychain access in Subscriptions.
- 情形：Read before; Keychain access missing
- 要看到："?", cause, pointer to Subscriptions
- 操作：订阅管理 / Subscriptions
- 不能出现：retry button
- 出处：owner 2026-12-24

## 18. hidden-one

- 中文字样：已隐藏 · 已停止读取
- 英文字样：Hidden · reading paused
- 情形：One subscription hidden, others visible
- 要看到：Hidden one absent; others unchanged. Subscriptions window says hidden
- 操作：Restore in Subscriptions
- 不能出现：its row, lane, conclusion
- 出处：decision (D831); design v5

## 19. all-hidden

- 中文字样：订阅已全部隐藏；在订阅管理里恢复显示
- 英文字样：All subscriptions are hidden; Restore one in Subscriptions
- 情形：Every connected subscription hidden
- 要看到：Deck says all are hidden
- 操作：订阅管理 / Subscriptions
- 不能出现：rows, strip
- 出处：owner 2026-12-24

## 20. some-hidden-rest-empty

- 中文字样：没有额度可以显示；有订阅已隐藏，到订阅管理里查看
- 英文字样：No quota to show; Some are hidden. Check Subscriptions
- 情形：Some hidden; the rest have no information
- 要看到：Says there is nothing to show
- 操作：订阅管理 / Subscriptions
- 不能出现：rows, strip
- 出处：owner 2026-12-24

## 21. none-has-information

- 中文字样：没有额度可以显示
- 英文字样：No quota to show
- 情形：Subscriptions connected, none hidden, none has information
- 要看到：No rows; one line says there is nothing to show
- 操作：订阅管理 / Subscriptions
- 不能出现：rows, strip
- 出处：design v5; owner 2026-12-24

## 22. no-tool

- 中文字样：接入一个工具 / 去设置里打开
- 英文字样：Add a tool / Turn on in Settings
- 情形：No tool found, or tool readers off
- 要看到：Says how to add or turn on
- 操作：Opens Settings
- 不能出现：rows, strip
- 出处：design v5
- 代码与设计不同处：Code differs: "还没有订阅 · 在订阅管理里接入一家" / "No subscriptions yet · Add one in Subscriptions".

## 23. reading

- 中文字样：正在读取额度…；ModelPlan 会自动重试
- 英文字样：Reading quotas…; ModelPlan retries on its own
- 情形：Engine busy, no rows yet
- 要看到：Waiting line
- 操作：none
- 不能出现：rows, strip
- 出处：owner 2026-12-24

## 24. used-up

- 中文字样：用完；2 小时后恢复；等它恢复；{名称} 周额 周四 12:42 恢复
- 英文字样：Used; back in 2h; wait for the reset; {name} weekly back Thu 12:42
- 情形：A plan window has 0 left
- 要看到："用完", empty bar, time until it returns; line gives the return time
- 操作：Name in line opens it
- 不能出现：percentage, run-out warning
- 出处：design v5
- 代码与设计不同处：Code on main differs: English writes "Resets in 2h" for "back in 2h"; Chinese writes "2时后恢复" for "2 小时后恢复"; the line reads "{name} back Thu 12:42" / "{名称} 四 12:42 恢复" (no window name, a one-character Chinese weekday).

## 25. used-up-unknown-return

- 中文字样：用完；恢复时间未知
- 英文字样：Used; unknown
- 情形：Used up, return time unknown
- 要看到："用完" and unknown time
- 操作：none
- 不能出现：countdown, time needle
- 出处：design v5
- 代码与设计不同处：Code writes "Time unknown" where the prototype writes "unknown". Chinese writes "时间未知" for "恢复时间未知".

## 26. paid-use-api

- 中文字样：按量付费，没有额度；今天；7天；估算，按官方价
- 英文字样：pay as you go, no quota; Today; 7d; estimate, list price
- 情形：Pay-per-use API account, no quota
- 要看到：Today and 7-day spend; no reset
- 操作：Row opens it
- 不能出现：bars, percentages, reset
- 出处：design v5
- 代码与设计不同处：Code differs: it shows wallet balance and no spend (see prepaid-balance).

## 27. paid-use-overage

- 中文字样：超额按量 · 2 小时后恢复
- 英文字样：Overage · resets in 2h
- 情形：Plan window exhausted but extra use is billed
- 要看到：0% and paid-overage note with return time
- 操作：none
- 不能出现："用完"
- 出处：owner 2026-12-24

## 28. prepaid-balance

- 中文字样：¥12.50 钱包余额；按量付费；不设重置
- 英文字样：¥12.50 Wallet balance; Pay as you go; No reset cycle
- 情形：Account with a prepaid wallet balance
- 要看到：Balance; pay as you go; no reset
- 操作：Row opens it
- 不能出现：bars, reset times, spend
- 出处：owner 2026-12-24
- 代码与设计不同处：Code on main differs: English writes the amount as "CN¥12.50"; the opened page shows local spend, or "No record", in place of the balance. The last words are "No reset" / "没有重置" ("Pay as you go · No reset" / "按量付费 · 没有重置" on the opened page).

## 29. monthly-only

- 中文字样：月；每 30 天
- 英文字样：Month; every 30d
- 情形：Only monthly quota
- 要看到：Month column only; 30-day range on that page
- 操作：Row opens it
- 不能出现：5h and week columns
- 出处：design v5
- 代码与设计不同处：Code on main differs: English writes "Every 30 days".

## 30. monthly-mixed

- 中文字样：周 / 月；月 · 12天后
- 英文字样：Week / Month; mo · in 12d
- 情形：Weekly and monthly subscriptions together
- 要看到：Second column headed both; monthly cell prefixed
- 操作：Row opens it
- 不能出现：none
- 出处：design v5

## 31. monthly-overage

- 中文字样：按量付费可用；现在用不了；额度内可用
- 英文字样：Available, pay-as-you-go; Unavailable now; Available
- 情形：Copilot has used 300 of 300 requests and resets in five days, with or without paid extra use
- 要看到：On 30 days, a paid band or an unavailable band up to the reset, then the included band
- 操作：Point at each band
- 不能出现：Included use before the reset
- 出处：#3829

## 32. announced-reset

- 中文字样：官方公告 周五 20:42 重置（待确认）
- 英文字样：announced reset Fri 20:42 (unconfirmed)
- 情形：Official reset announced, unconfirmed
- 要看到：Diamond on the lane; line with time
- 操作：Previous / next event
- 不能出现：none
- 出处：design v5

## 33. confirmed-reset

- 中文字样：{时间} 额外重置（已确认）
- 英文字样：extra reset {time} (confirmed)
- 情形：Announced extra reset confirmed
- 要看到：Line with time
- 操作：Previous / next event
- 不能出现："unconfirmed"
- 出处：owner 2026-12-24

## 34. peak-known

- 中文字样：斜线 = 高峰 工作日 10–18
- 英文字样：Hatching = peak, weekdays 10–18
- 情形：One subscription, known peak hours, range up to 7 days
- 要看到：Hatching and legend
- 操作：none
- 不能出现：legend on All view and 30-day range
- 出处：design v5
- 代码与设计不同处：Code on main differs: the legend gives clock hours ("10:00–18:00"), never "weekdays 10–18".

## 35. peak-unavailable

- 中文字样：读不到高峰规则
- 英文字样：Peak rules unavailable
- 情形：Peak rules cannot be read
- 要看到：Says rules are unavailable
- 操作：none
- 不能出现：hatching
- 出处：owner 2026-12-24

## 36. peak-tentative

- 中文字样：斜线 = 高峰 {时段}（暂定）
- 英文字样：Hatching = peak, {hours} (tentative)
- 情形：Peak hours tentative
- 要看到：Legend marked tentative
- 操作：none
- 不能出现：none
- 出处：owner 2026-12-24

## 37. rows-1

- 中文字样：够用到下次重置
- 英文字样：Lasts to the reset
- 情形：Exactly one subscription, All view on Deck
- 要看到：All list with one row; single-subscription sentence
- 操作：Row opens it
- 不能出现：paging
- 出处：design v5
- 代码与设计不同处：Code titles a single-subscription list as "额度 · {name}" rather than "额度 · 全部". With a reset ahead the bottom line names it ("Codex 周额 日 10:40 重置"), not "够用到下次重置".

## 38. rows-2-4

- 中文字样：额度 · 全部；都够用到下次重置
- 英文字样：Quota · All; All last to their reset
- 情形：Two to four subscriptions
- 要看到：One row each; strip lanes
- 操作：Row opens it
- 不能出现：paging
- 出处：design v5
- 代码与设计不同处：Code on main differs: the bottom line names the next event ("{name} weekly resets Sun 10:40") or says "No known changes in the next 7 days" (see conclusion-calm).

## 39. rows-5-plus

- 中文字样：1–4 / 6；（第 2 页）
- 英文字样：1–4 / 6; (page 2)
- 情形：Five or more subscriptions
- 要看到：Pages of four; range marker; event on another page says which
- 操作：翻页 / Next key
- 不能出现：subscriptions outside the page
- 出处：design v5
- 代码与设计不同处：Code differs: marker is page count "1/2". (The dense eight-row list in the prototype is the Glance, not this page.) The English page key reads "Page", not "Next".

## 40. long-name

- 中文字样：{名称前段}…
- 英文字样：{start of name}…
- 情形：Name wider than its column
- 要看到：Name cut with ellipsis; times are never cut; twins add a short tag
- 操作：Row opens it
- 不能出现：end of name; secondary grey text when no room
- 出处：design v5

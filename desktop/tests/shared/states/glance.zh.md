<!-- SPDX-License-Identifier: MIT -->
<!-- 由 glance.json 和 movements.json 生成，请勿手改。重新生成：node desktop/tests/shared/states/glance-widget-view.mjs -->

# Glance 状态表（59 个状态）

## 1. top-key-full-panel

- 中文字样：完整面板
- 英文字样：Full panel
- 情形：Any Glance state
- 要看到：Key with mark and word, same word whether the Deck is open or not; its small screen shows where the Deck will land
- 操作：完整面板 / Full panel P18
- 不能出现：none
- 放不下时：Key 76 x 24 px: mark + word centred; 4 px gap in English (design), mark never dropped.
- 出处：decision (D935)
- 引擎场景：normal

## 2. glance-update-available

- 中文字样：ModelPlan｜有新版本 {version} ›
- 英文字样：ModelPlan｜update available {version} ›
- 情形：A newer version of ModelPlan is known and has neither been skipped nor withdrawn
- 要看到：The update line comes first and uses the version shown in About. Each version lights once. Read stays read after restart. With automatic checks off nothing lights.
- 操作：Press anywhere on the line to close Glance, then open the update P38
- 不能出现：Skipped or withdrawn versions; macOS notification
- 出处：#4555
- 代码与设计不同处：[differs: native] The line names no version and a press does nothing.

## 3. glance-counted-used

- 中文字样：已用比例
- 英文字样：% used
- 情形：Percentages count what is used and at least one is visible
- 要看到：One label in the header for all percentages; each bar still shows what is left
- 操作：Subscription P13
- 不能出现：Label when percentages count what is left or there are no percentages
- 放不下时：Header x 132-184 pt, right aligned. Window headings, percentages and ! keep their places with four and eight rows.
- 出处：#3896
- 引擎场景：counted_used

## 4. top-key-alerts

- 中文字样：{n} 条未读提醒 / 没有未读提醒；再按「提醒」= 全部已读 / 再按「提醒」收起
- 英文字样：{n} unread alerts / No unread alerts; press Alerts again = all read / press Alerts again to close
- 情形：Alerts key pressed
- 要看到：Unread count line and up to four alerts in place of the strip
- 操作：Subscription P13 · Alerts key again
- 不能出现：conclusion, strip
- 放不下时：Four 20 px rows; subscription name 70 px, message ellipsis, time right-aligned.
- 出处：design v5
- 引擎场景：normal

## 5. rows-1

- 中文字样：额度 · {名称}；周 / 5时 / 月；每 7 天 / 每 5 小时 / 每 30 天；可重置 {n} 次；{t}到期
- 英文字样：Quota · {name}; Week / 5h / Month; every 7d / every 5h / every 30d; Spare resets {n}×; exp. {t}
- 情形：Exactly one subscription with a readable value
- 要看到：Name and plan in header; one row per window (week, 5h, third) with %, bar, time, period, pace; reserve row; conclusion; lanes per window
- 操作：Subscription P13
- 不能出现：second column headings, usage rows
- 放不下时：48 px rows, four fit; label 112 px, value at x 150, pace note x 246-330 (two lines in code).
- 出处：design v5
- 引擎场景：one

## 6. rows-2-4

- 中文字样：额度 · 全部；5时 / 周；{t}后重置；都够用到下次重置（按当前速度）
- 英文字样：Quota · All; 5h / Week; Resets in {t}; All last to their reset (at current pace)
- 情形：Two to four subscriptions
- 要看到：One 48 px row each: name, plan (and reserve), 5h and week/month cells; conclusion; one lane each
- 操作：Subscription P13
- 不能出现：usage column, paging
- 放不下时：2-4 rows: name 112 px incl. arrow (x 30-142), plan 112 px under it; two 80 px cells at x 150 and 246. Name ends with an ellipsis; plan ellipsis; numbers and times never cut.
- 出处：design v5; #4257
- 引擎场景：calm
- 代码与设计不同处：The cells give the time alone, "in {t}" / "{t}后" (#4257). [differs: engine]

## 7. rows-5-8

- 中文字样：额度 · 全部 {n} 个；其余 {n} 个都够用到下次重置
- 英文字样：Quota · All {n}; The other {n} last to their reset
- 情形：Five to eight subscriptions
- 要看到：Dense rows (32 px for 5-6, 24 px for 7-8), no plan line; return time at bar end of the main cell; three lanes and one rest line
- 操作：Subscription P13
- 不能出现：plan line, paging, lanes beyond three
- 放不下时：5+ rows: name 108 px (82 with a twin tag, tag ends at x 134); cells 80 px. The bar-end time goes first ("in"/"后" word, then the whole time), never the number.
- 出处：design v5
- 引擎场景：calm_six

## 8. rows-9-plus

- 中文字样：额度 · 全部 {n} 个；另外 {n} 个
- 英文字样：Quota · All {n}; {n} more
- 情形：Nine or more subscriptions
- 要看到：Seven dense rows; last row counts and names the rest (" ?", " used", " !"). (v5 holds an older last-row wording, "另外 N 个在完整面板里"; the dense layout in effect says "另外 N 个")
- 操作：+N P14
- 不能出现：rows 8 and beyond, paging
- 放不下时：One 10 px line x 30-330: "N more" (max 90 px) then names with ellipsis; names are cut first.
- 出处：design v5
- 引擎场景：nine

## 9. lanes-rest

- 中文字样：其余 {n} 个都够用到下次重置；其余 {n} 个里，{m} 个够用到下次重置；另有 {n} 个在这 7 天内有变化，见上方各行；{n} 个都没有当前额度读数
- 英文字样：The other {n} last to their reset; {m} of the other {n} last to their reset; {n} more change in these 7 days, see the rows; None of the {n} has a current quota reading
- 情形：Five or more; some or all have no lane
- 要看到：One line about the others under three lanes, or about all tools when no lane is picked. No line when all await consent.
- 操作：none
- 不能出现：individual lanes
- 放不下时：One 10 px line, ~296 px, ellipsis at end.
- 出处：design v5
- 引擎场景：some_judged_six
- 代码与设计不同处：Code also has "其余 N 个没有已知的提前用完 / No early run-out known for the other N". main writes "够用到恢复" for "够用到下次重置", and "还有 {n} 个这 7 天里有变化，看上面的行" for "另有 {n} 个在这 7 天内有变化，见上方各行".

## 10. monthly-column-only

- 中文字样：月；{t}后重置
- 英文字样：Month; Resets in {t}
- 情形：All subscriptions monthly only
- 要看到：One column headed Month; lanes on 30 days
- 操作：Subscription P13
- 不能出现：5h and week columns, 7-day range
- 放不下时：Header 40 px: title from x 30, column words at x 150 and 246; a column word is left out if the title reaches it; plan at right edge gives way to column words.
- 出处：design v5; #4257
- 引擎场景：months
- 代码与设计不同处：The cells give the time alone, "in {t}" / "{t}后" (#4257). [differs: engine]

## 11. second-column-mixed

- 中文字样：周 / 月；月 · {t}后
- 英文字样：Week / Month; mo · in {t}
- 情形：Weekly and monthly subscriptions together, or month is what stops one
- 要看到：Second column headed both; a monthly value is prefixed
- 操作：Subscription P13
- 不能出现：the week of a subscription whose month is tighter
- 放不下时：5+ rows: name 108 px (82 with a twin tag, tag ends at x 134); cells 80 px. The bar-end time goes first ("in"/"后" word, then the whole time), never the number. For an unknown return, keep the month name. In a dense cell use "mo unknown" / "月 未知" if it fits, otherwise "mo —" / "月 —", never "?".
- 出处：design v5; CR-4412b (#4412)
- 引擎场景：week_and_month
- 代码与设计不同处：The native view omits the detail if neither form fits. #4412 adds the short form.

## 12. monthly-mcp

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：ZCode monthly call count (MCP) beside plan windows
- 要看到：Never the main number; not shown on the Glance
- 操作：none
- 不能出现：MCP count
- 放不下时：Nothing drawn.
- 出处：design v5
- 引擎场景：mcp

## 13. current

- 中文字样：{t}后重置
- 英文字样：Resets in {t}
- 情形：Fresh reading under 10 minutes
- 要看到：White main number, grey other, bar with time needle, the time to reset with its word
- 操作：Subscription P13
- 不能出现：use figures, speed
- 放不下时：80 px cell, 10 px second line. Design has no fallback for 2-4 rows; code (fitGlance) takes a shorter form: words before the time drop first.
- 出处：design v5; #4257
- 引擎场景：normal
- 代码与设计不同处：The cell gives the time alone, "in {t}" / "{t}后" (#4257). [differs: engine]

## 14. old

- 中文字样：{n} 分钟前 / 上次 09:20
- 英文字样：{n}m ago / last 09:20
- 情形：Last valid reading 10 minutes old or more, last read not failed
- 要看到：Grey numbers, age in place of plan, grey lane; no "!"
- 操作：Subscription P13
- 不能出现：run-out warning, running lamp, lane pattern (announced mark and peak hatching stay)
- 放不下时：2-4 rows: name 112 px incl. arrow (x 30-142), plan 112 px under it; two 80 px cells at x 150 and 246. Name ends with an ellipsis; plan ellipsis; numbers and times never cut.
- 出处：design v5
- 引擎场景：old

## 15. kept-dense-old

- 中文字样：旧 09:20
- 英文字样：old 09:20
- 情形：Old or kept reading in 5+ rows
- 要看到：Grey numbers; no plan line to carry the age
- 操作：Subscription P13
- 不能出现：bar-end time of the kept window
- 放不下时：behind the name; the name gives way first, never the time
- 出处：coordinator 2026-12-24 (D946)
- 引擎场景：dense_old

## 16. failed-reading-no-action

- 中文字样：读不到 · 上次 09:20
- 英文字样：Can't read · last 09:20
- 悬停全句（中文）：连不上服务 · 上次成功 09:20
- 悬停全句（英文）：Can't reach the service · last ok 09:20
- 情形：Read before; timeout, offline or vendor format; last reading still valid; tool need not be touched
- 要看到：Grey numbers with the old mark; no "?"
- 操作：Subscription P13
- 不能出现："?" mark, run-out warning
- 放不下时：2-4 rows: name 112 px incl. arrow (x 30-142), plan 112 px under it; two 80 px cells at x 150 and 246. Name ends with an ellipsis; plan ellipsis; numbers and times never cut.
- 出处：design v5; coordinator 2026-12-24 (D946)
- 引擎场景：failed_kept

## 17. failed-reading-earlier-day

- 中文字样：读不到 · 上次 12/14
- 英文字样：Can't read · last 12/14
- 悬停全句（中文）：连不上服务 · 上次成功 12/14 23:30
- 悬停全句（英文）：Can't reach the service · last ok 12/14 23:30
- 情形：Two to four rows, a failed read with a valid reading from an earlier day and no action needed
- 要看到：The date beside the last-read label, the reset time beside it and the full timestamp in the tooltip
- 操作：Subscription P13
- 不能出现：Question mark and run-out warning
- 放不下时：The plan and reset time fit on the same line without truncation.
- 出处：#3745
- 引擎场景：unreadable

## 18. failed-reading-user-must-act

- 中文字样：? 登录过期
- 英文字样：? Sign-in expired
- 情形：Read before; sign-in expired or permission lost; last reading still valid
- 要看到：grey numbers stay; "?" before the plan line; time of the last good read in the tooltip and spoken text
- 操作：Subscription P13
- 不能出现：run-out warning, pace note
- 放不下时：From x 150 to the glass edge (~180 px; design caps the cause at 160 px with an ellipsis); second line 10 px.
- 出处：decision (owner 2026-12-24, quota table); coordinator 2026-12-24 (D946)
- 引擎场景：unreadable

## 19. failed-no-valid-reading-must-act

- 中文字样：? 登录过期；上次成功 12/18
- 英文字样：? Sign-in expired; last ok 12/18
- 情形：Read before; nothing still valid; user must act
- 要看到：cause in the cell area, second line the last good read. Same pattern: 没有读取权限 / No permission to read; 需要钥匙串权限 / Keychain needed. A deliberate sign-out is hidden, an expired sign-in is not
- 操作：Subscription P13
- 不能出现：numbers, bars, times, lane values
- 放不下时：From x 150 to the glass edge (~180 px; design caps the cause at 160 px with an ellipsis); second line 10 px.
- 出处：decision (owner 2026-12-24, quota table); coordinator 2026-12-24 (D946)
- 引擎场景：causes
- 代码与设计不同处：Code writes "? 读不到 / ? Can't read" with no cause in the cells; lane says "读不到".

## 20. failed-cause-texts

- 中文字样：登录过期 / 没有读取权限 / 需要钥匙串访问权限
- 英文字样：Sign-in expired / No permission to read / Keychain access needed
- 情形：Cause shown in a "?" row
- 要看到：Cause by type: sign-in, permission, Keychain. A failure the user has nothing to do about, such as a network or format failure, has no "?" row (D943)
- 操作：Fixing is done on the Deck or Subscriptions
- 不能出现：hint line when no room
- 放不下时：From x 150 to the glass edge (~180 px; design caps the cause at 160 px with an ellipsis); second line 10 px.
- 出处：decision (owner 2026-12-24, quota table); D943 (#2990) for the causes with a row
- 引擎场景：causes

## 21. saved-key-waits

- 中文字样：保存的密钥需要授权；上次成功 12/12
- 英文字样：Saved key needs permission; last ok 12/12
- 情形：An older saved key is unresolved and no reading remains valid
- 要看到：Question mark, whole cause, last successful read on the second line.
- 操作：Subscription P13
- 不能出现：Figures and step
- 放不下时：Keep the cause whole.
- 出处：#4291; #4300 #issuecomment-8249240998, #issuecomment-8251932686
- 代码与设计不同处：no scene yet; the engine lacks the unresolved key state. [differs: engine]

## 22. failed-without-last-reading

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Failed and never read (including signed out before first read)
- 要看到：Not shown
- 操作：Handled in Subscriptions
- 不能出现：whole row and lane
- 放不下时：Nothing drawn.
- 出处：decision (D942, D943)
- 引擎场景：never_read

## 23. failed-no-information-no-action

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Read before, nothing still valid, user need not act (tool not open, timeout, offline)
- 要看到：Not shown
- 操作：none
- 不能出现：whole row and lane
- 放不下时：Nothing drawn.
- 出处：decision (D943)
- 引擎场景：no_information

## 24. all-failed-kept

- 中文字样：现在都读不到
- 英文字样：Nothing can be read now
- 情形：Every shown row only has kept readings from failed reads
- 要看到：Grey rows; one line
- 操作：Subscription P13
- 不能出现：run-out and reset conclusions
- 放不下时：One 300 px line (x 30-330). Name max 140 px (ellipsis). The grey basis "(at current pace)" drops first; then the window name (code); the time is never cut.
- 出处：design v5
- 引擎场景：all_kept

## 25. some-unreadable-rest-last

- 中文字样：读得到的 {n} 个都够用到下次重置（按当前速度）
- 英文字样：The {n} that can be read last (at current pace)
- 没有判断时（中文）：现在还看不出会不会提前用完
- 没有判断时（英文）：Too early to tell if it lasts
- 没有当前读数时（中文）：没有当前读数
- 没有当前读数时（英文）：No current reading
- 情形：Some rows are not current; all current ones last
- 要看到：Count of those that can be read
- 操作：Subscription P13
- 不能出现：basis when no room
- 放不下时：One 300 px line (x 30-330). Name max 140 px (ellipsis). The grey basis "(at current pace)" drops first; then the window name (code); the time is never cut.
- 出处：design v5; coordinator 2026-12-24 (D946)
- 引擎场景：some_unread

## 26. one-readable-rest-last

- 中文字样：{name}够用到下次重置，其余读不到
- 英文字样：{name} lasts to its next reset; the rest can't be read
- 情形：Only one subscription can be read and its quotas last to the next reset
- 要看到：The name of the readable subscription
- 操作：Subscription P13
- 不能出现：Count of readable subscriptions
- 放不下时：The name can end in an ellipsis. The rest of the sentence stays whole.
- 出处：#3745
- 引擎场景：failed_kept

## 27. conclusion-calm

- 中文字样：够用到下次重置 / 都够用到下次重置（按当前速度）
- 英文字样：Lasts to the reset / All last to their reset (at current pace)
- 情形：No run-out, used-up return or announcement ahead
- 要看到：Readings last to the reset
- 操作：none
- 不能出现：subscription name
- 放不下时：One 300 px line (x 30-330). Name max 140 px (ellipsis). The grey basis "(at current pace)" drops first; then the window name (code); the time is never cut.
- 出处：design v5
- 引擎场景：calm

## 28. conclusion-run-out

- 中文字样：{名称} › 预计提前约 2 天用完
- 英文字样：{name} › may run out ~2d early
- 情形：A fresh window runs out before its reset
- 要看到："!" on the week figure, which names the window; one line with the name and how much earlier; it comes first (D926)
- 操作：Subscription P13
- 不能出现：window name and basis in the line, the calm sentence, use figures, speed
- 放不下时：One 300 px line (x 30-330). Name max 140 px (ellipsis). The grey basis "(at current pace)" drops first; then the window name (code); the time is never cut.
- 出处：design v5; #4257
- 引擎场景：friday_risk
- 代码与设计不同处：The line reads "按当前速度，{名称} 每周额度约 周五 15:30 用完" / "At this pace, {name} weekly runs out ~Fri 15:30" (#4257). [differs: engine]

## 29. used-up

- 中文字样：用完；{t}后恢复；{名称} 周四 12:42 恢复；{名称} 官方预告 周三 06:30 前重置（如果包含你的账号）
- 英文字样：Used; resets in {t}; {name} resets Thu 12:42; {name} announced reset by Wed 06:30 (if it covers your account)
- 情形：A plan window has 0 left
- 要看到："用完", empty bar, time until it returns; line gives the return time. An announced reset of this plan counts for that return only when it is at most 24 hours ahead, before the regular reset, and this account's reading says it has not arrived. Then the line reads as the fourth text and no longer gives the regular return, the row counts to the announced time and the lane ends there (row strip). The condition always stands with it: written in the line; the cell and the lane have no room, so the row's hover and speech say the fourth text. Further ahead the line, the row and the lane all keep the regular return, and the announcement is only its mark on the strip. A date without a clock time names the day alone
- 操作：Subscription P13
- 不能出现：percentage, run-out warning; within 24 hours, the regular return as the return time; further ahead, the announced time, "官方预告" / "announced reset" and "（如果包含你的账号）" / "(if it covers your account)"
- 放不下时：80 px cell, 10 px second line. Design has no fallback for 2-4 rows; code (fitGlance) takes a shorter form: words before the time drop first.
- 出处：design v5; #4257; #4259; #4716
- 引擎场景：thursday_return
- 代码与设计不同处：English writes "back in {t}" and "{name} back Thu 12:42" (#4257). With an announced reset at most 24 hours ahead the line gives the regular return, beside it for Codex the announced time, and the row and the strip keep the regular return (#4668). [differs: engine]

## 30. used-up-unknown-return

- 中文字样：用完；恢复时间未知
- 英文字样：Used; unknown
- 情形：Used up, return time unknown
- 要看到："用完" and unknown time
- 操作：none
- 不能出现：countdown, time needle
- 放不下时：80 px cell, 10 px second line. Design has no fallback for 2-4 rows; code (fitGlance) takes a shorter form: words before the time drop first. In a dense month cell, keep "unknown" / "未知" when it fits. Otherwise use "mo —" / "月 —", never "?". The tooltip, card and VoiceOver always give the full sentence.
- 出处：design v5; CR-4412b (#4412)
- 引擎场景：used_up_unknown
- 代码与设计不同处：The native view omits the detail if neither form fits. #4412 adds the short form.

## 31. everything-used-up

- 中文字样：{名称} 周四 12:42 恢复
- 英文字样：{name} resets Thu 12:42
- 情形：Every subscription has no usable quota; a return time is known
- 要看到：All cells used up; line names the first to return
- 操作：Subscription P13
- 不能出现：percentages
- 放不下时：One 300 px line (x 30-330). Name max 140 px (ellipsis). The grey basis "(at current pace)" drops first; then the window name (code); the time is never cut.
- 出处：design v5; #4257; #4259
- 引擎场景：thursday_return
- 代码与设计不同处：English writes "{name} back Thu 12:42" (#4257). [differs: engine]

## 32. everything-used-up-unknown

- 中文字样：现在都用不了 · 恢复时间未知
- 英文字样：Nothing available · return unknown
- 情形：Everything used up, no return time known
- 要看到：All used up; one line
- 操作：Subscription P13
- 不能出现：name, times
- 放不下时：One 300 px line (x 30-330). Name max 140 px (ellipsis). The grey basis "(at current pace)" drops first; then the window name (code); the time is never cut.
- 出处：coordinator 2026-12-24 (D946)
- 引擎场景：all_used_up_unknown

## 33. paid-use-api

- 中文字样：$3.40 今天 / 今天 · 按量付费，没有额度
- 英文字样：$3.40 today / today · pay as you go, no quota
- 情形：Pay-per-use account with spend history
- 要看到：Today's spend, no bars
- 操作：Subscription P13
- 不能出现：bars, reset
- 放不下时：2-4 rows: name 112 px incl. arrow (x 30-142), plan 112 px under it; two 80 px cells at x 150 and 246. Name ends with an ellipsis; plan ellipsis; numbers and times never cut.
- 出处：design v5
- 引擎场景：spent_today

## 34. paid-use-overage

- 中文字样：超额 · 2时后
- 英文字样：Overage · 2h
- 悬停全句（中文）：超额按量 · 2时后恢复
- 悬停全句（英文）：Overage · resets in 2h
- 情形：Plan window exhausted, extra use billed
- 要看到：0% and a paid note with return time
- 操作：Subscription P13
- 不能出现："用完"
- 放不下时：80 px cell, 10 px second line. Design has no fallback for 2-4 rows; code (fitGlance) takes a shorter form: words before the time drop first.
- 出处：decision (owner 2026-12-24, quota table); coordinator 2026-12-24 (D946)
- 引擎场景：overage

## 35. prepaid-balance

- 中文字样：¥12.50 余额
- 英文字样：¥12.50 balance
- 悬停全句（中文）：钱包余额
- 悬停全句（英文）：Wallet balance
- 情形：Account with a prepaid wallet balance
- 要看到：Amount and wallet label
- 操作：Subscription P13
- 不能出现：bars, reset times, spend
- 放不下时：Amount in the second column; label below (2-4 rows) or in the 5h column (5+, code). Long amounts drop cents, then go compact; never cut.
- 出处：decision (owner 2026-12-24, quota table); coordinator 2026-12-24 (D946)
- 引擎场景：eight

## 36. tight-announced-reset

- 中文字样：{名称} 官方预告 周三 06:30 前重置（如果包含你的账号）
- 英文字样：{name} announced reset by Wed 06:30 (if it covers your account)
- 情形：Tight quota with an announced reset within 24 hours, before its own reset and not yet arrived on this account
- 要看到：Name, announced deadline and conditional coverage
- 操作：Subscription P13
- 不能出现：ordinary run-out conclusion
- 放不下时：One 300 px line. Name max 140 px (ellipsis). The time is never cut.
- 出处：#3793
- 引擎场景：tight_announced

## 37. announced-reset

- 中文字样：官方预告 周五 16:00 前重置
- 英文字样：announced reset by Fri 16:00
- 情形：Official reset announced, unconfirmed; no run-out or return ahead
- 要看到：Local time. Today is 今天 / today. Up to 6 days ahead use the weekday, later 1月8日 16:00 / Jan 8, 16:00. Same day: 周五 16:00–20:00. Name and short form only. Diamond at the end of the window. The tight line keeps its condition. The same diamond as on the Deck, with a dark centre, 9 pt path, white 1 pt stroke and dark outer edge.
- 操作：Subscription P13
- 不能出现：Calm sentence, links and unconfirmed suffix
- 放不下时：One 300 px line (x 30-330). Name max 140 px (ellipsis). The grey basis "(at current pace)" drops first; then the window name (code); the time is never cut.
- 出处：#4384 #issuecomment-8245962562
- 引擎场景：announced
- 代码与设计不同处：The engine supplies the former announcement and unconfirmed note. [differs: engine]

## 38. date-reset-today

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：A date-only reset falls today, at the start of the Glance lane
- 要看到：The whole diamond is visible, clear of the now line and the start of the bar.
- 操作：Subscription P13
- 不能出现：A diamond partly covered by the now line or the bar edge
- 放不下时：Keep all four points visible.
- 出处：#4288; #4203 #issuecomment-8221256878

## 39. confirmed-reset

- 中文字样：{时间} 额外重置（已确认）
- 英文字样：extra reset {time} (confirmed)
- 情形：Announced extra reset confirmed
- 要看到：Line with time
- 操作：Subscription P13
- 不能出现："unconfirmed"
- 放不下时：One 300 px line (x 30-330). Name max 140 px (ellipsis). The grey basis "(at current pace)" drops first; then the window name (code); the time is never cut.
- 出处：decision (owner 2026-12-24, quota table)
- 引擎场景：confirmed_reset

## 40. confirmed-reset-no-time

- 中文字样：额外重置（已确认）
- 英文字样：extra reset (confirmed)
- 情形：Confirmed extra reset with neither an account restart time nor a feed confirmation time
- 要看到：Keep the confirmation on the same line without a clock.
- 操作：Subscription P13
- 不能出现：Clock, publication time, time of reading or reconnecting, unconfirmed suffix
- 放不下时：Keep the whole confirmation on one line.
- 出处：#4573 #issuecomment-8275445782
- 代码与设计不同处：no scene yet; the engine needs a confirmation time. [differs: engine]

## 41. strip

- 中文字样：今；三 06:30
- 英文字样：now; Wed 06:30
- 情形：Deck-like time strip under the conclusion, read only
- 要看到：Lanes with solid = usable, dots = not, end times, today line, day ticks; no previous/next keys or preview. A used-up wait follows the rule of row used-up: it ends at an announced reset, and writes that time, only when the reset is at most 24 hours ahead; the condition then stands in that row's hover and speech and, when the line is about it, in the line. Further ahead the wait ends at the regular return and writes it, and the announcement is only its mark
- 操作：none
- 不能出现：previous/next keys, preview plate, range switch; an announced time more than 24 hours ahead as the end of a used-up wait
- 放不下时：Lane label 68 px (ellipsis); lane x 104-330. A segment end time is left out when the segment is too short.
- 出处：design v5; #4716
- 引擎场景：normal
- 代码与设计不同处：A used-up wait ends at the regular return also when an announced reset is at most 24 hours ahead (#4668). [differs: engine]

## 42. peak-known-one

- 中文字样：斜线 = 高峰 工作日 10–18
- 英文字样：Hatching = peak, weekdays 10–18
- 情形：One subscription with known peak hours, range up to 7 days
- 要看到：Hatching and legend
- 操作：none
- 不能出现：legend with several subscriptions and on 30 days
- 放不下时：Legend from x 112 at the bottom, ~218 px, one line.
- 出处：design v5
- 引擎场景：peak_one

## 43. peak-known-many

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Several subscriptions, some with peak hours
- 要看到：Hatching on those lanes only, no legend
- 操作：none
- 不能出现：legend
- 放不下时：Lane label 68 px (ellipsis); lane x 104-330. A segment end time is left out when the segment is too short.
- 出处：design v5
- 引擎场景：peak

## 44. peak-unavailable

- 中文字样：读不到高峰规则
- 英文字样：Peak rules unavailable
- 情形：Peak rules cannot be read
- 要看到：one subscription: in the place of the legend; several: tooltip only
- 操作：none
- 不能出现：hatching
- 放不下时：Same legend slot.
- 出处：decision (owner 2026-12-24, quota table); coordinator 2026-12-24 (D946)
- 引擎场景：peak_unavailable

## 45. peak-tentative

- 中文字样：斜线 = 高峰 {时段}（暂定）
- 英文字样：Hatching = peak, {hours} (tentative)
- 情形：Peak hours tentative
- 要看到：Legend marked tentative
- 操作：none
- 不能出现：none
- 放不下时：Same legend slot.
- 出处：decision (owner 2026-12-24, quota table)
- 引擎场景：peak_tentative

## 46. long-name

- 中文字样：{名称前段}…
- 英文字样：{start of name}…
- 情形：Name wider than its column
- 要看到：Name cut with ellipsis; twins get a short tag
- 操作：Subscription P13
- 不能出现：end of name; arrow (code) before name text
- 放不下时：2-4 rows: name 112 px incl. arrow (x 30-142), plan 112 px under it; two 80 px cells at x 150 and 246. Name ends with an ellipsis; plan ellipsis; numbers and times never cut.
- 出处：design v5
- 引擎场景：twins
- 代码与设计不同处：Code gives the row arrow's room to the text first (name max 118 px, not 112).

## 47. running

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：A subscription running within 10 minutes
- 要看到：Small white lamp at the row left
- 操作：none
- 不能出现：lamp when old or failed
- 放不下时：3 px dot left of the logo.
- 出处：decision (D905)
- 引擎场景：normal

## 48. hidden-one

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：One subscription hidden
- 要看到：Absent from rows, lanes, counts and conclusion
- 操作：Restore in Subscriptions
- 不能出现：its row and lane
- 放不下时：Nothing drawn.
- 出处：decision (owner 2026-12-24, quota table)
- 引擎场景：one_hidden

## 49. all-hidden

- 中文字样：订阅已全部隐藏；在订阅管理里恢复显示
- 英文字样：All subscriptions are hidden; Restore one in Subscriptions
- 情形：Every connected subscription hidden
- 要看到：Says all are hidden
- 操作：row link 订阅管理 / Subscriptions above the sentence, in the place of design v5's 接入一个工具
- 不能出现：rows, strip
- 放不下时：Row link 280 px (x 30-310), 14 px; second line 10 px grey.
- 出处：decision (owner 2026-12-24, quota table); coordinator 2026-12-24 (D946)
- 引擎场景：all_hidden

## 50. some-hidden-rest-empty

- 中文字样：没有额度可以显示；有订阅已隐藏，到订阅管理里查看
- 英文字样：No quota to show; Some are hidden. Check Subscriptions
- 情形：Some hidden, the rest have no information
- 要看到：Nothing to show
- 操作：row link 订阅管理 / Subscriptions above the sentence, in the place of design v5's 接入一个工具
- 不能出现：rows, strip
- 放不下时：Row link 280 px (x 30-310), 14 px; second line 10 px grey.
- 出处：decision (owner 2026-12-24, quota table); coordinator 2026-12-24 (D946)
- 引擎场景：hidden_and_nothing

## 51. nothing-readable-none-has-information

- 中文字样：没有额度可以显示
- 英文字样：No quota to show
- 情形：Connected, none hidden, none has information
- 要看到：No rows; one line
- 操作：row link 订阅管理 / Subscriptions above the sentence, in the place of design v5's 接入一个工具
- 不能出现：rows, strip
- 放不下时：One 300 px line (x 30-330). Name max 140 px (ellipsis). The grey basis "(at current pace)" drops first; then the window name (code); the time is never cut.
- 出处：design v5; coordinator 2026-12-24 (D946)
- 引擎场景：nothing_to_show

## 52. no-tool

- 中文字样：接入一个工具；这台 Mac 上没有找到能读的工具
- 英文字样：Add a tool; No tool that can be read was found on this Mac
- 情形：Nothing connected: no readable tool found
- 要看到：Row link to add a tool
- 操作：Opens Settings
- 不能出现：strip, columns
- 放不下时：Row link 280 px (x 30-310), 14 px; second line 10 px grey.
- 出处：design v5
- 引擎场景：empty

## 53. readers-off

- 中文字样：去设置里打开；工具读取已关闭；没有读取任何数据
- 英文字样：Turn on in Settings; Tool readers are off; Nothing is being read
- 情形：Tool readers switched off
- 要看到：Row link to Settings
- 操作：Opens Settings
- 不能出现：strip, columns
- 放不下时：Row link 280 px (x 30-310), 14 px; second line 10 px grey.
- 出处：design v5
- 引擎场景：readers_off

## 54. reading

- 中文字样：正在读取额度…；ModelPlan 会自动重试
- 英文字样：Reading quotas…; ModelPlan retries on its own
- 情形：Engine busy, no rows yet
- 要看到：Waiting line
- 操作：none
- 不能出现：rows, strip
- 放不下时：Two lines; main 300 px, note below.
- 出处：decision (owner 2026-12-24, quota table)
- 引擎场景：loading

## 55. consent-first-run

- 中文字样：找到 3 个订阅的登录，读之前先逐个问你
- 英文字样：3 sign-ins found; we ask first
- 情形：First run: tools found, none allowed
- 要看到：Tool rows waiting; one line
- 操作：Row opens that tool's consent on the Deck
- 不能出现：numbers, strip
- 放不下时：One 300 px line (x 30-330). Name max 140 px (ellipsis). The grey basis "(at current pace)" drops first; then the window name (code); the time is never cut.
- 出处：decision (owner 2026-12-24, quota table); coordinator 2026-12-24 (D946)
- 引擎场景：waiting

## 56. consent-later

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：A tool not yet allowed while others have readings
- 要看到：Not shown
- 操作：Allow in Subscriptions
- 不能出现：whole row
- 放不下时：Nothing drawn.
- 出处：decision (D943)
- 引擎场景：consent_later

## 57. key-removal-unfinished

- 中文字样：?；密钥移除未完成；重新粘贴或移除
- 英文字样：?; Key removal did not finish; Paste it again, or remove it
- 情形：A saved reader key is withheld after unfinished removal
- 要看到：The user must act. Kept numbers are grey with a question mark. Show the cause and next step.
- 操作：Subscription P13
- 不能出现：Running lamp, run-out badge
- 出处：#4633; #4640; #4645
- 代码与设计不同处：no scene yet; the engine lacks the unfinished removal state. [differs: engine]

## 58. run-out-announced-reset

- 中文字样：{名称} › 预计提前约 2 天用完；官方预告 周五 16:00 前重置（如果包含你的账号）
- 英文字样：{name} › may run out ~2d early; announced reset by Fri 16:00 (if it covers your account)
- 情形：A fresh window runs out before its regular reset; an announced reset of this plan is ahead: its time is before the regular reset and this account's own reading says it has not arrived
- 要看到："!" on the week figure; the warning of conclusion-run-out, and under it a grey line with the announced time and its condition. The warning stays, also for a tight quota with the reset within 24 hours, where tight-announced-reset alone would drop it. A date without a clock time names the day alone
- 操作：Subscription P13
- 不能出现：the announcement in place of the warning, the calm sentence
- 放不下时：Warning line 300 px (x 30-330), name max 140 px (ellipsis). The announcement has its own grey 11 pt line below and stays whole.
- 出处：#4668
- 代码与设计不同处：no scene yet; the line names the run-out alone. [differs: engine]

## 59. run-out-announced-reset-passed

- 中文字样：{名称} › 预计提前约 2 天用完
- 英文字样：{name} › may run out ~2d early
- 情形：A fresh window runs out before its regular reset; the time of an announced reset has passed and this account's own reading shows no reset
- 要看到：The warning reckons to the regular reset again and reads as conclusion-run-out
- 操作：Subscription P13
- 不能出现：the passed announced time, "官方预告" / "announced reset", "（如果包含你的账号）" / "(if it covers your account)"
- 放不下时：One 300 px line, as conclusion-run-out.
- 出处：#4668
- 代码与设计不同处：no scene yet; the line reads as the note of conclusion-run-out says. [differs: engine]

## 动效（movements）

### glance-open

- 从：Glance closed
- 到：Glance open
- 什么在动：The Glance grows and fades in from the side it opens from
- 毫秒：200
- 减弱动态效果：Fade only, no growth
- 减弱时毫秒：150
- 出处：#2607 motion table; approved motion values (#3020, 2026-12-24)
- 测试：desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/MovementStateTableTests.swift :: testGlanceOpens
- 由谁修复（预期失败）：#2636

### glance-close

- 从：Glance open
- 到：Glance closed
- 什么在动：The Glance shrinks and fades out to the point it opened from
- 毫秒：140
- 减弱动态效果：Fade only, no shrinking
- 减弱时毫秒：150
- 出处：#2607 motion table; approved motion values (#3020, 2026-12-24)
- 测试：desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/MovementStateTableTests.swift :: testGlanceCloses
- 由谁修复（预期失败）：#2636

### glance-mark-layout

- 从：Glance requested while the menu bar mark has an empty frame
- 到：Glance under the laid-out mark
- 什么在动：Reject an empty click or reported frame. Recheck after layout in the same opening. Use the normal fallback only if no mark appears.
- 减弱动态效果：Same placement
- 出处：#4244 #issuecomment-8214013943, #issuecomment-8268932157; #4538 #issuecomment-8271144732
- 测试：desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/TEGlanceWindowTests.swift :: testGlanceRechecksZeroHeightMarkAfterLayoutWithoutWindowNotification

### row

- 毫秒：160
- 出处：approved motion values (#3020, 2026-12-24)
- 待定问题：No source says what moves. Proposal: a row or a widget cell that appears, leaves or changes place. 建议：行或小组件格子出现、离开或换位。

### expand

- 毫秒：240
- 出处：approved motion values (#3020, 2026-12-24)
- 待定问题：No source says what moves. Proposal: the Glance growing into the Deck (240 in the #2607 motion table). 建议：速览放大成完整面板。

### shrink

- 毫秒：220
- 出处：approved motion values (#3020, 2026-12-24)
- 待定问题：No source says what moves, and #2607 removed the Deck turning back into a Glance. Proposal: the Glance or widget getting smaller when it has fewer rows or cells. 建议：行或格子变少时，速览或小组件收小。

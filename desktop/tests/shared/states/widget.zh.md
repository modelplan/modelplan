<!-- SPDX-License-Identifier: MIT -->
<!-- 由 widget.json 和 movements.json 生成，请勿手改。重新生成：node desktop/tests/shared/states/glance-widget-view.mjs -->

# 小组件、悬停卡和自动隐藏条状态表（62 个状态）

## 1. tile-current-s-m

- 中文字样：5时 / 周 / 月
- 英文字样：5h / wk / mo
- 情形：Size S or M; fresh reading
- 要看到：Provider mark; remaining % of the window that limits first; 12-cell bar with time-left tick; window word
- 操作：Click: Deck on that subscription; click the lit cell again: close. Hover 0.3 s: card (look, D935)
- 不能出现：Name, reset time, other windows
- 放不下时：Number: S 40 / M 46 / L 52 pt, never cut. Word beside mark: S 24 / M 27 / L 31 pt. Two of one provider: the plan tag takes this place (shrinks to 8 pt, then loses its end); S drops the state word.
- 出处：design v5
- 引擎场景：normal
- 代码与设计不同处：main writes "5时余 / 周余" and "5h left / Wk left".

## 2. tile-current-l

- 中文字样：周；4天后
- 英文字样：wk; in 4d
- 情形：Size L; fresh reading
- 要看到：As S/M, plus the reset in one unit under the window word
- 操作：Same as tile-current-s-m
- 不能出现：Name, other windows
- 放不下时：Number: S 40 / M 46 / L 52 pt, never cut. L 31 pt for each of the two words. With a twin tag the tag stands over the window word and only the reset gives way.
- 出处：design v5; design ruling 2026-12-25 (#3331)
- 引擎场景：normal
- 代码与设计不同处：main adds a thin second bar for the other window.

## 3. tile-counted-used

- 中文字样：5时；已用
- 英文字样：5h; used
- 情形：Fresh reading; percentages count what is used
- 要看到：Used % of the window that limits first; the window word over "used"; the bar still shows what is left
- 操作：Same as tile-current-s-m
- 不能出现：Name, reset time, other windows; "used" while percentages are hidden
- 放不下时：Number: S 40 / M 46 / L 52 pt, never cut. S 23 / M 27 / L 31 pt for each of the two words. Two of one provider: the plan tag takes the place of the window word.
- 出处：design ruling 2026-12-25 (#3331)
- 引擎场景：counted_used
- 代码与设计不同处：At S and L main has no word for the counting: the used number stands over the window word alone. At M the engine's one word "周已用 / wk used" stands beside the mark, not two lines. The native table test has no scene yet.

## 4. tile-run-out

- 中文字样：! 周
- 英文字样：! wk
- 情形：Fresh window will run out before its reset
- 要看到：Number plus "!" badge; bar unchanged
- 操作：Card says when
- 不能出现：Run-out time (card only)
- 放不下时："!" badge 8 / 10 / 10 pt wide at the right of the number row. Number: S 40 / M 46 / L 52 pt, never cut.
- 出处：design v5; design ruling 2026-12-25 (#3331)
- 引擎场景：normal
- 代码与设计不同处：Where main draws the tile itself (S, L, and M without the engine's rows) the "!" badge at M is 9 pt wide, not 10.

## 5. tile-used-up

- 中文字样：26时 / 5.9天；恢复
- 英文字样：26h / 5.9d; back
- 情形：Plan window at 0, return time known
- 要看到：Time until return instead of %; empty bar; tick
- 操作：Card gives the return time
- 不能出现：Percentage, run-out mark
- 放不下时：Number: S 40 / M 46 / L 52 pt, never cut. Word beside mark: S 24 / M 27 / L 31 pt. Two of one provider: the plan tag takes this place (shrinks to 8 pt, then loses its end); S drops the state word.
- 出处：design v5
- 引擎场景：used_up
- 代码与设计不同处：main writes "恢复 / Reset", dims the mark to 45 %, and L writes "周 恢复".

## 6. tile-used-up-unknown

- 中文字样：—；恢复
- 英文字样：—; back
- 情形：Used up, return time unknown
- 要看到：Dash instead of time; empty bar
- 操作：Card says the time is unknown
- 不能出现：Countdown, time tick
- 放不下时：Number: S 40 / M 46 / L 52 pt, never cut. Word beside mark: S 24 / M 27 / L 31 pt. Two of one provider: the plan tag takes this place (shrinks to 8 pt, then loses its end); S drops the state word.
- 出处：design v5
- 引擎场景：used_up_unknown

## 7. tile-old

- 中文字样：旧
- 英文字样：old
- 情形：Last valid reading 10 min old or more, or a failed read the user need not act on (D943)
- 要看到：Grey number and bar; "old"; mark stays white; while percentages count what is used, "old" over "used"
- 操作：Card gives the read time
- 不能出现："!" badge, running lamp
- 放不下时：Word beside mark: S 24 / M 27 / L 31 pt. Two of one provider: the plan tag takes this place (shrinks to 8 pt, then loses its end); S drops the state word. At S with a twin tag only grey tells it.
- 出处：design v5; design ruling 2026-12-25 (#3331)
- 引擎场景：old
- 代码与设计不同处：After a failed read the L tile shows the read time instead of "旧 / old". While percentages count what is used no "used" stands under "old": the engine sends none on a kept row, an old reading replaces it with "old" and a failed read returns before it is set (cli/internal/surfaces/surfaces.go).

## 8. tile-failed-must-act-no-reading

- 中文字样：—；?；读不到
- 英文字样：—; ?; No data
- 情形：Read before; user must act; no reading still valid
- 要看到：Dash, "?" badge, foot word
- 操作：Card gives cause and fix; click: Deck
- 不能出现：Bar, percentage, times
- 放不下时：Word left under the dash, 8 / 9 / 10 pt in 41 / 48 / 55.
- 出处：decision (D942, D943); layout design v5; design ruling 2026-12-25 (#3331)
- 代码与设计不同处：Where main draws this tile it centres "读不到 / No data" across the tile under the dash and the "?" badge (11 pt, smaller only to fit). [differs: native]

## 9. tile-failed-must-act-kept-reading

- 中文字样：?；34%
- 英文字样：?; 34%
- 情形：Read before; user must act; last reading still valid
- 要看到：grey number, "?" in the place of "!", word 旧 / old; while percentages count what is used, "old" over "used"
- 操作：Card gives cause, last good read and fix
- 不能出现：Running lamp, "!"
- 放不下时：Recommended: grey number as tile-old with "?" in the badge place. Number: S 40 / M 46 / L 52 pt, never cut.
- 出处：decision (D942, D943); coordinator 2026-12-24 (D946); design ruling 2026-12-25 (#3331)
- 引擎场景：unreadable
- 代码与设计不同处：main draws the grey number, the "?" badge and "旧 / old". While percentages count what is used no "used" stands under "old": the engine sends none on a kept row, an old reading replaces it with "old" and a failed read returns before it is set (cli/internal/surfaces/surfaces.go).

## 10. tile-failed-nothing-to-show

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Failed, nothing still valid, user need not act; or never read; or signed out
- 要看到：No cell for it
- 操作：Handled in Settings › Subscriptions
- 不能出现：Whole cell
- 放不下时：None.
- 出处：decision (D942, D943)
- 代码与设计不同处：v5 draws "— ? 读不到" for any error; main keeps a "?" tile.

## 11. tile-no-consent

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Tool not yet allowed
- 要看到：No cell for it
- 操作：Allow in Settings › Subscriptions
- 不能出现：Whole cell
- 放不下时：None.
- 出处：decision (D943)
- 引擎场景：waiting
- 代码与设计不同处：v5 shows "— 待同意 / Allow?"; main shows "待同意 / Consent".

## 12. tile-paid-api

- 中文字样：≈$3.4；今天
- 英文字样：≈$3.4; today
- 情形：Pay-per-use API account, no wallet balance
- 要看到：Today's spend and its word under it; no bar
- 操作：Click: Deck on it
- 不能出现：Bar, percentage, reset
- 放不下时：Amount: S 40 / M 46 / L 52 pt, never cut. Word under the amount, never dropped: S 41 / M 48 / L 55 pt.
- 出处：design v5; design ruling 2026-12-25 (#3331)
- 代码与设计不同处：main writes "≈$3.4" with "今天 / today" beside the mark, not under the amount; without use today it writes the wallet balance (see tile-prepaid).

## 13. tile-overage

- 中文字样：5.9天；恢复；超额
- 英文字样：5.9d; back; Overage
- 情形：Plan window exhausted, extra use billed
- 要看到：Time until the included quota is back, "—" when unknown; "back" beside the mark; "Overage" under the time, in place of the bar
- 操作：Card names overage
- 不能出现："用完", 0 %, bar
- 放不下时：Number: S 40 / M 46 / L 52 pt, never cut. Word beside mark: S 23 / M 27 / L 31 pt. Word under number: 8 / 9 / 10 pt high in S 41 / M 48 / L 55 pt, never below 8 pt.
- 出处：coordinator 2026-12-24 (D946); design ruling 2026-12-25 (#3331)
- 引擎场景：paid_use
- 代码与设计不同处：main writes 0% and two caption lines in place of the bar ("超额 / Overage", then "5.9天后恢复 / in 5.9d"); no "恢复 / back" stands beside the mark. [differs: native]

## 14. tile-prepaid

- 中文字样：¥12.50；余额
- 英文字样：¥12.50; Balance
- 情形：Prepaid wallet balance
- 要看到：Balance, cut to five characters, and its word under it
- 操作：Click: Deck on it
- 不能出现：Bar, reset
- 放不下时：Amount: S 40 / M 46 / L 52 pt, never cut. Word under the amount, never dropped: S 41 / M 48 / L 55 pt.
- 出处：coordinator 2026-12-24 (D946); design ruling 2026-12-25 (#3331)
- 引擎场景：eight
- 代码与设计不同处：At S and L main writes the whole amount and no word; at M the engine's "余额 / Balance" stands beside the mark, not under the amount. [differs: native]

## 15. tile-monthly-only

- 中文字样：月；(L) 12天后
- 英文字样：mo; (L) in 12d
- 情形：Only a monthly quota
- 要看到：Same tile, window word is month
- 操作：Same as tile-current-s-m
- 不能出现：Other windows
- 放不下时：Number: S 40 / M 46 / L 52 pt, never cut. Word beside mark: S 24 / M 27 / L 31 pt. Two of one provider: the plan tag takes this place (shrinks to 8 pt, then loses its end); S drops the state word.
- 出处：design v5
- 引擎场景：months
- 代码与设计不同处：main writes "月余 / Mo left".

## 16. tile-peak

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Confirmed peak running now
- 要看到：Hatching on the empty cells of the bar; no words
- 操作：Card has the peak row
- 不能出现：No legend
- 放不下时：No text.
- 出处：design v5

## 17. tile-announced-reset

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Official reset announced, unconfirmed
- 要看到：Tile unchanged
- 操作：none
- 不能出现：Announcement
- 放不下时：No text.
- 出处：design v5

## 18. tile-refill

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：A refill or confirmed reset is seen while the widget is visible
- 要看到：New cells light one by one once; number updates; no words
- 操作：none
- 不能出现：none
- 放不下时：No text. Reduce Motion: no replay.
- 出处：decision (D875)

## 19. tile-running

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Activity in the last 10 min and reading fresh
- 要看到：Small white lamp at the top right of the cell, breathing 4.0 s
- 操作：none
- 不能出现：Lamp on old, failed or never-read cells
- 放不下时：3 pt lamp; no text. Steady under Reduce Motion.
- 出处：design v5; decision (D905)
- 引擎场景：normal

## 20. tile-orange-line

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：The Deck shows this subscription, or its card is open
- 要看到：One orange line on the cell's left edge; at most one on the widget
- 操作：Click a lit cell: close the Deck
- 不能出现：Card for the subscription the Deck already shows (unless covered)
- 放不下时：3 pt line.
- 出处：design v5

## 21. key-unread

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Unread alerts, Deck and Glance closed
- 要看到：Top key lamp white, static, no count; orange while Deck or Glance is open
- 操作：Press key: open or close the Deck with all subscriptions
- 不能出现：Count
- 放不下时：No text.
- 出处：design v5

## 22. widget-one

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：One subscription
- 要看到：Rocket key and one cell
- 操作：As tile
- 不能出现：No empty cells
- 放不下时：Body S 48 / M 56 / L 64 pt wide; height grows with cells.
- 出处：design v5

## 23. widget-many

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Two to eight subscriptions
- 要看到：One square cell each in the user's order; extra 6 pt gap after every fourth
- 操作：As tile
- 不能出现：none
- 放不下时：Cells are never shrunk; S 48 / M 56 / L 64 pt each.
- 出处：design v5
- 引擎场景：eight

## 24. widget-overflow

- 中文字样：+2
- 英文字样：+2
- 情形：Nine or more subscriptions
- 要看到：Code: seven cells and one "+N" cell
- 操作：+N opens the full panel (D935)
- 不能出现：Subscriptions past the seventh
- 放不下时："+N" at 16 pt in one cell.
- 出处：coordinator 2026-12-24 (D946)
- 引擎场景：nine
- 代码与设计不同处：v5 stacks every cell with no limit.

## 25. widget-twins

- 中文字样：Max / Pro / 工作
- 英文字样：Max / Pro / Work
- 情形：Two subscriptions of one provider
- 要看到：User's own name, else the first differing plan word, else the key number, beside the mark
- 操作：As tile
- 不能出现：At S the state word; at L only the reset
- 放不下时：Word beside mark: S 24 / M 27 / L 31 pt. Two of one provider: the plan tag takes this place (shrinks to 8 pt, then loses its end); S drops the state word, L only the reset.
- 出处：design v5; design ruling 2026-12-25 (#3331)
- 引擎场景：twins
- 代码与设计不同处：main writes the plan name alone as the tag: never the user's own name or the key number, and no tag where the plan has no name. At L the window word and the reset stand on one line under it.

## 26. widget-none

- 中文字样：+；接入
- 英文字样：+; Add
- 情形：No subscription with information (none connected, none read)
- 要看到：One cell with "+"
- 操作：Open add-a-subscription
- 不能出现：All other cells
- 放不下时：Number: S 40 / M 46 / L 52 pt, never cut. "接入 / Add" stays at S.
- 出处：design v5; decision (D943)
- 引擎场景：empty
- 代码与设计不同处：At S main draws "+" over "接入 / Add" when the engine lists no row, and "—" with no word when it lists rows but no tile and is not still reading (no consent, unreadable, no good reading); a card gives the reason ("还没有订阅 / No subscriptions yet" and others).

## 27. widget-all-hidden

- 中文字样：—；已隐藏
- 英文字样：—; Hidden
- 情形：Every connected subscription hidden
- 要看到：No widget design; recommended "+" cell with "已隐藏"
- 操作：Open Subscriptions
- 不能出现：All cells
- 放不下时：Foot word under number: S 40 / M 46 / L 52 pt. Full sentence "订阅已全部隐藏；在订阅管理里恢复显示 / All subscriptions are hidden; Restore one in Subscriptions" goes to the spoken label.
- 出处：decision (Quota table, owner 2026-12-24) for the sentence only; coordinator 2026-12-24 (D946)
- 代码与设计不同处：main shows the "+ 接入" cell.

## 28. widget-reading

- 中文字样：读取中
- 英文字样：Reading
- 情形：Engine busy, no rows yet
- 要看到：One cell, dimmed mark, three small squares
- 操作：none
- 不能出现：Number, bar
- 放不下时：Word left under the dots, 8 / 9 / 10 pt in 41 / 48 / 55. "读取中 / Reading" stays at S.
- 出处：design v5; design ruling 2026-12-25 (#3331)
- 引擎场景：loading
- 代码与设计不同处：main draws three round dots with "读取中 / Reading" centred across the tile under them, with no mark.

## 29. card-current

- 中文字样：周额度够用到下次重置；4天6时后恢复 · 二 14:00；额度剩 34%；本周期时间剩 61%
- 英文字样：Weekly lasts to its reset; resets in 4d 6h · Tue 14:00; quota left 34%; time left 61%
- 情形：Hover on a fresh cell
- 要看到：Name, plan; which window and whether it lasts; time to reset and clock; large bar with legend; other windows
- 操作：Click card: same as clicking the cell
- 不能出现：7-day band, advice, model
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…". Card header: name up to 120 pt, "运行中" keeps its place at the right, the plan gets the rest and is cut first.
- 出处：design v5
- 引擎场景：normal
- 代码与设计不同处：main: "周额够用到恢复" (without that judgement "当前额度可用"), "时间剩 61%", a 7-day availability band, a "主力型号" row and an open-Deck footer. [differs: native]

## 30. card-all-windows

- 中文字样：周额 / 5时额 / 月额；用完；2时后
- 英文字样：Weekly / 5-hour / Monthly; used; in 2h
- 情形：Card of a subscription with several plan windows
- 要看到：One row per other window, order week, 5h, month; value or 用完; small bar; reset
- 操作：none
- 不能出现：The window already in the headline
- 放不下时：Card window row (212 pt): label 34 pt, value 34 pt, bar 62 pt, reset right-aligned; drawn in that order. Every window is listed; the card grows 18 pt per row.
- 出处：design v5
- 引擎场景：one
- 代码与设计不同处：main labels windows "5时 / 周" and "5h / Wk". [differs: native]

## 31. card-reserve

- 中文字样：储备；1 次 · 16天23时后到期
- 英文字样：Reserve; 1 · expires in 16d 23h
- 情形：Reserve resets held
- 要看到：Extra row
- 操作：none
- 不能出现：none
- 放不下时：Card window row (212 pt): label 34 pt, value 34 pt, bar 62 pt, reset right-aligned; drawn in that order.
- 出处：design v5
- 引擎场景：one

## 32. card-peak

- 中文字样：高峰；现在，到 18:00
- 英文字样：Peak; now, until 18:00
- 情形：Confirmed peak running
- 要看到：Extra row
- 操作：none
- 不能出现：none
- 放不下时：Card window row (212 pt): label 34 pt, value 34 pt, bar 62 pt, reset right-aligned; drawn in that order.
- 出处：design v5
- 引擎场景：peak

## 33. card-run-out

- 中文字样：! 周额度预计早用完约 2 天；周额度剩 30%，本周期时间还剩 61%
- 英文字样：! Weekly out ~2 days early; Week: 30% left, 61% of the time left
- 情形：Fresh window runs out early
- 要看到："!" and the window's own name; how much earlier than the reset; quota left and time left
- 操作：Click: Deck on it
- 不能出现："够用到恢复"
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…". The en second line is the longest; cut at the end, so the reset time goes first.
- 出处：ruling on items 5 and 8 of #2088, recorded in PR #2864 (2026-12-24 14:42 UTC)
- 引擎场景：normal
- 代码与设计不同处：main writes "! 周额预计早用完约 2 天" and "周额剩 30%，时间还剩 61%". [differs: native]

## 34. card-used-up

- 中文字样：周额度已用完，1天2时后恢复
- 英文字样：Weekly used up, back in 1d 2h
- 情形：Window at 0, return known
- 要看到：The window's own name; time until it returns, as a relative time
- 操作：Click: Deck on it
- 不能出现：Percentage headline
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…".
- 出处：ruling on items 5 and 8 of #2088, recorded in PR #2864 (2026-12-24 14:42 UTC)
- 引擎场景：used_up
- 代码与设计不同处：main writes "周额已用完，1天2时后恢复" and adds a second line "这是确定的" / "this one is certain". [differs: native]

## 35. card-used-up-unknown

- 中文字样：周额度已用完；恢复时间未知
- 英文字样：Weekly used up; Reset time unknown
- 情形：Used up, return unknown
- 要看到：Says the time is unknown
- 操作：none
- 不能出现：Countdown, tick
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…".
- 出处：ruling on items 5 and 8 of #2088, recorded in PR #2864 (2026-12-24 14:42 UTC)
- 引擎场景：used_up_unknown
- 代码与设计不同处：main writes "周额已用完". [differs: native]

## 36. card-old

- 中文字样：周额度上次剩 34%；25 分钟前读到
- 英文字样：Weekly was 34%; read 25 min ago
- 情形：Reading 10 min old or more, last read not failed
- 要看到：Grey bars; last value; read time
- 操作：none
- 不能出现："!", running, run-out
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…".
- 出处：design v5; line 3 wording changed (questions.md 6); coordinator 2026-12-24 (D946)
- 引擎场景：old
- 代码与设计不同处：main writes "周额上次剩 34%" (without a figure "上次读数 / Last reading"). [differs: native]

## 37. card-failed-no-action-kept

- 中文字样：周额度上次剩 34%；连不上服务 · 上次成功 09:20
- 英文字样：Weekly was 34%; Can't reach the service · last ok 09:20
- 情形：Read before; network or format failure; reading still valid
- 要看到：Grey bars; last value; cause and last good read; no "?"
- 操作：none (retry is in the Deck)
- 不能出现："?", "!"
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…".
- 出处：decision (Quota table, owner 2026-12-24) for line 3; line 2 design v5
- 引擎场景：failed_kept
- 代码与设计不同处：v5: "读不到新的 · 读不到 · 上次成功"; main shows the error reason and "读不到 · 时间". It has no "周额上次剩 34%" sentence. [differs: native]

## 38. card-failed-must-act-kept

- 中文字样：? 登录过期 · 上次成功 09:20；重新登录 Gemini 后再读
- 英文字样：? Sign-in expired · last ok 09:20; Sign in to Gemini again
- 情形：Read before; login expired or permission lost; reading still valid
- 要看到："?" cause, last good read, grey windows
- 操作：Click: Deck with the fix
- 不能出现："!", running
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…".
- 出处：decision (Quota table, owner 2026-12-24); second line design v5
- 引擎场景：unreadable
- 代码与设计不同处：v5 shows "周额上次剩" for a kept failure and no "?"; main: "读不到 · 时间" plus reason · next step and a "重新读取" action. [differs: native]

## 39. card-failed-must-act-no-reading

- 中文字样：? 登录过期 · 上次成功 12/18；重新登录 Gemini 后再读
- 英文字样：? Sign-in expired · last ok 12/18; Sign in to Gemini again
- 情形：Read before; nothing still valid; user must act
- 要看到："?", cause, fix; no numbers
- 操作：Click: Deck with the fix
- 不能出现：Bars, windows
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…".
- 出处：decision (Quota table, owner 2026-12-24); layout design v5
- 引擎场景：sign_in_lost
- 代码与设计不同处：main appends engine reason and next step. [differs: native]

## 40. card-permission-system

- 中文字样：? 没有读取权限；系统设置 › 隐私与安全性 › 完全磁盘访问 › 打开 ModelPlan
- 英文字样：? No permission to read; System Settings › Privacy & Security › Full Disk Access › ModelPlan
- 情形：File or Full Disk Access permission lost
- 要看到："?" and where to grant it
- 操作：Click: Deck (opens System Settings there)
- 不能出现："!"
- 放不下时：wraps to two lines, never shortened
- 出处：design v5; coordinator 2026-12-24 (D946)

## 41. card-permission-keychain

- 中文字样：需要钥匙串访问权限；在订阅管理中查看该工具的钥匙串访问权限
- 英文字样：Keychain access needed; Review this tool’s Keychain access in Subscriptions.
- 情形：Keychain access missing
- 要看到："?" and pointer to Subscriptions
- 操作：Click: Deck
- 不能出现：Retry
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…". en second line needs two lines.
- 出处：decision (Quota table, owner 2026-12-24)
- 引擎场景：causes

## 42. card-paid-api

- 中文字样：今天 $3.40；7天 $21 · 按量付费，没有额度
- 英文字样：Today $3.40; 7 days $21 · pay as you go
- 情形：Pay-per-use account
- 要看到：Today and 7 days spend
- 操作：Click: Deck on it
- 不能出现：Bars, reset
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…".
- 出处：design v5
- 代码与设计不同处：main has no spend card; it shows "还没有额度读数".

## 43. card-overage

- 中文字样：超额按量 · 2时后恢复
- 英文字样：Overage · resets in 2h
- 情形：Window exhausted, extra use billed
- 要看到：Overage and return
- 操作：none
- 不能出现："用完"
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…".
- 出处：decision (Quota table, owner 2026-12-24)
- 引擎场景：overage
- 代码与设计不同处：main adds "现在能用：X（按量）", which is advice the design excludes. [differs: native]

## 44. card-prepaid

- 中文字样：¥12.50 钱包余额；按量付费；没有重置
- 英文字样：¥12.50 Wallet balance; Pay as you go; No reset
- 情形：Prepaid wallet
- 要看到：Balance; pay as you go; no reset
- 操作：Click: Deck on it
- 不能出现：Bars, spend
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…".
- 出处：decision (Quota table, owner 2026-12-24)
- 引擎场景：eight
- 代码与设计不同处：main shows a "余额 / Balance" row with the amount under the plan line "API · 按量付费 / API · Pay as you go"; it writes no "钱包余额 / Wallet balance" and no "没有重置 / No reset". [differs: native]

## 45. card-monthly-only

- 中文字样：月额度够用到下次重置；12天后恢复 · 12/28 10:00
- 英文字样：Monthly lasts to its reset; resets in 12d · Dec 28 10:00
- 情形：Only monthly quota
- 要看到：Month headline and bar; no other rows
- 操作：Click: Deck on it
- 不能出现：5h and week rows
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…".
- 出处：design v5
- 引擎场景：months
- 代码与设计不同处：main writes "月额够用到恢复". [differs: native]

## 46. card-announced-reset

- 中文字样：官宣 五 20:42 重置（待确认）
- 英文字样：announced reset Fri 20:42 (unconfirmed)
- 情形：Official reset announced, unconfirmed
- 要看到：v5 card does not mention it; recommended one extra row
- 操作：none
- 不能出现：none
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…".
- 出处：coordinator 2026-12-24 (D946)
- 引擎场景：announced
- 代码与设计不同处：main adds a reset-event notice row to the card; v5 card has none.

## 47. card-confirmed-reset

- 中文字样：{时间} 额外重置（已确认）
- 英文字样：extra reset {time} (confirmed)
- 情形：Announced extra reset confirmed
- 要看到：As above
- 操作：none
- 不能出现："待确认"
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…".
- 出处：coordinator 2026-12-24 (D946)
- 引擎场景：confirmed_reset
- 代码与设计不同处：main only.

## 48. card-long-names

- 中文字样：{名称前段}…
- 英文字样：{start of name}…
- 情形：Name or plan wider than the header; many windows
- 要看到：Name ends with "…", plan cut before the name, all window rows kept
- 操作：Click: Deck on it
- 不能出现：End of plan, then end of name
- 放不下时：Card header: name up to 120 pt, "运行中" keeps its place at the right, the plan gets the rest and is cut first. Card grows downward and is kept inside the screen.
- 出处：design v5
- 代码与设计不同处：main uses its own card layout; not compared pixel by pixel.

## 49. card-suppressed

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Nothing to say: add cell, reading cell, or the Deck already shows it
- 要看到：No card
- 操作：Click the cell
- 不能出现：Card
- 放不下时：None.
- 出处：design v5
- 引擎场景：empty
- 代码与设计不同处：main shows a reason card on the empty ring. [differs: native]

## 50. strip-rest

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Auto-hide on (off by default), docked, pointer away, no marks
- 要看到：6 pt strip of the widget material with one dark slot, full widget height
- 操作：Pointer in the 20 pt wake zone for 150 ms: widget slides in
- 不能出现：Widget body; hidden altogether over full screen
- 放不下时：6 pt wide; no text.
- 出处：design v5; decision (D835)
- 引擎场景：normal
- 代码与设计不同处：main: 4 pt, without the approved motion and keyboard rules (#2848).

## 51. strip-hover

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Pointer dwells in the wake zone
- 要看到：Full widget returns (160 ms); stays while pointer is on widget or card; hides 500 ms after leaving
- 操作：Hover a cell for its card; click as usual
- 不能出现：Strip
- 放不下时：No text.
- 出处：design v5
- 引擎场景：normal
- 代码与设计不同处：main uses its general dock visibility policy.

## 52. strip-keyboard-focus

- 中文字样：挂件（已收起）
- 英文字样：Widget (tucked away)
- 情形：Strip has keyboard focus
- 要看到：1 pt focus ring on the strip
- 操作：Return or Space: show widget, focus the rocket key
- 不能出现：none
- 放不下时：No visible text.
- 出处：design v5
- 引擎场景：normal
- 代码与设计不同处：main strip is not focusable as a key (keyboard rules unused, #2848). [differs: native]

## 53. strip-run-out

- 中文字样：会提前用完
- 英文字样：runs out early
- 情形：Tucked; a fresh window runs out early
- 要看到：White mark at that cell's height
- 操作：Reveal
- 不能出现：Number
- 放不下时：Mark 2 pt wide, 40 % of the cell height.
- 出处：design v5
- 引擎场景：normal
- 代码与设计不同处：main draws coloured warning / critical segments at 0.4 opacity and notice dots instead.

## 54. strip-used-up

- 中文字样：已用完
- 英文字样：used up
- 情形：Tucked; a subscription is used up
- 要看到：Dim mark at that cell's height
- 操作：Reveal
- 不能出现：Return time
- 放不下时：Same mark size.
- 出处：design v5
- 引擎场景：used_up
- 代码与设计不同处：main: coloured segment.

## 55. strip-failed

- 中文字样：读不到
- 英文字样：unreadable
- 情形：Tucked; a subscription needs the user (shows "?")
- 要看到：mark only where the cell shows "?" (the user must act); no mark for a failure with nothing to do
- 操作：Reveal
- 不能出现：Cause
- 放不下时：2 x 2 pt.
- 出处：design v5; decision (D943); coordinator 2026-12-24 (D946)
- 引擎场景：unreadable
- 代码与设计不同处：v5 and main tucked sentence mark every failed read, also network failures.

## 56. strip-old

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Tucked; reading only old
- 要看到：No mark
- 操作：Reveal
- 不能出现：Old state
- 放不下时：None.
- 出处：design v5
- 引擎场景：old

## 57. strip-unread

- 中文字样：2 条未读
- 英文字样：2 unread
- 情形：Tucked; unread alerts
- 要看到：White mark at the top of the strip
- 操作：Reveal, then the key opens the Deck
- 不能出现：Count on screen
- 放不下时：3 pt high.
- 出处：design v5
- 引擎场景：normal
- 代码与设计不同处：main: no unread mark on the strip. [differs: native]

## 58. strip-refill

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Refill or reset while tucked
- 要看到：That cell's place lights white once for 1 s
- 操作：none
- 不能出现：none
- 放不下时：No text.
- 出处：design v5
- 引擎场景：normal
- 代码与设计不同处：main: notice pulse.

## 59. strip-label

- 中文字样：挂件（已收起）：2 条未读；Codex 会提前用完；Claude 已用完
- 英文字样：Widget (tucked away): 2 unread; Codex runs out early; Claude used up
- 情形：Spoken label of the strip
- 要看到：Widget state, unread, then marks in cell order (v5 order)
- 操作：Press: show widget
- 不能出现：Unmarked subscriptions
- 放不下时：Spoken only; no width limit.
- 出处：design v5
- 引擎场景：months
- 代码与设计不同处：main: fixed "show quota widget" label; the engine sentence exists (surfaces tucked) but is not mounted, and says "有 2 条未读提醒". [differs: native]

## 60. a11y-cell

- 中文字样：Codex，周额度剩 34%，4天14时后重置，运行中
- 英文字样：Codex, weekly quota 34% left, resets in 4d 14h, running
- 情形：Spoken label of a cell
- 要看到：Name (plus plan tag), window, remaining, reset or run-out, running
- 操作：Press: Deck on it
- 不能出现：none
- 放不下时：Spoken only; no width limit.
- 出处：design v5
- 引擎场景：normal
- 代码与设计不同处：main speaks a shorter readout; engine "，按回车打开完整面板并选中" is extra. [differs: native]

## 61. a11y-cell-states

- 中文字样：预计 1天2时后用完；周额度用完，1天2时后恢复；读不到 · 上次成功 09:20；读不到额度。重新登录 Gemini 后再读；按量付费，今天 $3.40
- 英文字样：runs out in 1d 2h; weekly quota used up, back in 1d 2h; can't read · last ok 09:20; quota can't be read. Sign in to Gemini again; pay as you go, today $3.40
- 情形：Spoken label: run-out, used up, old, failed, paid
- 要看到：Same order as the tile; old adds the read time
- 操作：Press: Deck on it
- 不能出现：none
- 放不下时：Spoken only; no width limit.
- 出处：design v5
- 引擎场景：normal,used_up,old,unreadable
- 代码与设计不同处：main uses "额度用完" and "旧读数 / Stale reading". [differs: native]

## 62. a11y-key-and-add

- 中文字样：打开完整面板；收起完整面板；接入订阅
- 英文字样：Open the Deck; Close the Deck; Add a subscription
- 情形：Spoken label of the rocket key and the add cell
- 要看到：Says what a press does
- 操作：Press
- 不能出现：Unread count
- 放不下时：Spoken only; no width limit.
- 出处：design v5
- 引擎场景：empty
- 代码与设计不同处：engine label for the widget is "额度条 / Quota Bar"; native key label not matched to v5.

## 动效（movements）

### card-open

- 从：No card; the pointer rests on a cell (300 ms dwell)
- 到：Card open beside that cell
- 什么在动：The card fades in and slides out from the widget's side
- 毫秒：160
- 减弱动态效果：Fade only: no slide, no edge reveal
- 减弱时毫秒：150
- 出处：#3048; #2607 motion table; approved motion values (#3020, 2026-12-24)
- 测试：desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/CardMovementStateTableTests.swift :: testCardOpens

### card-change-cell

- 从：Card open at one cell
- 到：The same card at the cell the pointer moved to
- 什么在动：The card never disappears; its words change on the first frame; its top edge and height move to the new cell with the easing of opening; the orange line moves at once
- 毫秒：140
- 减弱动态效果：The card changes place and words without movement
- 减弱时毫秒：0
- 出处：#3048; approved motion values (#3020, 2026-12-24)
- 测试：desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/CardMovementStateTableTests.swift :: testCardChangesCell

### card-change-again

- 从：Card moving from one cell to another
- 到：The card at a third cell
- 什么在动：Goes on from where the card is now, without a jump
- 毫秒：140
- 减弱动态效果：The card changes place and words without movement
- 减弱时毫秒：0
- 出处：#3048; approved motion values (#3020, 2026-12-24)
- 测试：desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/CardMovementStateTableTests.swift :: testCardChangesCellAgain
- 待定问题：On main no movement exists, so the test only sees that the opening plays again. #3048 has to add the check that the second movement starts from the presented frame.

### card-towards

- 从：Card open; the pointer is on its way to the card across another cell
- 到：The same card stays
- 什么在动：Nothing moves; the switch waits (safe triangle, at most 220 ms)
- 减弱动态效果：The same
- 出处：#3048
- 测试：desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/MovementStateTableTests.swift :: testCardTowardsKeepsTheCard

### card-close

- 从：Card open; the pointer leaves the widget and the card (250 ms grace)
- 到：No card
- 什么在动：The card fades out and moves back towards the widget
- 毫秒：110
- 减弱动态效果：150 ms fade
- 减弱时毫秒：150
- 出处：#3048; #2607 motion table; approved motion values (#3020, 2026-12-24)
- 测试：desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/CardMovementStateTableTests.swift :: testCardCloses
- 由谁修复（预期失败）：follow-up of #3020 (Reduce Motion)
- 待定问题：#2607 writes "fade 150, change at once"; #3048 says the card changes place and words without movement and does not speak of closing. Proposal: closing fades for 150 ms. 建议：减弱动态效果时，关闭用 150 毫秒淡出。

### widget-strip-reveal

- 从：Auto-hide strip
- 到：Widget shown
- 什么在动：The widget fades in and slides 14 pt out from its edge
- 毫秒：160
- 减弱动态效果：Fade only, no slide
- 减弱时毫秒：160
- 出处：widget specification (DockWidgetSpec, #2848)
- 测试：desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/MovementStateTableTests.swift :: testStripReveals

### widget-strip-collapse

- 从：Widget shown
- 到：Auto-hide strip
- 什么在动：The widget fades out and slides 14 pt towards its edge
- 毫秒：120
- 减弱动态效果：Fade only, no slide
- 减弱时毫秒：120
- 出处：widget specification (DockWidgetSpec, #2848)
- 测试：desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/MovementStateTableTests.swift :: testStripCollapses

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

<!-- SPDX-License-Identifier: MIT -->
<!-- 由 widget.json 和 movements.json 生成，请勿手改。重新生成：node desktop/tests/shared/states/glance-widget-view.mjs -->

# 小组件、悬停卡和自动隐藏条状态表（82 个状态）

## 1. tile-current-s-m

- 中文字样：5时 / 周 / 月
- 英文字样：5h / wk / mo
- 情形：Size S or M; fresh reading
- 要看到：Provider mark; remaining % of the window that limits first; 12-cell bar with time-left tick; window word
- 操作：Tile P11 · Hover 0.3 s: card (look, D935)
- 不能出现：Name, reset time, other windows
- 放不下时：Number: S 40 / M 46 / L 52 pt, never cut. Word beside mark: S 24 / M 27 / L 31 pt. Two of one provider: the plan tag takes this place (shrinks to 8 pt, then loses its end); S drops the state word.
- 出处：design v5
- 引擎场景：normal

## 2. tile-current-l

- 中文字样：周；4天后
- 英文字样：wk; in 4d
- 情形：Size L; fresh reading
- 要看到：As S/M, plus the reset in one unit under the window word
- 操作：Tile P11
- 不能出现：Name, other windows
- 放不下时：Number: S 40 / M 46 / L 52 pt, never cut. L 31 pt for each of the two words. With a twin tag the tag stands over the window word and only the reset gives way.
- 出处：design v5; design ruling 2026-12-25 (#3331)
- 引擎场景：one_week

## 3. tile-counted-used

- 中文字样：5时；已用
- 英文字样：5h; used
- 情形：Fresh reading; percentages count what is used
- 要看到：Used % of the window that limits first; the window word over "used"; the bar still shows what is left
- 操作：Tile P11
- 不能出现：Name, reset time, other windows; "used" while percentages are hidden
- 放不下时：Number: S 40 / M 46 / L 52 pt, never cut. S 23 / M 27 / L 31 pt for each of the two words. Two of one provider: the plan tag takes the place of the window word.
- 出处：design ruling 2026-12-25 (#3331)
- 引擎场景：counted_used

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

## 8. tile-failed-must-act-no-reading

- 中文字样：—；?；读不到
- 英文字样：—; ?; No data
- 情形：Read before; user must act; no reading still valid
- 要看到：Dash, "?" badge, foot word
- 操作：Tile P11
- 不能出现：Bar, percentage, times
- 放不下时：Word left under the dash, 8 / 9 / 10 pt in 41 / 48 / 55.
- 出处：decision (D942, D943); layout design v5; design ruling 2026-12-25 (#3331)
- 引擎场景：causes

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

## 10. tile-failed-nothing-to-show

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Failed, nothing still valid, user need not act; or never read; or signed out
- 要看到：No cell for it
- 操作：Handled in Settings › Subscriptions
- 不能出现：Whole cell
- 放不下时：None.
- 出处：decision (D942, D943)
- 引擎场景：quiet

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

## 12. tile-overage

- 中文字样：5.9天；恢复；超额
- 英文字样：5.9d; back; Overage
- 情形：Plan window exhausted, extra use billed
- 要看到：Time until the included quota is back, "—" when unknown; "back" beside the mark; "Overage" under the time, in place of the bar
- 操作：Card names overage
- 不能出现："用完", 0 %, bar
- 放不下时：Number: S 40 / M 46 / L 52 pt, never cut. Word beside mark: S 23 / M 27 / L 31 pt. Word under number: 8 / 9 / 10 pt high in S 41 / M 48 / L 55 pt, never below 8 pt.
- 出处：coordinator 2026-12-24 (D946); design ruling 2026-12-25 (#3331)
- 引擎场景：paid_use

## 13. tile-prepaid

- 中文字样：¥12.50；余额
- 英文字样：¥12.50; Balance
- 情形：Prepaid wallet balance
- 要看到：Balance, cut to five characters, and its word under it
- 操作：Tile P11
- 不能出现：Bar, reset
- 放不下时：Amount: S 40 / M 46 / L 52 pt, never cut. Word under the amount, never dropped: S 41 / M 48 / L 55 pt.
- 出处：coordinator 2026-12-24 (D946); design ruling 2026-12-25 (#3331)
- 引擎场景：eight

## 14. tile-prepaid-old

- 中文字样：¥12.50；旧；余额
- 英文字样：¥12.50; old; Balance
- 情形：Prepaid wallet balance kept after a failed read, or old, while that reading is still valid
- 要看到：Grey amount; "old" beside the mark; the balance word under the amount, where the current tile has it; "?" after the amount when the user must act
- 操作：Card gives cause and last good read; Tile P11
- 不能出现：Bar, reset, running lamp
- 放不下时：Amount: S 40 / M 46 / L 52 pt, never cut. Word under the amount, never dropped: S 41 / M 48 / L 55 pt. Two of one provider: the plan tag takes the place of "old"; S drops the state word.
- 出处：issue #3744; coordinator 2026-12-24 (D946); design ruling 2026-12-25 (#3331)
- 引擎场景：wallet_kept
- 代码与设计不同处：#3744: The kept tile omits the balance word under the amount. [differs: native]

## 15. tile-monthly-only

- 中文字样：月；(L) 12天后
- 英文字样：mo; (L) in 12d
- 情形：Only a monthly quota
- 要看到：Same tile, window word is month
- 操作：Tile P11
- 不能出现：Other windows
- 放不下时：Number: S 40 / M 46 / L 52 pt, never cut. Word beside mark: S 24 / M 27 / L 31 pt. Two of one provider: the plan tag takes this place (shrinks to 8 pt, then loses its end); S drops the state word.
- 出处：design v5
- 引擎场景：months

## 16. tile-peak

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Confirmed peak running now
- 要看到：Hatching on the empty cells of the bar; no words
- 操作：Card has the peak row
- 不能出现：No legend
- 放不下时：No text.
- 出处：design v5
- 引擎场景：peak_third

## 17. tile-announced-reset

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Official reset announced, unconfirmed
- 要看到：Tile unchanged
- 操作：none
- 不能出现：Announcement
- 放不下时：No text.
- 出处：design v5
- 引擎场景：announced

## 18. tile-refill

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：A refill or confirmed reset is seen while the widget is visible
- 要看到：New cells light one by one once; number updates; no words
- 操作：none
- 不能出现：none
- 放不下时：No text. Reduce Motion: no replay.
- 出处：decision (D875)
- 引擎场景：refill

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
- 操作：Tile P11
- 不能出现：Card for the subscription the Deck already shows (unless covered)
- 放不下时：3 pt line.
- 出处：design v5
- 引擎场景：normal

## 21. key-unread

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Unread alerts, Deck and Glance closed
- 要看到：Top key lamp white, static, no count; orange while Deck or Glance is open
- 操作：Top key P19
- 不能出现：Count
- 放不下时：No text.
- 出处：design v5
- 引擎场景：unread_alerts

## 22. key-held-preview

- 中文字样：{时:分}；旧
- 英文字样：{HH:mm}; old
- 情形：The time strip is held on a later time
- 要看到：The top key shows the selected local time. Fresh tiles show the preview for that time. Old tiles keep their current values and old styling.
- 操作：Return the strip to now to restore the current tiles
- 不能出现：Rocket on the top key; projected values on old tiles
- 放不下时：Two digits each for hour and minute on the top key at all sizes.
- 出处：#3768; D678
- 引擎场景：held_preview

## 23. widget-one

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：One subscription
- 要看到：Rocket key and one cell
- 操作：As tile
- 不能出现：No empty cells
- 放不下时：Body S 48 / M 56 / L 64 pt wide; height grows with cells.
- 出处：design v5
- 引擎场景：one

## 24. widget-many

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Two to eight subscriptions
- 要看到：One square cell each in the user's order; extra 6 pt gap after every fourth
- 操作：As tile
- 不能出现：none
- 放不下时：Cells are never shrunk; S 48 / M 56 / L 64 pt each.
- 出处：design v5
- 引擎场景：eight

## 25. widget-overflow

- 中文字样：+2
- 英文字样：+2
- 情形：Nine or more subscriptions
- 要看到：Code: seven cells and one "+N" cell
- 操作：+N P19
- 不能出现：Subscriptions past the seventh
- 放不下时："+N" at 16 pt in one cell.
- 出处：coordinator 2026-12-24 (D946)
- 引擎场景：nine
- 代码与设计不同处：v5 stacks every cell with no limit.

## 26. widget-twins

- 中文字样：Max / Pro / 工作
- 英文字样：Max / Pro / Work
- 情形：Two subscriptions of one provider
- 要看到：User's own name, else the first differing plan word, else the key number, beside the mark
- 操作：As tile
- 不能出现：At S the state word; at L only the reset
- 放不下时：Word beside mark: S 24 / M 27 / L 31 pt. Two of one provider: the plan tag takes this place (shrinks to 8 pt, then loses its end); S drops the state word, L only the reset.
- 出处：design v5; design ruling 2026-12-25 (#3331)
- 引擎场景：twins

## 27. widget-none

- 中文字样：+；接入
- 英文字样：+; Add
- 情形：No subscription with information (none connected, none read)
- 要看到：One cell with "+"
- 操作：Open add-a-subscription
- 不能出现：All other cells
- 放不下时：Number: S 40 / M 46 / L 52 pt, never cut. "接入 / Add" stays at S.
- 出处：design v5; decision (D943)
- 引擎场景：empty

## 28. widget-all-hidden

- 中文字样：—；已隐藏
- 英文字样：—; Hidden
- 情形：Every connected subscription hidden
- 要看到：No widget design; recommended "+" cell with "已隐藏"
- 操作：Open Subscriptions
- 不能出现：All cells
- 放不下时：Foot word under number: S 40 / M 46 / L 52 pt. Full sentence "订阅已全部隐藏；在订阅管理里恢复显示 / All subscriptions are hidden; Restore one in Subscriptions" goes to the spoken label.
- 出处：decision (Quota table, owner 2026-12-24) for the sentence only; coordinator 2026-12-24 (D946)
- 引擎场景：all_hidden

## 29. widget-reading

- 中文字样：读取中
- 英文字样：Reading
- 情形：First read: engine busy, no rows yet
- 要看到：One cell, dimmed mark, three small squares
- 操作：none
- 不能出现：Number, bar
- 放不下时：Word left under the dots, 8 / 9 / 10 pt in 41 / 48 / 55. "读取中 / Reading" stays at S. On a subscription card during a refresh, show Reading… / 正在读取… with no empty line before the divider.
- 出处：design v5; design ruling 2026-12-25 (#3331); #4195
- 引擎场景：loading

## 30. widget-paused-found

- 中文字样：读数已暂停
- 英文字样：Readings paused
- 情形：Readings paused; the Quota Bar is on screen only because Find Quota Bar brought it back; no reading is held
- 要看到：Painted on the tile: the app mark, dimmed. No word and no loading squares. The words of this row are the hover card's, unchanged. The loading face ("Reading" / "读取中") stays for a first read only.
- 操作：Hover card
- 不能出现：A word on the tile, the loading squares, "Reading" / "读取中"
- 出处：#4724; #4671
- 代码与设计不同处：no scene yet; Find does not bring a paused bar back on screen. [differs: native]

## 31. card-current

- 中文字样：预计够用到重置；4天6时后重置 · 二 14:00；额度剩 34%；本周期时间剩 61%
- 英文字样：Should last until the reset; resets in 4d 6h · Tue 14:00; quota left 34%; time left 61%
- 情形：Hover on a fresh cell
- 要看到：Name, plan; the headline says whether it lasts; time to reset and clock; large bar with legend; other windows. With no forecast: card-cannot-tell
- 操作：Hover card P12
- 不能出现：7-day band, advice, model, a claim that quota lasts without a forecast
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…". Card header: name up to 120 pt, "运行中" keeps its place at the right, the plan gets the rest and is cut first.
- 出处：design v5; #4257; #4195
- 引擎场景：normal
- 代码与设计不同处：#4257: the headline names the window, "lasts to its reset", and the second line says 恢复 in Chinese; #3779 (#3816): shorter quota and time labels. [differs: native]

## 32. card-reset-within-a-day

- 中文字样：2 小时 10 分后重置
- 英文字样：Resets in 2h 10m
- 情形：The shown window resets within a day
- 要看到：The second line: the time to reset, then the clock time, as the sample 07:06
- 操作：none
- 不能出现："恢复"
- 出处：#4257
- 代码与设计不同处：no scene yet; #4257: the second line says 恢复 in Chinese. [differs: native]

## 33. card-just-reset

- 中文字样：周额度刚重置 / 5 小时额度刚重置
- 英文字样：Week just reset / 5h just reset
- 情形：The forecast is missing solely because the week or five-hour window has just started. Less than 10% of the window has elapsed and less than 50% of the quota is used. For any other reason use card-cannot-tell.
- 要看到：Headline for the week / five-hour window. Keep the ordinary reset line second.
- 操作：none
- 不能出现："!", lamp, any statement about whether the quota lasts
- 放不下时：Card 240 pt; headline 212 pt without a badge. At 14 pt bold, Linux estimates for week / 5h are 84.0 / 109.4 pt in Noto Sans CJK SC and 123.7 / 100.2 pt in DejaVu Sans. All fit before kerning.
- 出处：Maintainer 2027-01-01; #4578; #4257
- 代码与设计不同处：no scene yet; the card shows 暂时无法估算 / Can't tell yet if it will last. [differs: native]

## 34. card-cannot-tell

- 中文字样：暂时无法估算
- 英文字样：Can't tell yet if it will last
- 情形：Too little is read to say whether the quota lasts
- 要看到：The headline says so
- 操作：none
- 不能出现："!", the statement that it lasts
- 出处：#4257
- 引擎场景：normal

## 35. card-model-used-up

- 中文字样：专项额度用完 · 2 小时后恢复
- 英文字样：One model's quota used up · resets in 2h
- 情形：The quota of one model has 0 left
- 要看到：The headline says so, with the return
- 操作：none
- 不能出现：Percentage headline
- 出处：#4257
- 代码与设计不同处：no scene yet; #4257: the card names the model and says "back in". [differs: native]

## 36. card-speed

- 中文字样：● 86 t/s
- 英文字样：● 86 t/s
- 情形：A session is running and its speed is known
- 要看到：At the right edge of line 1 the speed with a dot, in place of the word "running". The dot breathes like the key lamps and is still with Reduce Motion or "Steady". Without a figure the card keeps "运行中" / "running"
- 操作：none
- 不能出现："running" beside a speed
- 出处：#4257
- 代码与设计不同处：no scene yet; #4257: the card shows no speed. [differs: native]

## 37. card-all-windows

- 中文字样：周额 / 5时额 / 月额；用完；2时后重置
- 英文字样：Week / 5h / Month; used; resets in 2h
- 情形：Card of a subscription with several plan windows
- 要看到：One row per other window, order week, 5h, month; value or 用完; small bar; reset
- 操作：none
- 不能出现：The window already in the headline
- 放不下时：Card window row (212 pt): label 34 pt, value 34 pt, bar 62 pt, reset right-aligned; drawn in that order. Every window is listed; the card grows 18 pt per row.
- 出处：design v5; coordinator ruling for #3779 on English window row labels; #4257
- 引擎场景：one
- 代码与设计不同处：#4257: the row of another window gives the time alone. [differs: native]

## 38. card-reserve

- 中文字样：储备；1 次 · 16天23时后到期
- 英文字样：Reserve; 1 · expires in 16d 23h
- 情形：Reserve resets held
- 要看到：Extra row
- 操作：none
- 不能出现：none
- 放不下时：Card window row (212 pt): label 34 pt, value 34 pt, bar 62 pt, reset right-aligned; drawn in that order.
- 出处：design v5
- 引擎场景：one

## 39. card-peak

- 中文字样：高峰；现在，到 18:00
- 英文字样：Peak; now, until 18:00
- 情形：Confirmed peak running
- 要看到：Extra row
- 操作：none
- 不能出现：none
- 放不下时：Card window row (212 pt): label 34 pt, value 34 pt, bar 62 pt, reset right-aligned; drawn in that order.
- 出处：design v5
- 引擎场景：card_peak

## 40. card-run-out

- 中文字样：! 周额度预计提前约 2 天用完；4天7时后重置；额度剩 30%；本周期时间剩 61%
- 英文字样：! May run out ~2d early; resets in 4d 7h; quota left 30%; time left 61%
- 情形：Fresh window runs out early
- 要看到："!"; how much earlier than the reset (the Chinese headline names the week, the English has no room for it); return time; quota left and time left in the legend
- 操作：Hover card P12
- 不能出现："lasts to its reset"
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…".
- 出处：#4257; ruling on items 5 and 8 of #2088, recorded in PR #2864 (2026-12-24 14:42 UTC); #3779
- 引擎场景：card_run_out
- 代码与设计不同处：#4257: the card says "Weekly out ~2 days early" and "Back in". [differs: native]

## 41. card-used-up

- 中文字样：已用完 · 1天2时后恢复
- 英文字样：Used up · resets in 1d 2h
- 情形：Window at 0, return known
- 要看到：The used-up headline and the time until it returns, as a relative time
- 操作：Hover card P12
- 不能出现：Percentage headline, empty line before the divider
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…".
- 出处：#4257; ruling on items 5 and 8 of #2088, recorded in PR #2864 (2026-12-24 14:42 UTC); #4195
- 引擎场景：used_up
- 代码与设计不同处：#4257: the card names the window and says "back in". [differs: native]

## 42. card-used-up-unknown

- 中文字样：周额度已用完；恢复时间未知
- 英文字样：Weekly used up; Reset time unknown
- 情形：Used up, return unknown
- 要看到：Says the time is unknown
- 操作：none
- 不能出现：Countdown, tick, empty line before the divider
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…".
- 出处：ruling on items 5 and 8 of #2088, recorded in PR #2864 (2026-12-24 14:42 UTC); #4195
- 引擎场景：all_used_up_unknown

## 43. card-old

- 中文字样：周额度上次剩 34%；25 分钟前读到
- 英文字样：Weekly was 34%; read 25 min ago
- 情形：Reading 10 min old or more, last read not failed
- 要看到：Grey bars; last value; read time
- 操作：none
- 不能出现："!", running, run-out
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…".
- 出处：design v5; line 3 wording changed (questions.md 6); coordinator 2026-12-24 (D946)
- 引擎场景：old_week

## 44. card-failed-no-action-kept

- 中文字样：周额度上次剩 34%；连不上服务 · 上次成功 09:20
- 英文字样：Weekly was 34%; Can't reach the service · last ok 09:20
- 情形：Last reading still valid after a network failure, a format failure an app update can fix, a service ending, or a tool version that is too old
- 要看到：Grey bars; last value; cause and last good read; no "?"
- 操作：none (the Deck offers Retry now for network or a tool that is too old, and Check for updates for a repairable format failure or ended service, or Subscriptions without an updater)
- 不能出现："?", "!"
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…".
- 出处：Coordinator decision 2026-12-30, #4196; line 2 design v5
- 引擎场景：network_kept

## 45. card-failed-must-act-kept

- 中文字样：? 登录过期 · 上次成功 09:20；重新登录 Gemini 后再读
- 英文字样：? Sign-in expired · last ok 09:20; Sign in to Gemini again
- 情形：Read before; login expired or permission lost; reading still valid
- 要看到："?" cause, last good read, grey windows. For yesterday use ? Sign-in expired · last ok yesterday / ? 登录过期 · 上次成功 昨天.
- 操作：Hover card P12
- 不能出现："!", running
- 放不下时：Card 240 pt; line 212 pt (197 with a badge). Keep the full cause and last successful read. If needed, move the time phrase as a unit to the next line before the fix.
- 出处：decision (Quota table, owner 2026-12-24); second line design v5; #4195
- 引擎场景：login_kept

## 46. card-failed-must-act-no-reading

- 中文字样：? 登录过期 · 上次成功 12/18；重新登录 Gemini 后再读
- 英文字样：? Sign-in expired · last ok 12/18; Sign in to Gemini again
- 情形：Read before; nothing still valid; user must act
- 要看到："?", cause, fix; no numbers. If the last successful read was yesterday, use the same time phrase as card-failed-must-act-kept.
- 操作：Hover card P12
- 不能出现：Bars, windows
- 放不下时：Card 240 pt; line 212 pt (197 with a badge). Keep the full cause and last successful read. If needed, move the time phrase as a unit to the next line before the fix.
- 出处：decision (Quota table, owner 2026-12-24); layout design v5; #4195
- 引擎场景：login_lost

## 47. card-saved-key-waits

- 中文字样：保存的密钥需要授权；上次成功 12/28；可能有以前保存的密钥。授权读取 API 密钥后才会显示额度。
- 英文字样：Saved key needs permission; last ok 12/28; An older saved key may be here. Allow API key reading to show the quota.
- 情形：An older saved key is unresolved and no reading remains valid
- 要看到：Question mark, cause, last successful read on its own line, then the whole step on two lines. The tile has a dash and a question mark. The tucked strip marks the waiting cell.
- 操作：Hover card P12
- 不能出现：Quota figures
- 放不下时：Keep both sentences of the step whole.
- 出处：#4291; #4300 #issuecomment-8249240998, #issuecomment-8251932686
- 代码与设计不同处：no scene yet; the engine lacks the unresolved key state and the card lacks its step. [differs: engine, native]

## 48. card-permission-system

- 中文字样：? 没有读取权限；系统设置 › 隐私与安全性 › 完全磁盘访问 › 打开 ModelPlan
- 英文字样：? No permission to read; System Settings › Privacy & Security › Full Disk Access › ModelPlan
- 情形：File or Full Disk Access permission lost
- 要看到："?" and where to grant it
- 操作：Hover card P12
- 不能出现："!"
- 放不下时：wraps to two lines, never shortened
- 出处：design v5; coordinator 2026-12-24 (D946)
- 引擎场景：system_permission

## 49. card-permission-keychain

- 中文字样：需要钥匙串访问权限；在订阅管理中查看该工具的钥匙串访问权限
- 英文字样：Keychain access needed; Review this tool’s Keychain access in Subscriptions.
- 情形：Keychain access missing
- 要看到："?" and pointer to Subscriptions
- 操作：Hover card P12
- 不能出现：Retry
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…". en second line needs two lines.
- 出处：decision (Quota table, owner 2026-12-24)
- 引擎场景：causes

## 50. card-overage

- 中文字样：已用完，按量付费 · 2 小时后恢复
- 英文字样：Used up, now pay as you go · resets in 2h
- 情形：Window exhausted, extra use billed
- 要看到：One line: used up, billed now, and the return
- 操作：none
- 不能出现："超额按量" / "Overage", empty line before the divider
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…".
- 出处：#4257; decision (Quota table, owner 2026-12-24); #4195
- 引擎场景：overage
- 代码与设计不同处：#4257: the card says "超额按量" / "Overage". [differs: native]

## 51. card-prepaid

- 中文字样：¥12.50 钱包余额；按量付费；没有重置
- 英文字样：¥12.50 Wallet balance; Pay as you go; No reset
- 情形：Prepaid wallet
- 要看到：Balance; pay as you go; no reset. For a kept balance replace the payment line with one reading time. Under an hour use read 25 min ago / 25 分钟前读到. From an hour on use Last read 18:35 / 上次读数 18:35, Last read yesterday / 上次读数 昨天 or Last read 12/18 / 上次读数 12/18. Without a valid time use Last known reading / 上次读数 alone.
- 操作：Hover card P12
- 不能出现：Bars, spend, repeated age or a current balance claim for a kept value
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…".
- 出处：decision (Quota table, owner 2026-12-24); #4195
- 引擎场景：wallet_only
- 代码与设计不同处：#4195: the kept balance repeats the time prefix.

## 52. card-monthly-only

- 中文字样：预计够用到重置；12天后重置 · 12/28 10:00
- 英文字样：Should last until the reset; resets in 12d · Dec 28 10:00
- 情形：Only monthly quota
- 要看到：Month headline and bar; no other rows. With no forecast: card-cannot-tell
- 操作：Hover card P12
- 不能出现：5h and week rows
- 放不下时：Card 240 pt; line 212 pt (197 with a badge); end cut with "…".
- 出处：design v5; #4257; #4195
- 引擎场景：monthly_only
- 代码与设计不同处：#4257: the headline names the window, "lasts to its reset"; #3779 (#3816): shorter reset wording. [differs: native]

## 53. card-announced-reset

- 中文字样：官方预告 今天 16:00–周五 16:00 重置
- 英文字样：Announced reset today 16:00–Fri 16:00
- 情形：Announced window before it begins
- 要看到：Local time. Today is 今天 / today. Up to 6 days ahead use the weekday, later 1月8日 16:00 / Jan 8, 16:00. Same day: 周五 16:00–20:00. After windows and reserve, one 10 pt line, links directly below. AIHot ↗, X ↗, 官方页 ↗ / Official ↗ in order. Omit missing links, including all three when none exist. Keep links after the news dot expires. Use the short form once the window begins.
- 操作：Open the source in the browser and keep the surface open
- 不能出现：Diamond, countdown, separate status and new-period line
- 放不下时：Use the short form once the window begins or on overflow: 官方预告 周五 16:00 前重置 / Announced reset by Fri 16:00. Cut the subscription name before the time or links.
- 出处：#4384 #issuecomment-8245962562
- 引擎场景：announced
- 代码与设计不同处：The engine gives the old time text and the card lacks persistent links. [differs: engine, native]

## 54. card-announced-due

- 中文字样：官方预告 周五 16:00 已到，等待确认
- 英文字样：Reset was due Fri 16:00, unconfirmed
- 情形：Window ended, still unconfirmed, up to 24 hours
- 要看到：Local time. Today is 今天 / today. Up to 6 days ahead use the weekday, later 1月8日 16:00 / Jan 8, 16:00. Same day: 周五 16:00–20:00. After windows and reserve, one 10 pt line, links directly below. AIHot ↗, X ↗, 官方页 ↗ / Official ↗ in order. Omit missing links, including all three when none exist. Keep links after the news dot expires.
- 操作：Open the source in the browser and keep the surface open
- 不能出现：Diamond, countdown, separate status and new-period line
- 放不下时：Keep the time and links whole. Cut the subscription name first.
- 出处：#4384 #issuecomment-8245962562
- 代码与设计不同处：no scene yet; no due line. [differs: native]

## 55. card-confirmed-reset

- 中文字样：周五 03:10 额外重置（已确认）
- 英文字样：Extra reset Fri 03:10 (confirmed)
- 情形：Confirmed, not yet on this account
- 要看到：Local time. Today is 今天 / today. Up to 6 days ahead use the weekday, later 1月8日 16:00 / Jan 8, 16:00. Same day: 周五 16:00–20:00. After windows and reserve, one 10 pt line, links directly below. AIHot ↗, X ↗, 官方页 ↗ / Official ↗ in order. Omit missing links, including all three when none exist. Keep links after the news dot expires.
- 操作：Open the source in the browser and keep the surface open
- 不能出现：Diamond, countdown, separate status and new-period line
- 放不下时：Keep the time and links whole. Cut the subscription name first.
- 出处：#4384 #issuecomment-8245962562
- 引擎场景：confirmed_reset
- 代码与设计不同处：The engine gives the old time text and the card lacks persistent links. [differs: engine, native]

## 56. card-confirmed-reset-no-time

- 中文字样：额外重置（已确认）
- 英文字样：extra reset (confirmed)
- 情形：Confirmed extra reset with neither an account restart time nor a feed confirmation time
- 要看到：Keep the confirmation on the same line without a clock.
- 操作：Open the source in the browser and keep the surface open
- 不能出现：Clock, publication time, time of reading or reconnecting, unconfirmed suffix
- 放不下时：Keep the whole confirmation on one line.
- 出处：#4573 #issuecomment-8275445782
- 代码与设计不同处：no scene yet; the engine needs a confirmation time. The card can use the publication time. [differs: engine, native]

## 57. card-arrived-reset

- 中文字样：本账号 {time} 起已重置
- 英文字样：Reset on this account since {time}
- 情形：Reset reached this account, with or without public confirmation
- 要看到：Local time. Today is 今天 / today. Up to 6 days ahead use the weekday, later 1月8日 16:00 / Jan 8, 16:00. Same day: 周五 16:00–20:00. After windows and reserve, one 10 pt line, links directly below. AIHot ↗, X ↗, 官方页 ↗ / Official ↗ in order. Omit missing links, including all three when none exist. Keep links after the news dot expires.
- 操作：Open the source in the browser and keep the surface open
- 不能出现：News dot for this reset, awaiting confirmation, the wait for confirmation on this account, diamond, countdown, separate status and new-period line, standalone status below the arrival
- 放不下时：Keep the time and links whole. Cut the subscription name first.
- 出处：#4384 #issuecomment-8245962562
- 引擎场景：arrived-announced,arrived-confirmed,reset-on-account
- 代码与设计不同处：The card still draws public status and a separate period line. Links can disappear with the news dot. [differs: native]

## 58. card-long-names

- 中文字样：{名称前段}…
- 英文字样：{start of name}…
- 情形：Name or plan wider than the header; many windows
- 要看到：Name ends with "…", plan cut before the name, all window rows kept
- 操作：Hover card P12
- 不能出现：End of plan, then end of name
- 放不下时：Card header: name up to 120 pt, "运行中" keeps its place at the right, the plan gets the rest and is cut first. Card grows downward and is kept inside the screen.
- 出处：design v5
- 引擎场景：run_out_long_name

## 59. card-suppressed

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Nothing to say: add cell, reading cell, or the Deck already shows it
- 要看到：No card
- 操作：Tile P11
- 不能出现：Card
- 放不下时：None.
- 出处：design v5
- 引擎场景：empty
- 代码与设计不同处：#2645: main shows a reason card on the empty ring. [differs: native]

## 60. strip-rest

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

## 61. strip-hover

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Pointer dwells in the wake zone
- 要看到：Full widget returns (160 ms); stays while pointer is on widget or card; hides 500 ms after leaving
- 操作：Tile P11 · Hover card P12
- 不能出现：Strip
- 放不下时：No text.
- 出处：design v5
- 引擎场景：normal
- 代码与设计不同处：main uses its general dock visibility policy.

## 62. strip-keyboard-focus

- 中文字样：挂件（已收起）
- 英文字样：Widget (tucked away)
- 情形：Strip has keyboard focus
- 要看到：1 pt focus ring on the strip
- 操作：Return or Space: show widget, focus the rocket key
- 不能出现：none
- 放不下时：No visible text.
- 出处：design v5
- 引擎场景：normal

## 63. strip-run-out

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

## 64. strip-used-up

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

## 65. strip-failed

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

## 66. strip-old

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Tucked; reading only old
- 要看到：No mark
- 操作：Reveal
- 不能出现：Old state
- 放不下时：None.
- 出处：design v5
- 引擎场景：old

## 67. strip-unread

- 中文字样：2 条未读
- 英文字样：2 unread
- 情形：Tucked; unread alerts
- 要看到：White mark at the top of the strip
- 操作：Reveal · Top key P19
- 不能出现：Count on screen
- 放不下时：3 pt high.
- 出处：design v5
- 引擎场景：unread_alerts

## 68. strip-refill

- 中文字样：（这个状态不显示字）
- 英文字样：（这个状态不显示字）
- 情形：Refill or reset while tucked
- 要看到：That cell's place lights white once for 1 s
- 操作：none
- 不能出现：none
- 放不下时：No text.
- 出处：design v5
- 引擎场景：refill
- 代码与设计不同处：main: notice pulse.

## 69. strip-label

- 中文字样：挂件（已收起）：2 条未读；Codex 会提前用完；Claude 已用完
- 英文字样：Widget (tucked away): 2 unread; Codex runs out early; Claude used up
- 情形：Spoken label of the strip
- 要看到：Widget state, unread, then marks in cell order (v5 order)
- 操作：Press: show widget
- 不能出现：Unmarked subscriptions
- 放不下时：Spoken only; no width limit.
- 出处：design v5
- 引擎场景：strip_marks

## 70. a11y-cell

- 中文字样：Codex，周额度剩 34%，4天14时后重置，运行中
- 英文字样：Codex, weekly quota 34% left, resets in 4d 14h, running
- 情形：Spoken label of a cell
- 要看到：Name (plus plan tag), window, remaining, reset or run-out, running
- 操作：Tile P11
- 不能出现：none
- 放不下时：Spoken only; no width limit.
- 出处：design v5
- 引擎场景：spoken

## 71. a11y-cell-states

- 中文字样：预计 1天2时后用完；周额度用完，1天2时后恢复；读不到 · 上次成功 09:20；读不到额度。重新登录 Gemini 后再读；按量付费
- 英文字样：runs out in 1d 2h; weekly quota used up, back in 1d 2h; can't read · last ok 09:20; quota can't be read. Sign in to Gemini again; pay as you go
- 情形：Spoken label: run-out, used up, old, failed, paid
- 要看到：Same order as the tile; old adds the read time
- 操作：Tile P11
- 不能出现：none
- 放不下时：Spoken only; no width limit.
- 出处：design v5
- 引擎场景：strip_marks,network_kept,login_lost,spent_today

## 72. a11y-key-and-add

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

## 73. card-spend-no-balance

- 中文字样：今天 ≈$3.40；7天 ≈$1.2k · 按量付费，没有额度
- 英文字样：Today ≈$3.40; 7 days ≈$1.2k · pay as you go
- 情形：A pay-as-you-go account without a wallet balance has a priced amount in its own history for today or for seven days
- 要看到：Line 1 shows today and line 2 shows seven days with the payment words. With only one amount, show it with its period and say the payment words once. Each estimate bears ≈. A confirmed running peak adds the card-peak row.
- 操作：Hover card P12
- 不能出现：Bars, reset, button, failure words, dimming, age, extra estimate line
- 放不下时：Each line fits in full.
- 出处：#4385
- 引擎场景：spent_today

## 74. card-monthly-amount-no-limit

- 中文字样：本月已用 {amount} 点数
- 英文字样：{amount} credits used this month
- 情形：The only figure is the month's credit use without a reported limit, and it is not old
- 要看到：The hover headline gives the amount once. Use 1 credit in English for 1.
- 操作：Hover card P12
- 不能出现：Bar, forecast, second window row repeating the amount
- 出处：#4637; #4642; #4645
- 代码与设计不同处：no scene yet; the card lacks a monthly amount without a limit. [differs: engine, native]

## 75. card-monthly-amount-old-no-window

- 中文字样：本月上次已用 {amount} 点数
- 英文字样：Monthly use was {amount} credits
- 情形：The month's credit use without a reported limit is old, and the card has no quota window
- 要看到：The headline is the amount last read. Under it: the time that amount was read. Use 1 credit in English for 1.
- 操作：Hover card P12
- 不能出现："No quota reading", a second grey line with the amount, and the "this month" wording ("credits used this month" / "本月已用")
- 出处：#4728; #4697
- 代码与设计不同处：no scene yet; the card says the old amount is this month's use, without the time it was read. [differs: engine, native]

## 76. card-monthly-amount-old-card

- 中文字样：本月上次已用 {amount} 点数
- 英文字样：Monthly use was {amount} credits
- 情形：The card is old as a whole and shows the month's credit use without a reported limit
- 要看到：The monthly amount has the same face as in card-monthly-amount-old-no-window: the amount last read, and under it the time that amount was read. Use 1 credit in English for 1.
- 操作：Hover card P12
- 不能出现："No quota reading", a second grey line with the amount, and the "this month" wording ("credits used this month" / "本月已用")
- 出处：#4728; #4697
- 代码与设计不同处：no scene yet; the card still says "this month" for the amount of an old card. [differs: engine, native]

## 77. tile-monthly-amount-no-limit

- 中文字样：本月已用
- 英文字样：mo used
- 情形：The only figure is the month's credit use without a reported limit
- 要看到：The number is the amount formatted like other credit amounts. The window word marks monthly use.
- 操作：Tile P11
- 不能出现：Percentage, reset
- 出处：#4637; #4642; #4645
- 代码与设计不同处：no scene yet; the tile lacks a monthly amount without a limit. [differs: engine, native]

## 78. tile-key-removal-unfinished

- 中文字样：?；密钥移除未完成；重新粘贴或移除
- 英文字样：?; Key removal did not finish; Paste it again, or remove it
- 情形：A saved reader key is withheld after unfinished removal
- 要看到：The user must act. Kept numbers are grey with a question mark. The card gives the cause and next step.
- 操作：Tile P11
- 不能出现：Running lamp, run-out badge
- 出处：#4633; #4640; #4645
- 代码与设计不同处：no scene yet; the tile lacks the unfinished removal state. [differs: engine, native]

## 79. card-key-removal-unfinished

- 中文字样：?；密钥移除未完成；重新粘贴或移除
- 英文字样：?; Key removal did not finish; Paste it again, or remove it
- 情形：Quota bar card for a saved reader key withheld after unfinished removal
- 要看到：Kept numbers are grey with a question mark. The card gives the cause and the step the user must take.
- 操作：Hover card P12
- 不能出现：Running lamp, run-out badge
- 出处：#4633; #4640; #4645
- 代码与设计不同处：no scene yet; the card lacks the unfinished removal cause and step. [differs: engine, native]

## 80. menu-find-quota-bar

- 中文字样：找到额度条
- 英文字样：Find Quota Bar
- 情形：The menu bar icon's menu is open and the Quota Bar is switched on
- 要看到：One line directly below "Show Quota Bar" / "显示额度条"
- 操作：The existing Find (findQuotaWidget() and its spotlight): the Quota Bar is brought to view (a collapsed bar slides out, a floating bar stays where it is) and the rest of its display dims for a moment. Any click or key ends the dimming. Nothing is moved or saved.
- 不能出现：The line while the Quota Bar is off; this line in the Deck, in Glance and in the Quota Bar's own menu
- 出处：#4671; #3303
- 代码与设计不同处：no scene yet; the menu bar icon's menu has no such line. [differs: native]

## 81. card-run-out-announced-reset

- 中文字样：! 周额度预计提前约 2 天用完；4天7时后重置；官方预告 周五 16:00 前重置
- 英文字样：! May run out ~2d early; resets in 4d 7h; Announced reset by Fri 16:00
- 情形：Fresh window runs out before its regular reset; an announced reset of this plan is ahead: its time is before the regular reset and this account's own reading says it has not arrived
- 要看到："!" and the headline of card-run-out with the time to the regular reset; after windows and reserve the announced line of card-announced-reset in its short form, links below. The line has no room for "(if it covers your account)", which the spoken label carries
- 操作：Hover card P12
- 不能出现："lasts to its reset", the announcement in place of the warning
- 放不下时：Card 240 pt; line 212 pt (197 with a badge). The announced time and the links are never cut.
- 出处：#4668
- 代码与设计不同处：no scene yet; the card has the old headline and the old announcement words. [differs: engine, native]

## 82. card-monthly-amount-old

- 中文字样：本月上次已用 12.5 点数；25 分钟前读到
- 英文字样：Monthly use was 12.5 credits; read 25 min ago
- 情形：The month's credit use without a reported limit is past its own freshness deadline and before its reset; the weekly quota of the same account is read now
- 要看到：The week stays as it is read now: headline, bar, legend and reset. The month's line stays below the windows, grey, with the amount last read and when it was read. Under an hour use read 25 min ago / 25 分钟前读到. From an hour on use Last read 18:35 / 上次读数 18:35, Last read yesterday / 上次读数 昨天 or Last read 12/18 / 上次读数 12/18. Use 1 credit in English for 1.
- 操作：none
- 不能出现：The current wording "credits used this month" / "本月已用", "!" and "?" for the month, and any grey bar, old age or state word on the week
- 放不下时：Card 240 pt; line 212 pt. The amount and the read time are never cut; when they do not fit on one line, the read time takes the next line.
- 出处：#4697
- 代码与设计不同处：no scene yet; the card shows the old amount as the current one, without a read time. [differs: engine, native]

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

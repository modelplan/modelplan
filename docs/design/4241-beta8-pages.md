# Beta.8 pages: places, sizes and edge states (#4241)

Approved by the maintainer on 2026-12-30. Building is ordered in #4259.

The pictures are in `desktop/official-visuals/cockpit-baselines/approved-4241/` and are listed in the **Look** row of
[the design reference](../design-reference.md#index-of-standards). Names and figures on them are invented. Words, states, presses and
ways back are in the tables under `desktop/tests/shared/states/`. **Where a row and a picture or this file differ, the row counts.**
This file holds the layout that no row holds.

Reading the pictures:

- In `others-1` and `others-2` only the framed places change. Frames and numbered notes are notes for builders. The Chinese pictures
  keep the old capture inside the frame and give the new words in the note; the English pictures draw the new words over the Chinese
  capture.
- The silver Deck frames of `where` and `quota` are older captures with round lamps on the page keys. They do not change the keys. In
  the English pictures the model keys and the knob of the silver frame come from the Chinese capture.

## Common

- Points are those of the 580 x 528 Deck. Glass text runs from x 138 to 550. Rows are 48 high at y 96, 144, 192 and 240; the lower
  half is y 288 to 408. Columns are at x 138, 258, 354 and 450.
- Type, greys, material, light and key positions are the ones of today.
- Widths are measured with DM Sans and Noto Sans CJK at 11/500 unless another size is given. Check them again with the native type.
- On the glass times are written with d, h, m; hover and spoken text use the full words. "~" is spoken "about". Spans are in days from
  36 hours on, and in hours below that.
- A sentence that is too wide for its column breaks over two lines at a word boundary, where it reads best in that language. No word is
  cut.
- 额度 / quota is the subscription limit. A session, project or model share is a share of tokens: it never looks like a quota figure and
  never has a bar. Chinese says 模型 for a model.
- A name with › changes the page or the subscription; everything else answers in the lower half, which holds one thing at a time.
  Closing it returns to the page's own content. The presses are the rows of `presses.json`.

## Where (`where-*.png`, #4239)

Rows of `where.json` give the words of the share, the speed, idle, titles, hidden names and unknown accounts.

- Session row: title 14/700 at x 138, width 112, ellipsis. Line 2 of column 1: tool, 11 muted, with › (no › inside one subscription).
  Model 11/500 at x 354 with ›, effort on line 2.
- Column 4 is x 450 to 550. Header 54 wide in Chinese, 62 in English; page counter "1–4 / 9" / "1–4/9". Line 1: 占 muted with the figure
  18/600, or the figure 18/600 with "% of total" (66; 81 at 100%). Line 2: the tokens, 11 muted.
- Speed stands on line 2 of column 2, under 运行中 / Running, in place of the bare run time (88 of 88 wide). The running dot is 5 x 5,
  breathes in step with the key lamps and is still with Reduce Motion.
- A title that the person or the tool gave stays. No surface shows the first message. The project is 14/700, the time or date after it
  12/500 muted and never cut; the project takes the ellipsis.
- Chosen row: fill #1c1c1c from x 108 to 552 and a 2 pt ink bar at x 108. Hover: fill #131313, no bar.

The share:

- Same range, unit and total as Usage, taken before any cut of the list. Background review and unassigned use count in the total.
- With an unknown or incomplete total, or an unknown account, a row gives tokens only, never a share.
- Counter, headline and remark add up: 8 sessions with an account and 1 with an unknown one are 9 in the list.

Lower half, nothing chosen: the headline with the range, the sessions and the projects; the note on unknown accounts at the right,
muted (169 wide); the projects below.

Lower half, a session chosen:

- Headline at y 304, 14/700: the full title, at most two lines, then an ellipsis. ‹ 项目 / ‹ Projects at the right.
- Four lines of two cells at y 332, 350, 368 and 386 (pitch 16 from y 348 under a two-line title). Labels muted at x 138 and 338,
  values at x 172 (English 188) and 372 (English 388).
- Left, in this order: 项目 / Project; 工具 / Tool with › and the plan; 模型 / Model with › and the effort; 状态 / Status.
- Right: 用量 / Usage over two lines (the share, then tokens and estimated cost); 速度 / Speed; 记录 / Records.

| Place | Chinese | English |
|---|---|---|
| Usage, All view | 占近 7 天全部 token 的 18% | 18% of all tokens, last 7 days |
| Usage, one subscription (146 of 162 wide) | 占本订阅近 7 天 token 的 45% | 45% of tokens used here, 7d |
| The same, range "today" | not approved yet | 45% of tokens used here today |
| Usage, line 2 | 3.6M token · 估算 $4.20 | 3.6M tokens · est. $4.20 |
| Records ("first" is the first record ModelPlan has, not a running time) | 首次 13 天前 · 最近 1 分钟前 | First 13d ago · last 1m ago |

States that have no row:

- Total unknown or incomplete: the column is headed "token" / "Tokens", line 1 is the token figure 18/600 with a small M or K, line 2
  "token" / "tokens"; the details give tokens and cost only.
- No price: no cost. Price list incomplete: 3.6M token · 已计价部分约 $4.20 / 3.6M · partial est. $4.20; without a share line
  "3.6M tokens", then "Partial est. $4.20".
- Idle, or running without a measured speed: no 速度 / Speed line, and 记录 / Records moves up.
- Fast mode: "Alpha › H · Fast". Several models in one session: the last one used.
- Two accounts of one tool: "Codex · 工作 ›".
- The details never show more of a title than the row rules allow.

## Quota of one subscription (`quota-one-*.png`, #4205)

Rows of `quota.json` give the words and states.

| Row | x 138 | x 258 | x 354 |
|---|---|---|---|
| 1 | 5-hour window | what is left, bar, time to reset | statement (132 wide) |
| 2 | week | the same | statement; line 2 muted: past weeks (196 wide) |
| (spare resets, only if there are any, as today) | | | |
| 3 | 今天 / Today | one sentence, 14/600, across to x 550 (279 of 292 at its longest) | |
| 4 | days heading, 14/700 (90 wide), line 2 muted in English | the days; line 2 muted: used since the last reset | |

- The large figures say what is left and carry the word, because used figures stand below them. There is no large figure for today.
- Row 4 shows the newest three days of the present cycle only, also for a monthly quota, by local date, without weekdays or bars. A
  rise across midnight is not split between days. Line 2 is the present reading, never presented as the sum of the days. Never subtract
  across cycles.
- With spare resets there are five rows, and row 4 is reached by scrolling.
- Rows 3 and 4 exist for Codex and Claude Code until the engine records other tools.
- A countable past week has the same plan and window; a week that was reset in between, corrected, or has no last reading does not
  count. The average is over the weeks that did not run out, from the reading near their end. Chinese counts the weeks that ran out,
  English the weeks that lasted.
- The token rows and the link to Usage go. Quota by model belongs to Usage; no press is reserved on row 4.

## Quota of All (`quota-all-*.png`, #4205)

- Column 4 is 100 wide. Its header (56) does not change with the range key.
- Line 1 of column 4 is the statement, line 2 the detail. Widths: "May run out" 62, "~2d early · weekly" 92, "~18h early · weekly" 95,
  "~35h" 98, monthly "~9d" 99; from 10 days without "~": "28d early · monthly" 99. "Should last / until the reset" 57 / 72.
  "1 model used up" 83. "Now pay as you go" 96.
- One statement per row; the order is in row `all-used-up`. The "!" stands beside the window that runs out early.
- Under the bars stands the time to reset (rows `current-all` and `used-up`). The pictures write it with 重置 / Resets; the rows give
  the time alone, and the rows count.
- The percentages carry no "left": the All view shows no used figure.
- The line above the time tape keeps name, window and time; with a long name the basis moves to hover (row `run-out-long-name`).

## Hover card, Glance and Quota Bar (`others-1-*.png`, #4257)

Rows of `widget.json` and `glance.json` give the words and states.

- Quota Bar: the look does not change. A press opens the Quota page of that subscription.
- The hover card says the early run-out on one line. The long English form "Weekly quota may run out ~2d early" is 246 wide and does
  not fit the card. The speed stands at the right edge of line 1.
- Glance: the "!" on the week figure names the window; no usage and no speed are added.

## Usage, Models, Alerts and time tape (`others-2-*.png`, #4258, #4222, #4224)

Rows of `usage.json`, `models.json`, `alerts.json` and `quota.json` give the words and states.

- Usage: an empty column gives its reason once, in the lower line. The share bars stay.
- Models: the layout does not change. Names in the answers and dots on the plot can be pressed.
- Alerts: the layout does not change. With an update known, the button stands where the time was. The update row is not part of this
  file (#4555). The pictures also note that a press on an alert opens the Quota page of the subscription it names; no press row holds
  this.
- Time tape: a chosen moment keeps its sentence. In English "Preview Fri 21:00" stands on its plate and the rest is 244 wide.
- Model keys (#4218): no picture shows the press itself. Rows P20, P21 and P32 of `presses.json` give it.

## Hover and spoken sentences

The English sentences are approved. A Chinese sentence marked "not approved yet" is proposed in the pull request that builds its place.

| Where it is heard | English | Chinese |
|---|---|---|
| Lasts | At this pace, the weekly quota should last until it resets. | not approved yet |
| Runs out early | At this pace, the weekly quota may run out about 2 days before it resets. | not approved yet |
| Used up | The 5-hour quota is used up. It resets in 2 hours. | not approved yet |
| Quota of one model used up | The quota for one model is used up. It resets in 2 hours. | not approved yet |
| Pay as you go after the limit | The quota is used up, so further use is pay as you go. The quota resets in 2 hours. | not approved yet |
| Cannot tell | There aren't enough readings yet to tell if this quota will last. | not approved yet |
| Header of column 4 | Will it last until the reset? | not approved yet |
| Line above the time tape | At this pace, the weekly quota runs out around Sat 11:30. | not approved yet |
| Preview of a used-up moment | Preview of Fri 21:00: at this pace, Codex is likely used up until Sun 21:00. | not approved yet |
| Today, read late | Used 12% of the weekly quota since today's first reading at 09:10. Earlier use today isn't known. | not approved yet |
| Today, nothing used | Used 0% of the weekly quota today. | not approved yet |
| Today, incomplete | There aren't enough readings today to say how much was used. | not approved yet |
| Days row | Used per day, share of the weekly quota. Latest days since the last reset. / 48% of the weekly quota used since the last reset. | not approved yet |
| One incomplete day | Dec 28: not enough readings to say how much was used. | not approved yet |
| Past weeks, some ran out | The weekly quota ran out in 3 of 8 recorded weeks. In the 5 weeks it lasted, about 35% was left on average. | not approved yet |
| Past weeks, none ran out | The weekly quota lasted in all 8 recorded weeks. About 41% was left on average. | not approved yet |
| Past weeks, all ran out | The weekly quota ran out in all 8 recorded weeks. | not approved yet |
| Share of a session | 18% of all tokens used in the last 7 days. | not approved yet |
| The same, one subscription | 45% of all tokens used with this Codex subscription in the last 7 days. | not approved yet |
| Unknown account of a tool | Claude Code, unknown account. | not approved yet |
| Title from project and date | Workshop, first recorded Dec 28 at 09:10. | not approved yet |
| Partial price | Estimated cost of the models with a published price: $4.20. The other models in this session have no published price. | not approved yet |
| Note on unknown accounts | row `where-unknown-account-note` | row `where-unknown-account-note` |
| Usage, no permission | row `usage-not-allowed` | not approved yet |

## Open points of the study, settled

- Speed stands on line 2 of column 2 of Where.
- Tools count tokens differently (with or without input). The share in the All view uses the same base as Usage.
- "剩" / "left" stands on the large figures of one subscription only; the All view keeps bare percentages.
- Chinese hover and spoken sentences that were not written are not approved yet.

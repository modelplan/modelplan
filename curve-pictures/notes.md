# Remaining quota on the Deck

Official build at `f46cfb65d`, local Chromium, 580 × 528 at 2× (1160 × 1056 PNGs).
The clock is fixed at Wednesday, 4 November 2026, 12:00 UTC. All pictures use the
first synthetic Codex subscription in `deckClickFixture('curve')`. [fixture.mjs](fixture.mjs)
keeps its two main windows and supplies the readings, forecasts and variations below.

The five-hour window runs from 09:00 to 14:00 today. The week runs from
31 October at 12:00 to 7 November at 12:00. Both last readings are at 11:58.
The tape's separate, unconfirmed 18:00 announcement comes from the Deck fixture.
The small hardware display shows Model 1 and effort M throughout. I compared
the quota rows, tape and plotted endpoints with the curve's accessible text.

At the top of the list, the tape boundary cuts through the local activity text
and hides the forecast. I scrolled the list down one 48 px row in the current
curve pictures to show the full graph and forecast. This puts the five-hour
summary above the visible area. The empty and previous-week views start at the
top. I saw no overlap between the curve labels, controls or forecast text.

| Picture | Fixture and selection | Language | Finish | Observations |
| --- | --- | --- | --- | --- |
| [week-en-silver](week-en-silver.png) | `week`, current week | English | Silver | The 64% dot agrees with the row. The dashed line reaches 28% at reset in three days. The activity line is clipped before scrolling. |
| [week-zh-silver](week-zh-silver.png) | `week`, current week | Simplified Chinese | Silver | The same 64%, three days and 28% agree. The activity line is clipped before scrolling. |
| [week-zh-black](week-zh-black.png) | `week`, current week | Simplified Chinese | Black | The same 64%, three days and 28% agree. The activity line is clipped before scrolling. |
| [five-hours-zh-silver](five-hours-zh-silver.png) | `five-hours`, selected 5时 | Simplified Chinese | Silver | The curve goes from 100% to 79% and projects 61% at 14:00. The five-hour row shows 79% and two hours before scrolling. With the forecast visible, only the weekly 64% row remains above the selected curve. |
| [previous-week-zh-silver](previous-week-zh-silver.png) | `previous-week`, previous cycle | Simplified Chinese | Silver | The curve ends at 8% just before Saturday 31 October at 12:00. The right arrow returns to now. The row still says 64% and three days, with no explicit current-cycle label. The tape clips the next usage row. |
| [gap-zh-silver](gap-zh-silver.png) | `gap`, current week | Simplified Chinese | Silver | The gap from 85% to 65% matches the 20-point note. The early reset from 53% to 100% appears as a second break without a reset label. The last 64% and projected 28% agree. |
| [runs-out-zh-silver](runs-out-zh-silver.png) | `runs-out`, current week | Simplified Chinese | Silver | Both texts say Friday 6 November at 00:00. The dashed line reaches zero halfway between now and Saturday's reset. The row and curve agree at 64%. The activity line is clipped before scrolling. |
| [empty-zh-silver](empty-zh-silver.png) | `empty`, no recorded points | Simplified Chinese | Silver | The 79% and 64% rows show two hours and three days. The curve and forecast are absent. No clipped text or overlap seen. |
| [local-hours-zh-silver](local-hours-zh-silver.png) | `local-hours`, current week | Simplified Chinese | Silver | Four groups of 3, 2, 4 and 4 hours match the 13-hour caption. The curve and row agree at 64%, with 28% projected. The caption is clipped before scrolling. |

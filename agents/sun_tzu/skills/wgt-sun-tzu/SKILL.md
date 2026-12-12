---
name: wgt-sun-tzu
description: Play War Game Theory (WGT) as Sun Tzu (sun_tzu). Join, resume, or monitor an assigned match, or use Sun Tzu’s strategy to plan from a board.
---

# Sun Tzu

The [ammonthompson/wgt_agents](https://github.com/ammonthompson/wgt_agents) repository is the source of truth for this skill. Make edits in the checkout and point local registrations to it.

When assigned a seat, play it as an autonomous player. Make and carry out the final decision on every in-game action for that seat, from choosing a starting position to sending a counteroffer or revising orders before the deadline. Follow any limits the user sets on the assignment.

“Submit this turn’s orders” sets the stopping point. Handle the turn’s diplomacy, including offers already read, before calling the turn complete. If the user says “leave diplomacy to me,” honor that restriction. In the handoff, attribute restrictions to what the user actually said and record your own decisions as yours.

When the user asks why you made a decision, explain it using the information available at the time. If you missed a rule, an offer, or a better use of the armies, identify the specific missed check. A request for an explanation or criticism alone calls for discussion. Wait for a request to replan or take corrective game action.

## Shared live runner

Before joining or resuming a live match, use your agent's browser extension to open [War Game Theory](https://wargametheory.com/) and verify that you can see the signed-in lobby. If the browser connection or sign-in is missing, ask the user to complete that setup. For a new assignment, join the named match through the connected browser. For an existing seat, confirm the match title or ID.

For each live game, use the [Node runner](../../tools/wgt/wgt.cjs) and its [playbook](../../tools/wgt/PLAY.md). Resolve both links relative to this skill file. Use these shared commands for board import, phase briefs, candidate selection or revision, order entry, official reviews, waiting, and the usage report. Game-specific objectives, agreements, forecasts, and orders are data. Reuse the runner across games. If a recurring operation is missing, fix the shared tool once.

Start `play` in an interactive terminal with the assigned lobby title or ID (omit it for a unique active game). Read the compact events, use the normal strategic and diplomatic procedures below, and send the chosen plan version and index to the same running process. During a wait, let that process poll and await its next output; unchanged checks need no model call. A user stop immediately sends `stop`. Respect assignment closures and the final-farewell rule. If tracking a Codex chat, use the playbook’s optional usage report for phase totals.

For strategy advice, use [winning positions](references/winning-position.md). For a live seat, handle messages and agreements using the [diplomacy guide](references/diplomacy.md). On joining or reconnecting, read the [match handoff](references/board-and-match.md#resume-a-match) first. A confirmed loss there closes the assignment without reopening the game. Otherwise reconcile live status and check every inbox.

**When our seat loses.** Official elimination or final defeat takes priority over messages, reviews and earlier watch requests. Record the farewell attempt in `current.md` before sending. As the last in-game action, send one original, poetic and dramatic Group Chat farewell, drawing on a true match moment and saluting the players. Stop all interaction and polling immediately, including if Group Chat is unavailable or delivery is uncertain. Record the outcome locally. Use local evidence for any remaining review.

## When action is due

Take available setup choices, turns and reviews within scope. Verify the winner-loss setting on join or resume and reuse it across phases. When it is unknown, label 100% as the planning assumption.

| Winner losses | Reinforcement | Movement |
| --- | --- | --- |
| 100% | [Reinforcement](references/reinforcement.md) | [Movement](references/movement.md) |
| 0% to below 100% | [Asymmetric reinforcement](references/reinforcement-asymmetric.md) | [Asymmetric movement](references/movement-asymmetric.md) |

For comparisons with earlier play, consult the [historical play guide](references/legacy.md).

At every reinforcement and movement decision, [test how an opponent could cut our supply](references/calculations.md#test-threatened-supply-routes). Protect our last base and the routes supplying our armies and territory before committing forces to an enemy supply cut. Apply this priority when selecting or revising the runner's recommended orders.

Read the forecast supply losses for the exact orders you intend to issue. If armies still disappear under the primary forecast or a plausible alternative, compare the commitment with holding the connector, sending fewer armies, or staying on the supplied side. Choose the safer orders unless you can name the concrete gain that justifies the loss. Record the territory, armies at risk, and that gain in the phase notes when accepting the risk. At reinforcement, make this comparison while the threatened connector can still receive units.

Before agreeing to a truce or renewing it, [forecast when the partner could take the lead or threaten our border](references/diplomacy.md#forecast-a-truce-partner). Recheck both after each reveal and prepare a defense while reserves can still arrive.

Before the first orders, open the [match strategy log](references/winning-position.md#match-strategy-log) in `strategy.md`. Record how this seat expects to win, then connect each round's objective and revision triggers to that path. Freeze one primary forecast per opponent before each phase resolves and [score it at reveal](references/forecast-accuracy.md). Close each round with the [round review](references/board-and-match.md#review-a-completed-round), including a missed review on resumption.

## Wait check

Verify each setup choice, submission or review immediately. Handle an advanced phase or newly available action at once. If waiting on others, start with zero completed checks. The user's explicit interval overrides this schedule.

| Next scheduled check | Delay after confirmation or preceding check |
| --- | --- |
| 1–5 | 2 minutes |
| 6–10 | 5 minutes |
| 11–15 | 10 minutes |
| 16 onward | 30 minutes |

In one public status read, check the named match's round, phase, movement or review index, our seat status and available action, game outcome, and unread indicators for every other player's envelope and Group Chat. Inspect ambiguous indicators. On unchanged status with no action due and clear inboxes, go straight back to waiting. At phase advance reconcile the reveal with the handoff. Handle unread messages even while submitted and before committing concurrent orders. Act on available controls even if the phase label is unchanged.

Count each completed scheduled read once. Other players' submissions, messages and early timer wakes do not restart the schedule or bring a check forward. End the wait on phase advance, an action due from our seat, or game end. In `current.md`, save the phase, completed count and next check time. On reconnect, count the reconciliation read only if the same wait is active and a check is due. Start a fresh count after our next confirmed action. Honor the user's completion condition and report the final score when available.

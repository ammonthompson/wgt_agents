# Board state and match records

## Resume a match

Keep each match in `<match-key>/` under the runner's games directory (`WGT_GAMES_DIR`, default `~/Documents/Codex/wgt/games/`). Prefer the visible match ID. Before reusing a name-based folder, confirm title, players and map.

Read [`current.md`](strategy-template.md) first. Compare its last confirmed state with the live phase, movement or review index and submission controls. Recover missing or stale details from confirmed phase records, intervening official reveals or older `strategy.md` entries. Saved watch instructions apply to their original assignment.

Refresh the handoff on material changes, including a user stop. Before replacing details, preserve unique decisions, forecasts, agreements and outcomes in phase records or chronological `strategy.md`. Link the evidence and retain existing history.

## Opponent profiles

Create `opponents.md` beside the handoff when evidence warrants it. Under each player's heading, date the observed choice by round and phase and link its source. Distinguish the observation from the inference, conditions for recurrence and confidence. Attribute [third-party claims](diplomacy.md#evaluate-messages-and-act). Consult profiles before forecasting or negotiating. Revise an entry when evidence strengthens, narrows or contradicts it. Recover relevant observations from older games' own records when resuming them.

## Obtain a text board

Read `window.wgt.getGameStatus()` and `getBoardState()` together through the [Browser API](../../../tools/wgt/PLAY.md#browser-api). If the browser restricts page scripts, use the [board JSON dialog](../../../tools/wgt/PLAY.md#board-json-controls). Read its status and board separately from the same opening. A null snapshot means wait for synchronization.

Verify the match, viewer, active seat, submission flag, deadline, available actions, live view, round, phase and movement number. Reviews and replays show historical positions. Resolve required reviews before planning live orders.

| Planner input | Contents |
| --- | --- |
| `map.json` | Set `map`, `territories` (IDs) and `connections` (undirected ID pairs from `adjacentIds`). Verify endpoints and record uncertain edges in `unknownAdjacency`. Reuse for the same topology. |
| `board.json` | Set `match`, matching `map`, `seat`, `round`, `phase`, movement index, submission/review status, and `rules` with `movementsPerRound`, `rounds` and `lossRate` (fraction). Each territory needs `id`, resolved `owner`, `units` and Boolean `base` from `hasSupplyBase`. Include player totals, displayed placement budgets and running round plunder from **Player status**. Refresh at reveal or phase mismatch. |

Match owner and viewer names to `players[].username`. When the export omits seat numbers, the runner numbers the roster from one and checks the mapping across phases. Preserve explicit neutral ownership and known zeros. Unmatched owners, unread fields and hidden counts (`totalUnits: null` or legacy `unitsHidden`) are unknown. Exact planning requires a verified map and known armies, bases and owners. Reconcile unique IDs, ownership, armies and bases with the displayed totals.

If both exports fail, reconstruct the board from accessibility labels, player status, phase controls and labeled network or legal-destination controls. Include empty and neutral territories. A partial move list confirms only the edges shown. Map geometry cannot establish adjacency.

## Shared turn procedure

For a consequential allocation, test one fewer army against the same rival orders and try the freed army at its best alternative destination. A destination tie preserves ownership even if the garrison is wiped out. Count enemy arrivals after opposing moves on the same edge have fought. For a reserve above the holding threshold, identify the follow-up it can reach in time or the plausible enemy move it covers. Apply this check to a planner recommendation as well as to your own candidate.

1. **Prepare.** For live play, follow the [match procedure](../SKILL.md) for scope, inboxes and waiting. Reconcile a missing or stale handoff, use the [resolved board](#obtain-a-text-board) and retain the [winning target](winning-position.md) while feasible. Use opponent orders only after the official reveal to all players. Disregard premature exposure.
2. **Compare.** Use relevant opponent profiles, [built-in heuristics](heuristics.md) and any shared `lessons.md` alongside the games directory. Apply the [friendly supply test](calculations.md#test-threatened-supply-routes) before ranking offensive gains. Include a defensive candidate and the strongest feasible reply against our supply in the scenarios for a threatened position. Run the [planner](calculations.md#plan-a-turn) once per decision with current agreements and plausible rival orders. Skip a zero placement budget. Check that the planner actually tested the critical reply against the chosen orders. If the search omitted it or stopped early, replay that line with `simulate` or resolve it from the board before committing. Rerun for a changed position, agreement or material omitted threat. Leave time for order entry and verification.
3. **Commit.** For advice, return the orders without saving. For live play, link the active [round objective](winning-position.md#match-strategy-log) and preserve a phase-specific copy of the primary rival forecasts and our intent. Check every inbox and reconcile changed terms. [Commit the complete plan](../../../tools/wgt/PLAY.md#browser-api) within scope. Without the runner, verify the saved draft and check inboxes yourself before a separate submission. Confirm submission or advancement and record the outcome. If uncertain, inspect the live phase, submission flag and `ownOrders` before any further write. Correct a material error only when authorized and rescission is available.
4. **Review.** At the official reveal, [score the frozen forecasts](forecast-accuracy.md) and identify the miss that matters most to the round objective. Refresh the board, plunder and handoff. Record the decision to continue or revise in the strategy log and update affected profiles. Continue to the displayed phase within scope.

## Apply the current rules

- Read movements per round (1–10), round limit, loss rate, pace and deadline from the match. Use the Live phase duration and round count, or the Scheduled deadline and time zone. When entering orders territory by territory under time pressure, prioritize exposed bases and connectors. The final submission locks even an untimed phase.
- At player-selected starts compare supplied expansion and base exposure. For random or custom starts trace the actual network. Lower clustering adds borders, higher clustering restricts exits. For Random Bases + Cluster check the configured base count and which components have independent bases.
- Next payout is `max(0, round(territories / 2) + net plunder)`. Gains and losses contribute ±1 for ordinary territory and ±3 for a base. Every supplied territory, including a base, counts once for income and final scoring. Plunder affects the next payout. Retained land earns income at later payouts.
- Resolve opposing crossings first, then combine surviving arrivals and defenders by player at each destination. The unique largest force loses the winner-loss fraction times the largest defeated force, rounded to nearest with halves up. A tie for largest destroys all forces there. A destination tie preserves ownership pending supply.
- After every movement, trace owned connections from all surviving owned bases, including new captures. Empty owned land carries supply. Disconnected territories turn neutral and lose all armies.

## Review a completed round

Review from the pre-placement board through the final movement or official early result. If our seat exits mid-round, record the exit and last verified position. A completed round can be reviewed offline.

1. In `strategy.md`, keep one `Round N opponent review` section. Close the round objective against its recorded target. Include separate [reinforcement and movement accuracy totals](forecast-accuracy.md) with coverage for the round and, at game end, for the match. For every opponent, list opening and closing supplied territory counts, change, and the revealed decision or event that explains it. Include newly eliminated and previously eliminated seats. Add material bases, armies, plunder or payout, link evidence and mark unknowns.
2. Compare strongest and weakest results, including ties. Distinguish starting advantage from gains. Trace a decisive choice through rivals' responses, including useful middle-ranked play. Judge alternatives against the information and units available at the time.
3. Record an actionable lesson as a board condition and the decision it changes. Compare it by meaning with the latest shared `lessons.md`, [built-in heuristics](heuristics.md) and applicable phase guidance. Keep duplicate examples in the match review, revise a changed shared lesson in place, and record only the new condition or exception to a built-in heuristic. Add a distinct lesson with a relative link to its best official evidence. Keep player tendencies in `opponents.md`.
4. During assigned match play, update shared lessons directly. For overlapping matches, take an exclusive write lock and verify the reviewed version before writing. If it changed, release, reread and deduplicate before retrying. In the round review record the lesson added, revised or unchanged. On reconnect finish an incomplete section and reuse a completed one.

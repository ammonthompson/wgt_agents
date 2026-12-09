# Score opponent forecasts

Before submitting, freeze the opening board and one complete, legal primary forecast per active opponent for this round, phase and movement index. Use the planner's top-level `forecast[seat].orders`, or save the same structure for a manual forecast. Keep stress cases separate. If new public information justifies a revision before the reveal, retain both versions, date the change and designate the scored version then. Mark a late start or missing forecast in the log.

| Metric | What earns credit | Denominator |
| --- | --- | --- |
| Reinforcement placement accuracy | For each placement territory, count the smaller of its predicted and actual reinforcements. Sum those counts. | The full placement budget. If the budget was hidden and estimated, use the larger of the forecast and revealed totals so both overestimates and underestimates cost credit. |
| Movement order accuracy | For each directed origin–destination pair, count the smaller of its predicted and actual armies. Sum those counts. Staying is the route from an origin to itself and earns exactly the same credit as moving. | All the opponent's armies at the start of that movement, including every army that stayed. |

Report each as `correct / total (percent)`. For movement, independently complete the forecast and reveal at each origin. Subtract the armies ordered out from the verified starting strength and assign the remainder to stay. Compare issued orders before crossings, battles and supply losses. Two origins converging on the same destination are two routes.

For example, predicting four placements on one territory and two on another when three land on each scores **5/6**. With six armies at one origin, predicting four stay and two move to a neighbor when three stay and three move there also scores **5/6**. Predicting all six stay when all six stay scores **6/6**. Empty territories add no credit.

At the official reveal, save actual placements or movement orders by seat. Placement differences between verified snapshots are usable if only reinforcements occurred between them. A complete movement reveal includes orders that failed or crossed. A final position alone can fit different orders. Mark a seat with hidden or ambiguous orders, unknown relevant starting strength, a missing primary forecast or an interrupted phase as unscored. A verified empty order list means zero placements or all armies holding. Report `N/A (0/0)` if both placement totals are zero or the opponent starts a movement with zero armies.

On a verified board, run the read-only scorer with the match folder and three phase-specific files. Paths are absolute or relative to the match folder.

```text
node "<wgt-grand-strategy>/scripts/score-forecast.cjs" MATCH OPENING.json PLAN.json REVEAL.json
```

Use the normalized opening board and saved plan from the same match. A manual plan uses `round`, `phase`, `movement`, our `player` seat and `forecast[seat].orders`. The reveal has `round`, `phase`, `movement` and `orders`. Use the same seat keys and territory IDs. Supply `[territory, units]` for placements and `[origin, destination, units]` for moves. Use `null` for unavailable orders. For example, this movement reveal contains a move by one rival and complete holds by another.

```json
{"round":2,"phase":"movement","movement":1,"orders":{"1":[["A","B",2]],"3":[]}}
```

At each reveal, append the opponent scores and the most consequential miss to the phase record. In the round review and at match end, pool by **summing correct armies and denominators separately for each metric**, then divide. Report how many eligible opponent-phases contributed to each metric and list exclusions with reasons. Count each seat and phase once when resuming or replaying. A missed base threat or supply cut still deserves an entry when most armies were predicted correctly.

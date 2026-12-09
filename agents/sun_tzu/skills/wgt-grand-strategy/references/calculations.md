# Offline board calculations

Run `node "<wgt-grand-strategy>/scripts/board.cjs" COMMAND` for JSON output. `MATCH` is the folder with verified `board.json` and `map.json`. Use the board's seat keys. Snapshot, scenario and replay paths may be absolute or relative to `MATCH`.

| Command | Use |
| --- | --- |
| `reach MATCH [--player ID] [--moves X] [--base NAME] [--orders FILE] [--loss-rate FRACTION]` | Find supplied origins within X legal steps of opposing bases, in both directions, including empty placement sites. Defaults to our seat and movements per round. Check actual defenses, budgets and competing orders. |
| `supply MATCH [--player ID] [--orders FILE] [--loss-rate FRACTION]` | Trace supplied territory, bases, gains and losses, optionally after one simultaneous movement. `cut` counts supply losses, while `lost` also includes direct captures. |
| `payout TERRITORIES NET_PLUNDER` | Calculate the next budget using final supplied holdings and cumulative round plunder. |

For `--orders`, pass the path to a JSON array of `[from,to,units]` for all seats on the resolved board including placements. Relative order-file paths resolve from the working directory. Unlisted units stay. Supply the verified `--loss-rate` as a fraction from 0 to 1 when missing from the board.

## Test threatened supply routes

1. **Draw the board after our draft.** Use the current map's verified connections, ownership and bases. Start with rivals holding. Resolve our proposed moves, including vacated origins and new captures. Flood-fill through friendly land from **all** surviving friendly bases, including any captured on that movement. Record supplied territories and armies. Flag any raid already stranded.
2. **Find the enemy's approaches.** Mark every friendly territory a rival can contest this movement, including empty connectors and our projected captures. At placement, forecast every movement in the configured round. Once movement starts, forecast the current move and every remaining move through payout or game end. Include staging on friendly, hostile and neutral land. At reinforcement, give each rival its full available budget and existing armies. Test concentrating on the most damaging reachable base or connector and splitting across two targets when both attacks can succeed. Write the placements and the follow-up moves. At movement, use the revealed stacks and legal orders, including converging attacks and holds.

   For each supply base or chokepoint that could be threatened during that horizon, record one row per movement in the phase notes. Show each rival's expected strength there, the largest force that rival can bring to bear in a legal line, and the friendly strength that can defend in time. Include units already there that can hold. Give zero when no force can arrive. Identify the origins and staging moves behind a decisive count. Mark the first move the link can fall, what it would strand, and the latest move on which we must start the defense.

   Carry surviving units, ownership and supply forward after every movement. Count placements once at the start of the round. A reserve two steps away can help on move two only if it starts moving on move one and survives the first step. Maxima for different targets or turns may use different orders. For a simultaneous cut, show one sequence that funds both attacks. Under fog or limited search, label assumptions, feasible counts and unverified upper bounds. If the planner stops short of round end, extend the decisive line with `simulate` or resolve it from the board. Refresh the remaining rows after each reveal.
3. **Try each cut alone, then in pairs.** Temporarily remove each marked territory, then each reachable pair, from the friendly graph and repeat the flood-fill. Count the targets taken, the **additional** territories stranded, and the armies on them. Test pairs even when neither single capture strands anything. Include losses on separate fronts when the rival can afford both. For an advance that needs several links, also test the first cheap block of its route home.
4. **Prove the damaging replies on the real board.** Work out the cheapest legal orders for both arms together, accounting for split stacks, converging arrivals, edge battles, the match's loss rate and supply after **each** movement. Spend each unit once. A raider can cut our supply even if it loses its own. With multiple rivals, test compatible orders and spend each rival's budget once. Keep the most damaging feasible attack on our supply as a named stress case alongside the primary forecast. A low estimated probability still warrants a test if the attack can eliminate us or strand a region. Only the primary forecast counts toward prediction accuracy.
5. **Compare an explicit defense with the proposed attack.** Test a garrison or reserve that can arrive in time, an independent route to a surviving base, or a withdrawal while the route is open. Run each serious candidate against the same supply attacks, then check the weakest link created by that candidate. Use the same friendly orders for enemy replies we cannot distinguish before submission. After each simulated movement, trace an unbroken chain of territories we own to a base we still own. A neutralized enemy connector alone cannot supply our armies.
6. **Choose the orders that keep us supplied.** Preserve the last base first. If a feasible defense keeps a significant region or field army supplied, choose it over a speculative enemy cutoff that exposes them. An attack earns defensive credit when the resolved board shows it prevents the cut or secures another route in time. If every tested defense fails, compare the bases, armies and land each can save, then use payout or final score to choose among comparable outcomes. Record the threatened link, the strongest legal reply tested, what stays supplied and any unavoidable loss in the phase intent. If no material cut is reachable, record that finding and proceed.

For example, a pocket has two routes to different friendly bases. Losing either entrance leaves the other route open. If both entrances can fall on the same movement, count every territory and army in the pocket, even when both entrances are empty.

## Plan a turn

`plan MATCH [--snapshot FILE] [--scenario FILE] [--player ID] [--loss-rate FRACTION] [--time-ms N] [--width N] [--depth N] [--show-line]`

The default searches up to three tactical phases, then checks the leading three plans and any other shortlisted, explicitly proposed placements through payout or game end against the same rival scenarios. Both stages share 1,500 ms (maximum 5,000). Width defaults to 4 (maximum 12). Explicit `--depth 1|2|3` skips the payout comparison. Forced empty orders return immediately.

Before shortlisting orders, the planner tests attacks on each player's bases through the remaining movements of the round. `baseThreats` lists reachable origins, approach territories and vulnerable supply links. It compares the same reserve at the base, along its approaches and within reach of a supply cut, keeping other commitments fixed. The attacker uses one budget and can change among shortest routes as garrisons change. Battles and supply resolve after each move. The forecast favors choices that expose fewer bases in these independent tests. With `--show-line`, `baseDefenseComparisons` records the rival defenses compared in the deeper search. Other routes, coalitions and orders can produce different results.

**Scenario inputs.** Encode agreements as protected destinations for each bound seat. The planner reads no chat. Optional rival styles are `balanced`, `guard`, `expand`, `concentrate` and `cut supply`. The first forecast per rival gives its expected orders. Add our alternatives as `candidates`. Use legal movement counts or a complete placement budget for each seat.

For the [truce partner check](diplomacy.md#forecast-a-truce-partner), replay a possible breach offline with `simulate` from the same snapshot as the honored deal. Keep our orders within our terms in both lines. Supply the partner's hypothetical orders directly in the replay. This tests the exposed border even when the live planner's `avoid` list rules out those destinations. Keep the live agreement, submitted orders and primary forecast intact during the comparison.

```json
{
  "avoid": [{"player":"5","territories":["Italy"],"throughRound":4}],
  "styles": {"1":"expand"},
  "forecasts": {"1":[{"label":"central push","orders":[["Chad","CAR",4]]}]},
  "candidates": [
    {"label":"hold","orders":[]},
    {"label":"retreat","orders":[["Nigeria","Gabon",2]]}
  ]
}
```

| Output | Interpretation |
| --- | --- |
| `recommended.orders`, `forecast`, `strongestTestedReply` | Our moves `[from,to,units]` or placements `[territory,units]`, rival plans, and the joint reply with the worst tested outcome for us. |
| `worstLine`, `search` | Follow-up orders, routes, bases, cut armies, territory and payouts by phase. Mid-round payouts are projections. Check depth, scenarios and timeout. Depth zero is a legal fallback. |
| `payoutCheck.scenarios` | Each entry identifies the opening orders for every rival. At placement, each supplied alternative runs with the other rivals on their primary orders. The planner also checks joint tactical threats and different deployment styles. At movement it tests up to three joint replies. Later moves depend on the resulting board. |
| `payoutCheck.comparisons` | Each completed candidate has its own orders, outcomes and worst-scenario index. Match an outcome to the same index in `payoutCheck.scenarios` to identify the rival orders. With `--show-line`, each outcome includes its exact replay. |
| `worstScenario`, `candidatesTested` (under `payoutCheck`) | Zero-based weakest scenario for the selected candidate and count of fully tested candidates. Until a candidate completes its scenario set, the tactical choice stands. |

**Replay.** With `--show-line`, save the top-level `replayLine` for tactics or a payout scenario's `replayLine` for the round. Run `simulate MATCH --snapshot FILE --line FILE` with a JSON array of consecutive phases, up to three tactical phases or through the current round. This line starts at reinforcement.

```json
[
  {"phase":"reinforcement","placements":{"1":[["A",2]],"2":[["C",3]]}},
  {"phase":"movement","orders":[["A","B",2]]}
]
```

Combine all seats' movement orders. Allocate every positive displayed placement budget and carry running round plunder into movement snapshots. Read per-phase ownership, cuts, player totals and the final board. Reports identify defended bases or links and moves escaping lost holdings. Destination counts include all surviving arrivals and defenders. Eliminated seats earn zero reinforcements and retain recorded plunder even when archived reveals temporarily show zero.

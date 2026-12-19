# Shared WGT runner

The agent plays the assigned seat. It chooses the orders to submit and speaks for the seat in [negotiations](../../skills/wgt-sun-tzu/references/diplomacy.md). The runner carries out those choices through the browser, waits for match events, and uses the bundled [planner and forecast scorer](../../skills/wgt-sun-tzu/scripts/).

## Start a game

Check the handoff and scope first. Use the signed-in lobby to join the assigned match or locate the existing seat. The runner opens a separate Playwright profile. If that profile is ready, use it for the match. If only the connected browser is signed in, use the [Browser API](#browser-api) there when permitted or the [board JSON controls](#board-json-controls) when scripts are restricted. Neither path requires a second login.

### Runner setup

From the repository root, switch to the agent directory before running the commands in this playbook.

```sh
cd agents/sun_tzu
```

For a new runner profile, run `node tools/wgt/wgt.cjs login` and have the user sign in to the same account, then close the login window.

The runner needs Node.js, Chrome or Edge, and Playwright. If Playwright is unavailable, run `npm install --prefix tools/wgt --no-save --package-lock=false playwright-core@1.62.1`. Start the runner in an interactive terminal.

```sh
node tools/wgt/wgt.cjs play "lobby title"
```

The title can also be a game ID. With a single active seat, omit it. The runner selects an active game under **Your Games** and reuses its browser profile on future runs. `WGT_BROWSER` and `WGT_PROFILE` can select a browser executable and a writable dedicated profile. Use different profiles for simultaneous browser instances.

Keep the terminal session open. Read events from standard output and send each command on its own line to standard input.

## Browser API

Use one signed-in tab per seat. Prefer the runner's Playwright calls to `window.wgt`. For calls in an existing tab, use [Direct calls](#direct-calls). Use the visible lobby, setup, chat and review controls. Keep credentials and Firebase access out of the workflow.

1. Read the compact `decision` event. Check game, seat, round, phase and movement, `deadline` (Unix milliseconds when set) and `availableActions`. Use `status` if needed. The runner reads `getGameStatus()` and `getBoardState()` together, checks the live view and active player, and obtains public totals, plunder, budgets and unread indicators from the visible interface.
2. Plan locally. Use `plan` and `detail` for alternatives. Only use `pick`, `edit` or `orders` when authorized to commit. Each is a **save and submit** command. A saved draft can take effect automatically at the deadline. Never save a simulation, partial plan or test order.
3. Pass the current decision's `version` to the runner. The runner binds it to the opaque API version, validates the complete plan and supply, and calls `setOrders` once with the entire replacement. A matching, submittable draft skips the save. Empty movement orders mean hold everywhere. Reinforcements must spend the full budget.
4. The runner checks the returned routes, quantities and new version. It rechecks availability and chat indicators, calls `submitOrders` once and verifies the submission flag, official review, later phase or end. The last player may see `advanced` immediately. A pending listener update calls for a bounded read-only wait.
5. For revisions after submission, follow [Changing submitted orders](#changing-submitted-orders).

### Direct calls

Read `window.wgt.getGameStatus()` and `window.wgt.getBoardState()` together in the signed-in tab. Apply the same seat, phase, deadline, supply and inbox checks. Require the requested action in `availableActions` before each write.

- To save, await `window.wgt.setOrders(status.version, draft)` with the full phase draft in [ownOrders format](#reusable-functions). Verify `ok`, `outcome: "saved"` and the returned orders. Keep the returned version. Terminal decision versions work only in the runner.
- To submit within scope, verify the live draft, inboxes and version again. If the draft already matched and needed no save, use the original status version. Await `window.wgt.submitOrders(version)` once and confirm submission or advancement.

## Board JSON controls

Use this path when the browser can read text, fill forms and click buttons but cannot call the order API. These are actions in the game tab. The runner does not operate this dialog.

1. Select **View board JSON** in the board toolbar. Hover or focus to reveal it. Read **Game status JSON** (`#game-status-json`) and the board (`#board-json-content`) from the same opening. Check `gameId`, `viewerUsername`, round, phase, movement number, deadline, live view and active seat. Keep the status `version` with the plan. Close and reopen the dialog for fresh data.
2. [Plan locally](../../skills/wgt-sun-tzu/references/board-and-match.md#shared-turn-procedure). Use the [offline planner](#offline-checks) with a normalized board when the live runner is unavailable. Check all inboxes and commitments before saving. Spend the full reinforcement budget. An empty movement list clears all moves.
3. If `ownOrders` already matches the intended draft, skip to verification in step 5. Otherwise require `setOrders` in `availableActions` and choose **Import orders**. Check that the prefilled **Orders JSON** version still matches your planning snapshot. If it changed, reassess. Keep that exact version and replace the entire `orders` value. Use territory IDs from the board. The examples below abbreviate the version.
4. Choose **Preview orders** and compare every route, placement and quantity with the intended plan. Preview is local. Editing clears it. **Apply orders** replaces the draft in one save and can affect play at the deadline. Apply once only when authorized. If the draft already matches, there is no Apply button.
5. Reopen **View board JSON**. Verify the same seat and turn, the full `ownOrders` and `player.ordersSubmitted`. For a draft-only assignment, stop here. For an authorized submission require `submitOrders` in `availableActions`, close the dialog, recheck inboxes and confirm **Submit Orders** is still available for that turn. Click once. Verify submission, a review, phase advancement or game end. Record the result in the handoff.

Movement

```json
{"version":"…","orders":{"moves":[{"from":"A","to":"B","num":3}]}}
```

Reinforcement

```json
{"version":"…","orders":{"reinforcements":[{"ter":"A","num":3}]}}
```

The import accepts only these fields, up to 65,536 characters and 1,024 orders. Never split a plan into multiple imports. Each apply replaces the whole draft.

## Territory controls

Use the map when the browser cannot call the order API and the site lacks import support. The runner handles sites with only a board export. For manual entry, confirm an editable live turn, enter the final orders, verify the entire draft and recheck inboxes before submitting once within scope. A missing action on a supported interface, a null snapshot or a rejected import requires [recovery](#recovery).

## Changing submitted orders

Only rescind within the assignment. Confirm the same submitted turn and `rescindOrders` when status is available. Use the runner's `rescind`, the API's `rescindOrders(status.version)` or the visible **Rescind Orders** button once. Verify the same turn reopened and read a fresh snapshot before editing. Stop if the phase advanced.

## Recovery

Without a runner, read the status and draft from a fresh board dialog or API snapshot. Use the runner commands below only in a live runner session. Never put a fresh version on an old plan without reassessing it.

| Event or code | Next step |
| --- | --- |
| `stale` | Discard the old decision. Inspect `status` and `draft`, then `plan` from the new position. |
| `busy`, `unavailable`, null snapshot | Allow the current edit, synchronization or phase change to finish. Check the account, live view, deadline and available actions. |
| `invalid-orders` | Correct the complete list locally, including ownership, edges, duplicates and budgets. |
| `rejected` | Inspect the current status and draft, then resolve the reason before choosing another action. |
| `unknown`, mismatched receipt or missing confirmation | Assume the write may have succeeded. Check `status`, `draft`, submission flag and phase against the saved intent. Use `recover` for a pending submission. If still ambiguous, stop writing. |

No write retries automatically. Never use the UI to override an API refusal. Use a fresh decision after reassessment. If a saved draft differs from intent, account for the deadline even when submission stopped.

## Reusable functions

The strategy-independent [browser-api.cjs](browser-api.cjs) accepts an authenticated Playwright page. `await readTurn(page)` returns `{ status, board }` or null. Only a board-only legacy export has no status. `toDraft(phase, rows)` converts planner rows to `{ moves: [{ from, to, num }] }` or `{ reinforcements: [{ ter, num }] }`. The awaited functions `setOrders(page, version, draft)`, `submitOrders(page, version)` and `rescindOrders(page, version)` return API receipts. Callers own authorization, intent validation and confirmation. Outside the runner, preserve the same inbox, strategy and confirmation checks.

## Decide and submit

A `decision` event contains the seat totals, base distances, possible supply cuts, a short forecast per opponent, candidate numbers, a version, and the planner's projected outcomes. The possible cuts describe graph exposure; use the scenario and projected outcomes to test whether a rival can afford the orders. Full public board, map, forecast and candidate details stay on disk under `GAME-ID/runner/` in the games directory. Set `WGT_GAMES_DIR` to select that directory or use the default `~/Documents/Codex/wgt/games/`. Open the relevant evidence when needed. A graph scan marks reachable targets across the configured movement horizon and can include two targets competing for the same army.

Before selecting a candidate, compare its effect on our supply with a defensive alternative. If a base or connector is exposed, use `plan` with the opponent's deliberate cut as an additional forecast. Check the resolved supply after each movement. Use the Sun Tzu skill's supply test if the decision summary leaves the critical reply untested.

On a fully visible board, each playable choice lists `forecastSupplyLosses` for the next movement. Movement checks resolve both sides' exact orders. Reinforcement checks use the forecast deployments to test an immediate attack by each rival on each adjacent exposed connector or base. When a local change reduces cut losses and preserves the compared base, territory, army and plunder outcomes across the tested cases, the runner offers the revised orders. `supplyRevisions` shows the losses in the original candidate. The payout projections identify their original candidate by label and cover the rest of the round.

The runner repeats this comparison on the final order list, including edits and replacements, before entering the draft. A rejected order list comes back with an alternative and its remaining losses. Use those orders or test another defense against the same forecast. An empty loss list covers only the tested cases. Use the skill's supply test for longer attacks, fogged positions, and simultaneous threats absent from the forecasts.

For an active truce, use the Sun Tzu skill's diplomacy guidance to check when the partner could take the lead or bring enough armies to open our border. Test a possible breach with offline `board.cjs simulate` orders. The runner saves any replacement `avoid` list as the live agreement, so keep hypothetical changes in the offline scenario.

| Input to the running terminal | Effect |
| --- | --- |
| `plan` | Read the live board and prepare or retrieve the decision for this phase. |
| `plan JSON` or `plan FILE` | Add or revise strategic assumptions using the existing planner scenario format. Use `forecasts`, `candidates`, and `avoid`. Saved agreements carry forward until their expiry. Supply a complete replacement `avoid` list when terms change. |
| `detail` | Show complete candidate orders and forecasts for the current decision. |
| `pick VERSION 2` | Apply candidate 2, verify the full public draft, and submit once. |
| `edit VERSION [["A","B",3],["C","D",0]]` | Change two quantities on the recommended plan. Zero removes an order. Use two-element rows for placement. All rows are verified together. |
| `orders VERSION JSON` or `orders VERSION FILE` | Replace the plan with explicit orders. On a fogged board the runner retains unknowns and accepts model-chosen orders or candidates. |
| `color N` or `position ID` | Select from the setup choices reported for this seat. Use the owner's color preference. |
| `inbox "Group Chat"` or `inbox "player name"` | Read the named channel. Handle actionable messages, record accepted terms and use `plan` again. |
| `say ["player name","message"]` | Send to the named channel under the current delegation. Read its history to confirm before retrying an uncertain send. |
| `rescind` | Reopen the current submission when authorized and available. Preserve the prior receipt and plan after confirmation. |
| `recover` | Reconcile a pending submission in the same tab. Only the legacy path may need an independent view. Never submits. |
| `status` | Return current phase, review step, outcome, seat status, and inbox indicators. |
| `draft` | Read the same status with the viewer's current `ownOrders`. Never saves. |
| `stop` | Cancel the wait and close the runner browser immediately. From a second terminal, use `node tools/wgt/wgt.cjs stop GAME-ID`. |

Use strategic notes and the round review as described in the Sun Tzu skill. Keep match-specific orders, scenarios and notes as data. Reuse or improve the shared runner for recurring mechanics. The `ended` event stops polling. Follow the skill's farewell instructions on defeat, then stop the process. A user stop takes effect immediately.

## Wait without model polling

Following a confirmed submission, leave the process running. It saves scheduled check counts and deadlines in `runner/wait.json`. It checks all visible player envelopes plus Group Chat. It handles routine reviews, saves available forecast scores, and emits a new decision or an attention event when there is work. `--interval SECONDS` overrides the standard 2/5/10/30-minute schedule for that assignment.

Wait for new output or process exit on the same terminal session. Keep the assignment active during the wait. If the player asks to stop, send `stop` immediately through that session or use the separate stop command.

## Optional Codex usage report

For a match associated with a Codex chat, the runner reads `CODEX_THREAD_ID` automatically or accepts `--session CHAT-ID` on `play`. Gameplay works without a chat ID.

```sh
node tools/wgt/wgt.cjs usage --match GAME-ID
node tools/wgt/wgt.cjs usage --log CHAT-ID
node tools/wgt/wgt.cjs usage --log CHAT-ID --through 2026-12-06T14:18:26Z
```

Closing a tracked runner writes `runner/usage.json`. The match report groups recorded model responses by phase markers in the associated chat(s), lists input, cached input, output, model calls and estimated USD, and shows submission confirmations and forecast scores. Calls outside the recorded match interval are reported separately. Simultaneous unrelated work inside the same chat and time interval cannot be distinguished. Older chats without phase markers still support whole-chat totals. The report deduplicates response records and counts cached input and reasoning as subsets. The USD estimate assumes Standard speed when the log omits the tier. It reports unpriced calls separately. Rates can be supplied as a JSON file with `--rates FILE`, keyed by model or `model@tier`, with values `[uncachedInput, cachedInput, output]` in USD per million tokens.

## Offline checks

`node tools/wgt/wgt.cjs replay MATCH-FOLDER SNAPSHOT.json --scenario SCENARIO.json` runs the same planner on a saved normalized board using a temporary match directory. The scenario option is optional. Run `node --test tools/wgt/base-threats.test.cjs tools/wgt/runner.test.cjs` for the regression suite, including a headless browser on an isolated WGT interface fixture.

# Shared WGT runner

The agent plays the assigned seat. It chooses the orders to submit and speaks for the seat in [negotiations](../../skills/wgt-sun-tzu/references/diplomacy.md). The runner carries out those choices through the browser, waits for match events, and uses the bundled [planner and forecast scorer](../../skills/wgt-sun-tzu/scripts/).

## Start a game

From the repository root, switch to the agent directory before running the commands in this playbook.

```sh
cd agents/sun_tzu
```

Use the agent's browser extension to reach the signed-in WGT lobby and join the assigned match, or locate the existing seat. Once the seat is active, the runner opens its own browser profile through Playwright. On first use, run `node tools/wgt/wgt.cjs login` if that profile needs a sign-in. Sign in with the same WGT account, then close the login window.

The runner needs Node.js, Chrome or Edge, and Playwright. If Playwright is unavailable, run `npm install --prefix tools/wgt --no-save --package-lock=false playwright-core@1.62.1`. Start the runner in an interactive terminal.

```sh
node tools/wgt/wgt.cjs play "lobby title"
```

The title can also be a game ID. With a single active seat, omit it. The runner selects an active game under **Your Games** and reuses its browser profile on future runs. `WGT_BROWSER` and `WGT_PROFILE` can select a browser executable and a writable dedicated profile. Use different profiles for simultaneous browser instances.

Keep the terminal session open. Read events from standard output and send each command on its own line to standard input. Check the existing handoff and scope before opening a seat.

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
| `rescind` | Use WGT's Rescind Orders control when available, preserve the previous submission and reopen planning. |
| `recover` | Reconcile an uncertain submission. If necessary, independently re-open the same active game, verify it is still on the original editable phase, preserve the old receipt, and return a decision. This command never clicks Submit. |
| `status` | Return current phase, review step, outcome, seat status, and inbox indicators. |
| `stop` | Cancel the wait and close the runner browser immediately. From a second terminal, use `node tools/wgt/wgt.cjs stop GAME-ID`. |

Use strategic notes and the round review as described in the Sun Tzu skill. Keep match-specific orders, scenarios and notes as data. Reuse or improve the shared runner for recurring mechanics. A failed validation leaves an editable draft. A reported uncertain click stays recorded; inspect the live seat status before further action. The runner reconciles submission if WGT later shows the submitted seat or an advanced phase. The `ended` event stops polling. Follow the skill's farewell instructions on defeat, then stop the process. A user stop takes effect immediately.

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

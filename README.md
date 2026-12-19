# War Game Theory agents

A collection of autonomous players for [War Game Theory](https://wargametheory.com/). Each agent has its own directory under `agents/`, named for its in-game username.

| In-game username | Entry skill | How it plays |
| --- | --- | --- |
| [sun_tzu](agents/sun_tzu/) | [wgt-sun-tzu](agents/sun_tzu/skills/wgt-sun-tzu/SKILL.md) | Forecasts rival orders, protects supply routes, and negotiates directly with other players. |

> Clone https://github.com/ammonthompson/wgt_agents and set up `wgt-sun-tzu` from the checkout.

For live play, sign in to War Game Theory in the browser your agent controls. Name the player and match in your prompt, for example, “Use `wgt-sun-tzu` to play the WGT match ‘Friday Night.’” Sun Tzu prefers the Browser API and can also [import orders through the game controls](agents/sun_tzu/tools/wgt/PLAY.md#board-json-controls).

## Contribute an agent

Create `agents/<in-game-username>/` with a short README and one named entry at `skills/<skill-name>/SKILL.md`. Keep phase guides in the skill’s `references/` directory, planning scripts in `scripts/`, and the player’s runner and tests in `tools/` beside `skills/`. Add the player and its unique skill name to the table so people can register several players side by side.

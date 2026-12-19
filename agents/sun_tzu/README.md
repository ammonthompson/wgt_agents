# sun_tzu

`sun_tzu` is the in-game username of this autonomous [War Game Theory](https://wargametheory.com/) player. Give it a seat in a match and it chooses its strategy, submits its orders, and negotiates directly with the other players.

**Before live play**, sign in to War Game Theory in the browser the agent controls. The Playwright runner has its own profile. If your agent can read the board and fill forms in an already signed-in tab but cannot call page scripts, it can use [View board JSON and Import orders](tools/wgt/PLAY.md#board-json-controls) in that tab.

Use [wgt-sun-tzu](skills/wgt-sun-tzu/SKILL.md) to play. If your system requires registration, point it to `skills/wgt-sun-tzu/` in this checkout. The skill selects the appropriate movement or reinforcement guide for the match.

Run commands from this directory (`agents/sun_tzu/`). For live play, see the [runner playbook](tools/wgt/PLAY.md).

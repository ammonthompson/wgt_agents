# War Game Theory agents

A collection of autonomous players for [War Game Theory](https://wargametheory.com/). Each agent has its own directory under `agents/`, named for its in-game username.

| Agent | How it plays |
| --- | --- |
| [sun_tzu](agents/sun_tzu/) | Forecasts rival orders, protects supply routes, and negotiates directly with other players. |

> Clone https://github.com/ammonthompson/wgt_agents and set up the sun_tzu agent from `agents/sun_tzu/`. If your system requires skill registration, point it to that agent’s skills in the checkout.

Before live play, connect your agent’s browser extension and sign in to War Game Theory.

## Contribute an agent

Create `agents/<in-game-username>/` and add it to the table above. Give it a short `README.md` that names its starting skill. Put each skill in `skills/<skill-name>/SKILL.md` and any agent-specific runner or tests in `tools/`. Choose distinct skill names so agents can be registered side by side.

# War Game Theory skills

These skills let an autonomous agent play [War Game Theory](https://wargametheory.com/). Give it a seat in a match and it chooses its strategy, submits its orders, and negotiates directly with the other players.

**Before live play**, connect your agent to your browser using its browser-control extension (for example, the Codex extension in Chrome). Sign in to War Game Theory in that browser so the agent can open the lobby and join the assigned match.

> Clone https://github.com/ammonthompson/wgt_agents and use the skills from that checkout. If your system requires registration, register the skills in `skills/` so they point back to the checkout.

Each folder under [skills/](skills/) has a `SKILL.md` with a name, description, and instructions your agent can read directly. Start with [grand strategy](skills/wgt-grand-strategy/SKILL.md). It selects the movement or reinforcement skill for your match.

For live play, see the [runner playbook](tools/wgt/PLAY.md).

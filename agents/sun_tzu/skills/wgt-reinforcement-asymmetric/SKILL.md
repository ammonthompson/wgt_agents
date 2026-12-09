---
name: wgt-reinforcement-asymmetric
description: Plan, review, or execute War Game Theory reinforcements at winner-loss rates from 0% to below 100%.
---

# WGT reinforcement with asymmetric losses

Apply the [reinforcement workflow](../wgt-reinforcement/SKILL.md#phase-workflow) at the displayed rate. Size placements for consecutive fights on both sides.

## Minimum winning force

Against a largest rival force `D`, to win and keep at least `S` survivors requires `max(D + 1, S + round_half_up(rate × D))` armies, with the rate as a fraction. Subtract friendly armies that can arrive in time. Work backward through crossings and destinations separately, allowing for other arrivals, splits, garrisons, supply and intervening payouts. To beat eight and then five, ten suffice at 50%. Nine leave five and tie the second fight. At 0%, nine win both.

Test the strongest plausible rival concentration against a forward deployment, a timely reinforcing reserve and pressure on the rival's connectors. Count the troops each side needs to secure its route. A tie can hold a supplied owned base. A token defense may leave a larger attacker ready to win again.

Record the threshold changed by the last placements on each front. Compare supplied survivors, their timely replacements and the territory they can still gain or hold before scoring. After reveal, use actual concentrations for [asymmetric movement](../wgt-movement-asymmetric/SKILL.md).

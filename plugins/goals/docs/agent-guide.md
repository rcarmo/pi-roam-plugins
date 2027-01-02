# Manage a bounded session goal

When someone explicitly wants work to continue across turns, agree on the objective, evidence of completion and limits. Use Plan alone for a checklist that needs no automatic follow-up.

## Check the current goal

Inspect `api("rcarmo__goals")` in Code Mode. Call `rcarmo__goals__goal__read({})` and review status, counters, budgets and linked Plan progress. There is one saved goal per session.

Confirm before replacing the objective or starting further turns. `rcarmo__goals__goal__set({ objective, maxTurns })` activates an eligible goal by default. Pass `activate: false` to save it paused. Consider `maxTokens` and `maxDurationMinutes` too. The agent can only tighten limits. Omitted or null budgets keep existing bounds. A model change can persist beyond the goal.

## Record progress and stop

- Use `rcarmo__goals__goal__checkpoint({ note, status })` with `active`, `blocked` or `complete`. Cite evidence. An adopted Plan can also finish the goal after Goals has seen unfinished work or confirmed there was no saved checklist. A finished checklist carried over from earlier work, or first seen finished after an unavailable read, does not complete the goal even if it is saved again.
- Three consecutive turns without progress can block a goal. Only a new high in completed Plan steps clears strikes during work. Checkpoint notes alone cannot do this.
- Only the session’s selected main conversation counts turns and receives automatic follow-ups. Other conversations still contribute tokens and can exhaust the budget at the end of a run without starting a turn. Limits apply between runs. `rcarmo__goals__goal__pause({})` and `rcarmo__goals__goal__stop({})` prevent follow-ups but leave queued or running work intact. Agent `goal__resume` retains strikes and counters.

People with session Send access use the Goals pane to raise or clear limits, reset counters or reactivate a terminal goal. Read access lets people follow progress.

## Portable skill

`skills/bounded-session-work/SKILL.md` explains when to use Goals, Plan or Scheduler, and how to avoid running the same work twice. Copy it into `.pi/skills/bounded-session-work/` in a project or `~/.config/pi/skills/bounded-session-work/` on the agent’s machine for automatic discovery. Enabling Goals does not install the skill.

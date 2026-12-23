# Goals

Gives a session a goal you accept, with criteria its agent cannot call met. The agent proposes an objective and 1 to 32 criteria, and you accept or decline the whole goal on a card. Accepting a new goal replaces the last one.

Each criterion says who decides it:

- **A command** runs in the agent's folder, and exit 0 meets it. The card shows the exact command before you accept.
- **Another model** reads the work against a rubric. It can read files and nothing else, and it must differ from the model the session works on, both when the goal is proposed and at each check. Agents cannot message or change a judge, and a judge cannot message them, also after Goals is disabled. Choose it under **Goals** in Settings.
- **You** mark it met or not.

The composer shows how many criteria are met. Its panel has each verdict with its evidence, and lets you mark yours, pause the goal or clear it. While a goal is active, the agent sees it with each request. A paused goal is neither shown to the agent nor checked, and pausing stops a check under way before its next criterion.

The agent asks for a check with `cairn__goals__tools__check`. The permissions plugin counts that as a command, because a check can run one. Subagents can read the goal, but not propose or check one.

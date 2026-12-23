# Budgets

Shows what a session has spent and stops its agents at a limit you set. The nearest budget applies: one on a project gives each session under it that much, and a session can have its own.

A budget has a dollar limit, a token limit or both. It covers the main agent and its subagents together. Dollars are at list price, so a plan you pay by the month is counted as if you paid per token. A model with no price adds tokens and no dollars.

At the limit, the agents' next tool calls wait and one question asks for more, in the conversation and in the Inbox. **Raise it** (to the amount shown) adds one more budget and the waiting calls run. If the budget changed while the question was open, the raise is worked out from the new one. A session keeps its process while a call waits here, so a new limit reaches the call at once. Archiving a session closes its question. Once the session is restored and opened, the waiting call fails and the next one asks again. **Stop here** ends the work there, and your next message asks again. A session can pass its limit by one answer per agent that was already writing. The limit is checked when an agent uses a tool, so a message answered with text alone still runs past it.

Add one with + New, on a project or in a session. Where a budget applies, the composer shows what the session spent against its limit, and you can change or remove the session's limit from there. Agents cannot change a budget, or remove one from their session.

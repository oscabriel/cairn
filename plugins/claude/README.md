# Claude

Claude models for a session's agents, answered by the `claude` program on the computer that runs Pi, under the login that program already has. The plugin never reads, copies or stores that login.

`claude` runs with none of its own tools: the agent keeps Pi's tools, permissions and transcript. Every session's worker keeps its own `claude` processes, at most four answering at once beside two short requests such as titles, and closes one that has been idle for ten minutes.

## Set it up

1. Run `claude auth login` on the computer that runs Pi.
2. In Pi, open Settings, then Model providers, and add Claude.
3. Pick a Claude model in a session.

The provider's settings show the plan, its usage windows and when they were last read. Everyone who may use a session under the place the provider sits in uses this login, so put it in a private place when others can reach your Pi. Only someone who may use This device can add it, since they could run `claude` there themselves.

Costs are list prices, so budgets and usage views can compare models. A plan is not billed by them.

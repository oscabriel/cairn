# Schedules

Sends a prompt on its own: every so many minutes, at a time on chosen days, or once. A schedule in a session messages that session. A schedule anywhere else, such as a project, starts a new session there for each run.

A time on chosen days keeps to the time zone it was made in, across clock changes. Each run is sent once, however often Pi restarts. When Pi was off:

- A time on chosen days, or a single time, runs late if Pi is back within ten minutes. After that it is recorded as missed.
- An interval sends one run for all the ones that passed.

An interval skips a run while its session is still working. A run goes out with the access of whoever saved the schedule last, checked again just before it is sent, so it fails once they may no longer change it, start a session there or write to that session, and says so. A run that has begun keeps its session and its words, even if the schedule is changed meanwhile. If Pi cannot tell within an hour whether a run was sent, it is recorded as failed and says it may have been sent. Turning a schedule off also drops a run that has not gone out yet. **Run now** sends one right away and leaves the times alone.

Agents can make, read and change schedules with the tools under `cairn__schedules__schedule`. Making or changing one counts as a command to the permissions plugin.

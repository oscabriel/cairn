# Permissions

Decides what a session's agents do on their own and what waits for a person's yes. Each place has one mode, and the nearest one applies: Pi's own starts at full access, a project can have another, and a session can change it from its composer.

| Mode | Reads | Edits | Commands, connected services and changes to Pi |
| --- | --- | --- | --- |
| Full access | run | run | run |
| Auto-accept edits | run | run | ask |
| Supervised | run | ask | ask |
| Read only | run | refused | refused |

A question shows the call as it will run, in the conversation and in the Inbox. "Allow for this session" lets that tool run without asking until the mode changes, and changing it back does not bring that back. If the mode changes before an allowed call has run, the yes covers that call only. Giving the session a mode of its own and removing it later does, since the mode above never changed. A call that asked and then changed, or whose session moved to another folder or machine, is refused, and a parked call survives a restart. A session keeps its process while a call waits here, so a new mode reaches the call at once.

The mode covers subagents and calls a script makes. A tool the plugin does not know counts as a command, except that Pi's own tools for reading settings count as reads. Until the mode is known, nothing but reading runs.

Modes are a check on an agent, not a sandbox. A command you allow can do whatever your account can, and an agent that may edit files can edit a file something else runs later. Agents cannot change the mode, or remove it from their session.

Disabling Permissions at a place means nothing there asks.

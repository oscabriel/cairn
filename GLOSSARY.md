# Cairn

Cairn is six plugins for Pi Roam and how one home server runs them. These words mean exactly this in code, UI, docs and conversation. Roam's own words (Pi, session, thing, kind, tick, worker, facet, place) are in `node_modules/@earendil-works/pi-roam/docs/names.md` and are used here as defined there.

## Places

**Cairn**: The plugins in `plugins/`, named `cairn.*`, and the Pi on the user's own machine that loads them. On `v1` the name means the older product with its own server and web app.

**Session**: Roam's conversation with an agent, in its own workspace with its own worker process. Cairn on `v1` called it a thread.

_Avoid_: thread

**Place**: Where a setting sits: Pi itself, a project or another workspace, or one session. A permission mode or a budget applies to everything under its place until a nearer one says otherwise.

**In effect**: The one thing of a kind that counts for a session: the nearest up its places.

_Avoid_: active, inherited

## Claude

**Bridge**: The Claude provider (`plugins/claude/bridge`), which serves a Claude subscription to Pi through the unmodified `claude` program.

_Avoid_: proxy

**Child**: A `claude` process the bridge spawns for one conversation. Children run in the session's real folder with every Claude Code tool, hook and setting turned off; the bridge's tools reach them through an in-process MCP server.

**Held query**: A child's open Claude query that the bridge keeps waiting across a tool call, so the tool result returns into the same query instead of a new turn. A held child with no provider call open dies after its held time to live (30 minutes), and its session resumes from the stamp at the next call.

_Avoid_: parked query

**Stamp**: The record on a Claude reply's final assistant message (`cairn.claude`) naming the Claude Code session that answered, so the next turn resumes it. Committed with the reply.

**Handoff**: The history the bridge sends a fresh Claude Code session when no stamp can be resumed (the history diverged, another provider answered, the model or folder changed): the session's active messages as a transcript ahead of the newest turn, the transcript within the handoff budget of 16,000 tokens, counted at four characters a token (`budgetedSeed`). The newest turn goes in whole beside it. The first request goes in first, then the tool results the session is waiting for, then the newest messages, then older tool results. Reasoning, images and the history's attachment text become short markers (an attachment's marker keeps its path). A message that does not fit is left out whole and named by its position in a closing line. A newest message over 100,000 tokens, above what one message's text and attachment text can reach, is refused before any child starts; when the newest turn is several messages over that limit, only the newest goes in as the turn and the earlier ones join the history, so a refused message never blocks the next. A compaction summary still reads the whole history.

**Claude slot**: One of the bridge's generation permits, four in each session's worker. A child holds one only while it generates, never across a tool call.

**One-shot**: A request to the bridge that joins no conversation, such as a compaction summary. It runs in its own child, keeps no session, serves no tools and takes a one-shot permit, not a Claude slot.

**Usage probe**: A `claude` process started with no prompt, to read the login and the plan windows. It costs nothing.

**Plan window**: One of the limits a Claude plan counts use against, such as five hours or a week, with how much is used and when it resets.

## Permissions

**Permission mode**: The rule for which of a session's tool calls run, ask or are refused. Full access, the default, asks for nothing. Auto-accept edits asks before commands, connected services and changes to Pi. Supervised asks before everything but reads. Read only refuses everything but reads and never asks. It covers the session's subagents and the calls a script makes.

_Avoid_: approval policy, trust level, plan mode

**Gate**: The check each tool call passes before it runs. It reads the mode at that moment and lets only reads through until it knows one.

**Approval**: A question that shows a person one exact call and waits for Allow or Decline. A call that changed after it was shown is refused.

**Allow for this session**: An answer that lets one tool run without asking until the session's mode changes.

_Avoid_: always allow

## Goals

**Goal**: An objective with 1 to 32 criteria that a session works toward once a person accepts it. A session has at most one.

**Criterion**: One thing that must hold for a goal to be met, and who decides it: a command, a model or a person.

**Verdict**: What was decided about a criterion, met or not, with its evidence.

**Judge**: The model that decides the criteria a model can. It is never the model the session works on.

**Outside judge**: Anything other than the model that did the work that decides whether the work is right: a test, a command, a model judge on another model, or the user.

_Avoid_: reviewer (alone), checker

## Budgets

**Budget**: A dollar limit, a token limit or both, for each session under its place.

**Line**: Where a session stops: its budget plus every raise it was given.

_Avoid_: cap, quota

**Spend**: What a session's main agent and subagents used, in tokens and at list price. Tokens with no price are counted and never priced.

**List price**: A model's published price per token. On a plan it is not a bill, and the figure says so.

_Avoid_: cost (for a plan's figure)

**Raise**: The question a session asks at its line. Accepting adds one more budget. Stopping ends the work there.

## Schedules

**Schedule**: A prompt with a timing. In a session, each run is a message to that session. Anywhere else, each run starts a new session there.

**Timing**: When a schedule runs: every so many minutes, at a time on chosen days in one time zone, or once.

**Run (of a schedule)**: One due time and what came of it: sent, skipped because the session was working, missed because Pi was off too long, or failed.

## Notifications

**Device**: A browser that turned notifications on. It belongs to one person and, where Roam keeps the sign-in, ends with it.

**Watching**: Having a session on screen. A person watching a session is not notified about it.

**Notice**: One notification about one session: it needs you, it finished or it failed. A later notice replaces an earlier one.

## This machine

**Executor**: The self-hosted service that holds MCP servers and third-party credentials. Roam reaches it as an MCP server.

_Avoid_: MCP gateway, tool server

**Stdio relay**: The supervised process on the home server that carries Cairn's stdio MCP servers to Executor over HTTP, one session's server process per call.

_Avoid_: bridge (that is the Claude provider), MCP gateway

**Check lock**: The lock that lets one `pnpm check` run at a time on a machine, across every checkout and worktree (`tools/check-lock.ts`, an `flock` on `~/.cache/heavy-check.lock`). A second check says it is waiting and starts when the first ends, and the kernel frees the lock however its holder ends. Without `flock` a check says so and runs unlocked.

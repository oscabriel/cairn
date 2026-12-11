# Cairn

One person's agent harness control plane, run from a brain at home. These words mean exactly this in code, UI, docs and conversation.

## Places

**Cairn**: The product: a brain on the user's own machine plus its clients, the web app (`apps/web`) and the `cairn` CLI (`apps/cli`).

**Brain**: The Cairn server process (`apps/server`) and the pi-durable harness inside it, one per data directory and named by the brain id in its `brain.json`. Every transcript, tool call, approval and workflow lives in the brain.

_Avoid_: backend, host (for the process)

**Arms**: The execution environment a conversation's tools run in. A thread's arms are the brain's host.

_Avoid_: sandbox, runner

**Project**: A git repo or folder on the brain's host. Every thread has exactly one. "No project" is a real, hidden scratch project.

_Avoid_: workspace, repo (for the Cairn concept)

**Scratch project**: The hidden project behind "no project": a fresh folder under Cairn's data directory, with no git repo, so its threads have no diffs. It can become a real project later. It has no project thread; each of its threads is a scratch thread.

**Owner**: The one login a brain admits in tailscale or proxy auth (`CAIRN_OWNER`), stored in `brain.json` by `cairn init --owner` and compared exactly.

**Owner component**: A headless `effect/ui` component mounted at the root for the page's whole life that shares state (`shares`) to descendants (`reads`): settings, push and attachments. _Avoid_: bare "owner" (that word is the admitted login).

**Live worktree**: `~/Developer/projects/cairn-live`, the detached checkout the home server's `cairn.service` (`ops/cairn/cairn.service`) runs from. Only `ops/cairn/deploy.sh` (`pnpm ship`) moves it, to a commit or to a snapshot of a checkout's working tree.

**Agent dir**: pi's own configuration folder (`~/.pi/agent`, or `PI_CODING_AGENT_DIR`): settings, skills, packages and `auth.json`. The brain reads it through pi's own classes and never writes it.

**Server settings**: The settings the brain owns and every device shares (the title model, the judge model, the last used model, the favorite models, whether Claude is offered through the bridge, the bridge's generation cap, the default budget and the standing allows), kept in the `Settings` aggregate in `domain.sqlite`.

**Rolling copy**: A store's daily backup: `domain.sqlite`, `workflows.sqlite` and `brain.sqlite` each keep their newest three copies under `<dataDir>/backups` (`<store>-daily-<time>.sqlite`), made while the brain runs when the newest on disk is a day old (`apps/server/src/ops/RollingBackup.ts`). The second copy folder (`CAIRN_BACKUP_COPY_DIR`, on another disk) gets each one too. _Avoid_: mirror (that is an escalated question's record), snapshot.

**Data directory**: A brain's folder (`CAIRN_DATA_DIR`; `~/.local/share/cairn` by default, `/data` in the container image), owner-only: `brain.json`, the three stores, the credential vault, `backups/`, `worktrees/`, `scratch/`, `attachments/` and `asset-signing.key`. `cairn init` creates it.

**Brain file**: `brain.json` in the data directory: the brain id and the settings `cairn init` stored (name, listen host and port, auth mode, public URL, owner and proxy settings). A `CAIRN_*` variable overrides its setting for one run, and `CAIRN_WEB_ROOT` always comes from the environment.

**Domain store**: `domain.sqlite`: the domain's events, aggregates and views (`packages/domain-sqlite`, `DomainSqlite.ts`). Every row the web app reads comes from it.

**Workflow store**: `workflows.sqlite`: the state of the durable workflow engine that runs the domain's sagas and policies (`SqliteWorkflowEngine.ts`).

**Brain store**: `brain.sqlite`: pi-durable's own storage of conversations, transcripts, tasks and documents (`packages/harness/src/pi/PiStorage.ts`).

**Credential vault**: `CredentialVault` (`packages/harness/src/vault/CredentialVault.ts`): the brain's secrets (provider keys, the Executor grant, peer brains' tokens and the push keys), encrypted with AES-256-GCM in `vault.enc` under the key in `vault.key`, both mode 600 in the data directory. Secrets never leave it for a client.

**Packaging**: `packaging/`: how anyone runs a brain of their own: a Dockerfile, a Compose file with Executor beside the brain, an environment template, and systemd and launchd templates of the shape `cairn server install` writes. It names no host, user or domain.

## Conversations

**Thread**: One conversation in the sidebar. Its arms are the project's checkout or its own git worktree on the brain's host.

**Project thread**: A folder project's one long-lived thread, the one the user talks to (the user, 2026-10-29), marked on the project row (`projectThreadId`). The first launch in a project makes it; it lives on, compacted as it grows. Every top-level thread in a project comes from the first launch or a refresh. Nothing replaces it unasked: the hero's Send and `chat.new` open it instead of starting a new one, and the brain refuses a launch that would replace it without naming it in `replaces`. Its role section tells it that it is the project thread and that it coordinates: it hands project work (research, code changes, debugging, reviews, long commands) to subagents it spawns itself, and does the work in the thread only when the user asks it to. It keeps its coding tools, to read a little before writing a brief and to check what comes back. When a subagent settles it checks the work against the brief, sends that subagent a follow-up when it falls short, and reports to the user what was found or changed, where, what was verified and what failed.

**Refresh**: Replacing a project thread with a new one, from the chat header's Refresh after its confirm: the launch names the thread it replaces (`replaces`), and makes the new thread, archives the old one and moves the mark in one commit, idempotent by its command id. The launch first stops the old thread's run, queue and working subagents, as an archive does; the old one becomes an earlier project thread. Unarchiving it is refused while another thread is the project thread, so its read-only bar offers Make this the project thread only while the project has none. Unarchiving the project thread when the project has none marks it again.

**Earlier project thread**: A project thread a refresh replaced: archived, out of the shell stream, and listed newest first under the sidebar's "Previous (n)" fold, read a page at a time from `shell.previousThreads`. It opens read only however its page is reached (the fold, Back, a reload, a link, answered by `shell.earlierThread` when the fold does not hold it): its transcript, its subagent rows and its work panel, with a bar in place of the composer that leads to the current project thread, and that offers Make this the project thread while the project has none. _Avoid_: the archive.

**Managed thread**: A thread whose lineage roots at a project thread (a subagent, spawned or started by Go on its brief, or a workflow node), listed under the project thread with its status word: the ones that ask the user first, then the other live ones, and the resting and failed ones folded under "Resting (n)", each group six rows then twelve more at a time; the open one always shows, under the fold's header while the fold is closed. It can be opened and used fully (read, message, steer, stop, answer), though the default flow goes through the project thread. A subagent can be archived, after a confirm, from its chat header's menu (Archive thread), which stops it first when it works, or from its parent's work panel while it rests; it then opens read only and leaves the sidebar's list, and nothing unarchives it. One managed by an earlier project thread leaves the sidebar's list and is reached from that thread's transcript and work panel.

**Scratch thread**: A thread in the scratch project, for a one-off question: it runs in a throwaway folder of its own under the data directory. It does its work itself, and may spawn a subagent for a piece better done apart. Clearing it stops its run and its subagents', deletes them from the shell and removes its folder; a boot repair removes any scratch folder whose thread is gone.

**Thread role**: What kind of thread a conversation is: `project`, `scratch`, `subagent`, `workflow_node` or `judge` (`ThreadRole`). It decides the thread's role section and which delegation tools its model is offered. It is derived, never stored on the thread (`threadRoleOf`): a thread with a lineage takes its relation to its parent, and one without is a scratch thread in the scratch project and a project thread anywhere else. The brain writes it into the conversation's `ThreadDoc`, with the peer brain that started the thread and the project's title, when it opens or rebinds the conversation, so the role holds across a refresh, a compaction and a model change.

**Role section**: The part of a thread's system prompt that tells its model what Cairn is and what its thread role asks of it, built only from the role, the origin and the project's title in its `ThreadDoc`, never from anything that changes between calls, so the prompt stays the same from call to call. A project thread's says it coordinates and hands work to subagents, how to write a brief, to end its turn rather than wait, to ask the user with `ask_user` when only the user can settle a choice, how to report a settlement, and to schedule later work with the schedule tools; a scratch thread's says to do the work itself, spawn only for work better done apart and ask with `ask_user`; a subagent's and a workflow node's say to do the work, ask with `ask_parent` and finish with `report`. The project, scratch and subagent sections say that a skill describing another product's delegation tools does not apply in Cairn.

**Turn**: One user message and everything the model did in answer to it, up to the next user message: its thoughts, tool calls and replies. A brain input starts a turn the same way. The transcript folds a settled turn's work behind one row.

**Fold**: The "Worked for <duration>" (or "You stopped after <duration>") row that stands in for a settled turn's intermediate work, leaving its final answer visible. The fold line counts the work it hides by kind, its fold tally: "Worked for 3m 41s · 4 edits · 9 reads · 2 commands · 2 agents"; only tool calls count.

**Trace bar**: The strip under a fold line that draws the fold's hidden tool calls in order, one segment per call, each as wide as the call ran. A call's kind is a depth of ink, not a hue: edits in the ink, commands and agents in the soft ink, the rest faint. It is left out when fewer than two calls have a known length. Decoration: the fold tally says the same in words.

_Avoid_: timeline (that is the transcript's list), flame chart

_Avoid_: session, chat

**Run**: One stretch of a thread's agent loop, from the input that starts it until the answer is final and nothing is queued for it; steers and follow-ups placed along the way join it. pi-durable shows it as `pi.live.run`; RunStarted and RunTerminal bracket it.

**Run banner**: The failed banner at the foot of a thread whose last run failed: its failure class's sentence (for a usage limit, "Usage limit reached. Retry after" the time the thread's provider's exhausted plan window resets, when the usage page knows it), then the provider's own words as the brain recorded them. Continue resumes the failed turn without new text, as a message `{ continue: true }`; the brain refuses it with `thread_busy` while the thread works, `nothing_to_continue` when its last run did not fail, and `thread_archived` on an archived thread, where the banner offers no Continue. A refused Continue's reason shows under the banner only while that run is the failed one. Dismiss hides the banner until a later run fails.

**Launch**: Creating a thread: its sidebar row appears at once (preparing), then the brain prepares its workspace, opens its conversation and sends its first message, each step recorded so a restart resumes it.

**Notice**: A display-only `cairn.notice` entry the brain writes into a thread's transcript about something that happened outside a run, such as why a launch failed after its conversation existed. It carries no model message, so the model never sees it.

**Temporary branch**: The `cairn/<8 hex>` branch (or `cairn-<8 hex>` when a plain `cairn` branch exists) a new worktree starts on, renamed from the first message by the title model.

**Title model**: The cheap model that names threads and branches, never the bridge; without one, a thread keeps its first line as its title and a branch takes a slug of the message.

**Subagent**: A thread another thread starts to do one piece of work, with its own conversation, model and coding tools, from a brief. A top-level thread (a project thread or a scratch thread) spawns one itself with `subagent_spawn`, with no Go, inside the brain's limits (`SpawnSubagent`): the parent has a working run and no stop requested, a subagent spawns none of its own (one level of nesting), a live slot is free (eight a brain by default, `Capacity`), and its permission mode is no wider than its parent's. A brief the user approves with Go starts one the same way. It runs on the model the spawn or brief names, else its parent's, else the last used model. Its parent owns it; it has no sidebar row of its own but shows under its parent, where it can be steered and stopped. It asks its parent with `ask_parent` and ends with a report, and each of its runs reaches the parent as a settlement note.

**Delegation tools**: The tools a thread delegates with and a child answers through, named once in `packages/domain/src/SubagentTools.ts`. A project or scratch thread is offered `subagent_spawn`, `subagent_send` (a follow-up or a steer to a child), `subagent_status`, `subagent_stop`, `subagent_reply` (an answer to a child's question), `models` and `ask_user` (a question to the user, as a request card with up to nine choices, whose run waits for the answer); a subagent or workflow node is offered `ask_parent` and `report`; a judge is offered none. The schedule tools (`SCHEDULE_TOOLS`, see Scheduled task) are named in the same file among the delegating tools, and only a project thread is offered them. A tool hidden from the model stays callable from code mode, so each one checks its caller's thread role itself and refuses with a plain message. `subagent_spawn` returns once the spawn commits, saying the subagent is starting: the parent ends its turn and hears from the child by note, never by waiting.

**Subagent row**: A spawned child's one line in its parent's transcript, placed after the step that spawned it, its state read from the child's own row through the one thread-state function and linking to the child's thread. Two or more children from one turn fold into a group with a tally in the state words ("3 subagents · 1 working · 2 settled").

**Way back**: The "Subagent of <parent>" link at the top of a child's transcript, back to the parent thread.

**Parent banner**: The line above a thread's composer while one of its subagents asks the user, in the rows' own words ("Subagent · Approval", "2 subagents · Waiting for Go"); it names each asking child and its Open opens the first. It hides while the thread asks the user itself.

**Work panel**: The panel a thread in a tree opens from its chat header: its parent chain, its children with their states (live ones with Stop, the word beside the composer's Stop glyph, whose first press asks "Stop?" in place since nothing undoes a stop, a question that lets go after five seconds or at any other press in the panel; resting ones under "Previous", folded, six then twelve more at a time; a resting subagent, failed and stopped ones included, offers Archive, which asks "Archive?" with Keep and Archive now, and an archived child stays listed with the word Archived), a subagent's own steps, and the thread's workflows from the steps panel's data, with Stop on the whole workflow while it may run nodes and on each live node of a running one. A column beside the chat column from 1,024 px, which leaves the chat in use; below, a modal sheet (a dialog).

**Subagent steps**: A child's steps in the work panel, read from its own row and records, never model text: "You said go", "Started" (in a worktree or the project's checkout), "Working on it", "Said what it did", each Done, Now, To do, Failed or Stopped. The header's button counts them ("2/4 steps").

**Goal chip**: The chat header's button on a goal thread, counting its criteria as the verdict writer left them ("2 of 4 met, 1 not met"; "2/4" on the phone). It opens the goal panel. The project thread's sidebar row carries the same tally ("2/4 met").

**Goal panel**: The panel the goal chip opens: the objective, the progress line, and each criterion with its state, the judge that decides it and the verdict's evidence. Only a criterion the user judges offers Met and Not met, which send `goal.mark`; the state changes only when the verdict writer records it. A column beside the chat column from 1,024 px, which leaves the chat in use; below, a modal sheet (a dialog).

**File link**: A path a reply or a sent message names (a message's file mentions among them), shown as a chip that opens it in the file preview panel: a Markdown link to a path (`file://`, `path:line`, `path:line:col` or `#L10`), or inline code that holds a slash or a line ("`src/a.ts:12`"). It shows the file's name, its parent folders when two links in the reply share a name, and its line; the full path is its title. It resolves against the thread's folder, and one that leaves the folder stays plain text. Code blocks and inline code spans are never read for links.

**Folder image**: A Markdown image in a reply, a sent message or a previewed Markdown file whose source is a path inside the thread's folder (`![Bed yields](out/chart.png)`, a path from the folder's root, or `file://`). It loads inline from a signed asset URL, showing a frame while the brain answers, and opens in the lightbox when pressed. When the path is missing, is not an image or does not load, it shows "Image unavailable" with its alt text and why. A path outside the folder shows its alt text, an image from the web stays a named link that is never loaded, and only a `data:` image is drawn from the reply itself.

**Thread link**: A link in a reply to a thread on this brain, shown as a chip that opens the thread in the app without a page load: a Markdown link to `cairn-thread://v1/<thread id>`, or to this brain's own thread address (`/b/<brain id>/t/<thread id>`, relative or absolute). The chip shows the thread's title, with its project's title as the chip's title; a thread the sidebar does not list shows a short id and "Thread not found". A link to a thread on another brain stays an ordinary web link. Code blocks and inline code spans are never read for links.

**Thread's folder**: The folder a thread's files are read from: its workspace path, or the project's root for a project checkout that names none. The brain reads, lists and searches only inside it, follows no link out of it and refuses special files.

**File preview panel**: The panel a file link opens beside the chat (a column from 1,024 px; below, a sheet), in place of the work or goal panel: the path as breadcrumbs, copy actions (path, full path, `path:line`, contents), a wrap toggle, and the file. Source shows highlighted with line numbers and scrolls to the asked line; Markdown and CSV or TSV show rendered or as source, a Markdown file's own links opening in the panel; an image opens in the lightbox; a PDF or an HTML page loads from a signed asset URL, the page in a sandbox that runs scripts but never as Cairn's origin; a folder lists its entries to walk. It shows the first 1 MiB of a text file and says when a path is binary, missing or outside the thread's folder. Escape or Close closes it.

**Asked its parent**: A subagent row's state while the child's question is with its parent's model, so the user is not asked yet and nothing above it lights. The child's own thread shows the question as a card headed Asked its parent, where the user may answer it at any time instead of waiting for the parent.

**Subagent anchor**: The background task a parent owns for each child. It owns the child's conversation, so the parent's run is never held open by its children.

**Brief task**: The domain policy (`BriefExpiry`) that expires a brief raised as an approval when nobody answers it within seven days; an answer first leaves it nothing to do. A spawned subagent raises no brief to expire.

**Start task**: The saga (`StartSubagent`, on the workflow store) that starts every subagent once its launch commits, spawned or Go'd: it checks the child's model, makes the child's workspace, opens its conversation, marks it launched and sends its brief as its first input, each step recorded so the child starts once however often the brain dies. A child whose model runs on a peer brain is started there with its brief. A stop or archive that lands first wins and frees the child's slot and workspace; a failure frees them and records a failed run, whose settlement tells the parent.

**Scheduled task**: A prompt the brain sends into a project's project thread on its own (`ScheduledTask`, read through `ScheduledTasksView`): every so many minutes (one at least), at a local time on chosen weekdays in the time zone it names, or once at a set time. Each occurrence arrives as a brain input that names the task ("Scheduled task <title>: <prompt>") under a request id made from the task and its slot, so it is sent once however often the brain restarts, and the project thread answers it on its own model and modes. A slot a stopped brain passed is sent when the brain is back, unless it was a daily or one-off slot more than ten minutes late, which the task records as missed; an interval task sends one occurrence for the slots an outage passed. An occurrence records how it went: sent, failed (the project has no project thread, the project thread is archived, or the harness refused it), skipped (a later slot follows and the last one sent still waits behind the run that was working when it went, so a one-off occurrence is never skipped), or missed. A task whose project is gone is deleted when it next falls due, so it fires no more. An edit that keeps the schedule keeps the next due time; turning a task off or deleting it takes its next occurrence away, and Run now sends one at once without moving the next. A project thread arranges later work for itself with the schedule tools: `schedule_task` (a title, a prompt and a schedule of every so many minutes, a local time on weekdays numbered 0 for Sunday to 6 for Saturday in a named IANA time zone, or once at a time with its UTC offset), `list_scheduled_tasks`, `update_scheduled_task` (change or pause), `delete_scheduled_task` and `run_scheduled_task_now`. They reach only its own project's tasks, the brain sends their commands as the system, each call under its own command id so a replayed call acts once, and the brain logs which thread created, changed, deleted or ran a task now, and which it refused (`scheduled_task.created`, `.updated`, `.deleted`, `.run_now`, `.refused`). A scratch thread is not offered them and is refused if it calls one, since the scratch project has no project thread to send into. _Avoid_: cron job, routine, automation.

**Tell task**: The parent's background task (`cairn.subagent-brief-tell`) that tells it of a Decline, a Send back, an expiry, or a Go whose child could not start.

**Tally**: A group of subagent rows' count of its children by state word, each read from the child's own row through the one thread-state function ("3 subagents · 1 working · 2 settled"), so a spawned child counts from its launch.

**Stop all**: A parent row's stop that also stops each working subagent, and theirs in turn (`thread.stop` with `subagents: stop`); a settled child with no run, and anything under it, is left as it is. It holds the parent's wakes until its next run, so a stopped child's result reaches it as a note and never wakes it, even when its last run had completed. The work panel offers it on the thread itself as Stop all whenever one of its subagents works, also after the thread has ended its turn, and as Stop this thread on a working thread with none. Archiving or deleting a thread makes this stop. A parent's `subagent_stop` stops one child and its own children; the child's record keeps who asked and the reason until its next run starts, and its settlement note carries both and never wakes the parent.

**Run mark**: A child run's mark in its parent's `cairn.subagents` document, `nudge` or `settled`, keyed by the run's identity (its answer, its first input, or the submission), so each child run settles once whichever reporter commits first.

**Child workspace**: The folder a subagent works in, chosen when it is spawned: the project's checkout by default, which suits read-only work and a single subagent making changes, or on request (`workspace: "worktree"`) its own git worktree and branch, which several subagents changing files at once need and which the parent merges once it accepts the work. The worktree starts from the checkout's current branch, or from its commit when the checkout is detached; a checkout with no commit yet cannot give one. Before the child's brief is sent, the new worktree is prepared: its submodules initialised and the project's worktree setup script run, and a failed preparation fails the launch. A worktree is planned in the domain store before git makes it, so a crash between the two is repaired at boot. Releasing it never deletes a worktree with uncommitted or unmerged work, nor one whose submodule holds a commit no remote branch has. Every commit a thread's `bash` makes carries a `Cairn-Thread: <thread id>` trailer.

_Avoid_: child agent, worker

**Worktree setup script**: The project's own `.cairn/worktree-setup`, read from the project's folder, which the brain runs in every new worktree after git makes it and its submodules are initialised, when the file is there and executable: run in the worktree, with `CAIRN_WORKTREE` and `CAIRN_PROJECT_ROOT` set, for at most ten minutes, a limit the submodule update has too, on its own. It runs whatever the launching thread's permission mode, with no approval asked, so a thread that may edit the project's files can change what it runs. It may run more than once for one worktree: a launch that resumes after a restart prepares the worktree again, so the script must be safe to repeat. An exit other than 0, a kill by a signal, or the time running out fails the launch; a script still running when its time is up is stopped, and killed a few seconds later if it ignores the stop, and any process it left running is stopped once it exits. The end of the script's output is in the brain's warning line for the failure (`worktree.prep_failed`); the settlement note the parent gets names only the failed launch.

**Lineage**: A subagent's place in the tree, on its row: its parent, its root, and how it relates to its parent (subagent, workflow node or judge), which is its thread role. Only a thread without one may spawn a subagent. A row with a lineage is hidden from the sidebar, which shows it under its nearest ancestor that has a row.

**Settlement**: A subagent's closed result for one run: completed, stopped or failed. It frees the child's slot and reaches the parent as a settlement note, which carries the child's title, the outcome (a failure with its class and the error's detail), the child's workspace (the project's checkout, or a worktree and its branch), and the child's report, or its last message when it made none, inline up to 16,000 characters and marked when cut, the rest read with `subagent_status`. When the child has a `done_when` command the note also carries the check: met or not met by that command, which Cairn ran in the child's workspace after a completed run, or not run and why. A launch that fails settles as a failed run, so the parent hears of it the same way. A child settles once each time its work ends, for the run that ends it: a run that hands the thread to another in the same commit (the next step after a tool round, or a follow-up already queued) settles nothing, and the later run settles for both. The note wakes the parent unless the hourly wake limit is reached or the parent cannot be woken (see wake).

**Report**: What a subagent or workflow node hands back when it finishes, through the `report` tool: a summary (up to 16,000 characters) of what it found or changed, where, what it verified and what is still open; a status (done, partial or blocked); and up to 32 artifacts (files, branches, commits). The settlement note carries the run's last report, or the child's last message when it called none.

**Note**: A `cairn.note` entry the brain writes for a thread's model about something that happened elsewhere, such as a child's settlement or question, or a workflow's budget notice. A note that does not wake is a passive write with model content that starts no run: an idle thread places it at once, a running one at its next boundary ahead of queued inputs, and a stop keeps it. A note that wakes is delivered as an input instead, unless it rides on a settlement wake already queued (see wake).

**Question note**: The note a parent gets when its child calls `ask_parent`: the child's title, its question and the choices it offers, with the approval the parent answers with `subagent_reply`. It wakes the parent, and when the parent cannot be woken the question goes to the user instead. The child's run waits until the parent or the user answers. A child's tool approvals go to the user, never to its parent.

**Wake**: A note delivered as an input rather than a passive write, so that the parent acts on it: it starts a run on an idle parent and follows the running one on a busy one. Settlement wakes that land close together are batched. A wake that finds another settlement wake still queued rides on it as a note with model content, placed at the parent's next boundary ahead of the queued wake, so the run that wake starts reads both: siblings that finish while the parent is busy cost it one run rather than one each. A wake that reaches a run only settlement wakes started, which has not answered yet, joins that run at its next boundary; when that run answers without another tool round, the wakes that joined it start the next run instead, so siblings that wake an idle parent together cost it at most two runs. A wake during a user's turn still waits for that turn to end, though the notes that ride on it enter the turn at its next boundary. When the parent reads a settled run's result with `subagent_status` (with the child's `thread_id` and its report) before that run's wake is placed, the wake is withdrawn and the note arrives as a passive note that says it was read. A parent cannot be woken while its wakes are held, it is archived, or its run stopped (Stop all included) or failed, and neither a child's usage-limit failure nor the settlement of a child the parent stopped with `subagent_stop` brings a wake; the note still arrives. At most 60 settlement wakes reach one parent in an hour (`MAX_AUTO_WAKES_PER_HOUR`): the count starts with the first wake and starts over an hour later, and past it a settlement arrives without a wake and says that wakes are paused.

**Brain input**: An input the brain writes into a thread on its own rather than the user: the brief that starts a child, a parent's follow-up or steer to its child (`subagent_send`), a workflow's message, a scheduled task's prompt. The user's own message is a `cairn.user` entry that names its sender (`data.from`); a brain input is a `pi.user` entry. The transcript draws it as a quiet line in the notice row's style, never as the user's message, without the instructions meant only for the model, and a turn it started offers no Retry.

_Avoid_: system message, user message (for these)

**Mirror**: The record that escalating a subagent's question places in its parent. An answer from either thread settles both, once.

**Goal**: A thread with stated criteria that owns the subagents working toward them. Still a thread: same transcript, sidebar row and composer. Its criteria are met only when an outside judge says so. The project thread is the natural goal thread and carries one goal at a time; a subagent's thread has none.

_Avoid_: task, epic, project (for the goal)

**Workflow**: A durable script that fans work out across subagents. Every node returns a typed result its script reads, and a writer is verified only where the script calls `verify`.

_Avoid_: pipeline, DAG, job

**Dispatch ledger**: A workflow's record of every node it dispatched: the brief that approved it, its model and its cost. A replay reads it, and the steps panel shows it.

**Node**: One `agent()` call of a workflow script, recorded as a row of the dispatch ledger: a child thread on the model its call names (none: the launching thread's), offered only `ask_parent` and `report` of the delegation tools, and with no sidebar row.

**Launch approval**: The brief a workflow's `workflow_plan` call raises: the dry run's plan (call sites, node count, estimate, budget) frozen with its envelope. Go approves the ledger row in the answering commit; Run on 1 first approves it to run with `pipeline()` taking one item, a separate run with nothing carried over; Send back returns it to its model with notes, and nothing runs; Decline ends it. The card reads numbers first (nodes, the estimate, whose unknown cost is never $0.00, the budget, what Go covers), then the model each call site runs on, then its arguments, folded. The budget is what the call asked (`max_usd`, `max_tokens`) over the default budget; the user may change it on the card (Change budget), and the change travels in the answer with Go or Run on 1 first, never in the frozen plan. A launch belongs to the run that proposed it: the model runs it with `codemode` in that same run, and if the run ends first the row is declined (`run-stopped`), so Go is never a standing grant. Two Goes on one script in one run are two launches.

_Avoid_: launch brief, plan approval

**Envelope**: What a workflow's launch approval grants its nodes: the script's hash, the models its nodes run on (and whether each may write), the permission modes, a node cap and a budget. It grants per model, to a node from any call site, not per call site. A node inside it gets its own brief, accepted with the envelope as decider in the commit that dispatches it; a node outside it (another model, a writer where the plan showed a reader, a wider mode, past the cap) raises its own brief card and waits for the user.

_Avoid_: grant (in prose), allowance

**Steps panel**: What a client shows of a thread's workflows, read from the dispatch ledger on the thread stream (`WorkflowSteps.ts`): each workflow's heading and node tally, its phases with their nodes, its totals and its log. A node's record is queued, running, held, unknown, done, failed, stopped or refused, which the work panel words from the state table (a running node reads "Working", as a working child does); a phase is pending with no nodes, running while one is live, else done. Phases only grow.

**Phase**: A named stage of a workflow, declared in its `meta` or reached at run time with `phase()`. The ledger lists phases append-only by title, and each node records the phase it ran in.

**Workflow gate**: The `beforeTool` hook that lets a workflow script run only against an approved ledger row of its exact hash, rewrites it behind the prelude, and marks the code mode call (`GATE_MEMO`), so the node tools refuse every other caller.

**Node watcher**: The background task that records a workflow node or script call that ended without settling: stopped, failed or finished. A node it records keeps a receipt of what its child used, so a stopped node's spend still counts.

**Node stop**: Stopping one node of a running workflow (`workflow.stopNode`): its task is aborted, the script sees `null` for it and goes on, and nothing reruns. Not offered as a restart; to run a node again, ask the thread. Stopping the whole workflow (`workflow.stop`) aborts its script call, or ends an approved one before it runs.

**Abort polling**: Every node tool ends its waits at a stop and checks for one between its steps, so a stop never waits on something deaf to it.

**Recipe**: A saved workflow script, named by its `meta.name`, built in or a project's own under `.cairn/workflows/`.

**Resume (a node)**: `agent(prompt, { resume: nodeId })`: a new node whose child is a fork of a settled node's child, so it continues with that node's whole context under its own receipt and result.

**Prelude**: The fixed JavaScript added to an approved workflow script that gives it `agent`, `parallel`, `pipeline`, `phase`, `log`, `budget`, `args`, `verify` and `approve` over the node tools. Its text is pinned by `PRELUDE_VERSION`.

**Dry run**: Running a workflow script in its own sandbox with stub nodes, to build its launch card: the call sites, the node count and the estimate.

**Call site**: One row of a launch card's table: a script `line:column` with its model, label, phase, schema name, whether it may write, and how many times it may run at most.

**Model spec**: What a `subagent_spawn` call, a brief, a workflow node, a recipe argument or a goal's model judge names to pick the model a child runs on: `provider/modelId`, with `:level` for a thinking level (`opencode-go/gpt-6-luna:high`). Naming none runs the child on its parent's model and level, else on the last used model. A named model is checked when the child is created (in the catalog, a usable credential, its provider neither failing nor past a spent plan window) and refused with the reason, never replaced. The `models` tool lists what a child can run on now, and a thread passes the exact spec it lists when the user names a model. A role name (`@worker`) is no model spec: the records that held one were migrated when roles were retired, and a new one is refused as not `provider/modelId`.

_Avoid_: role (that is a thread role), alias, binding

## Seams and services

**Harness seam**: The boundary between the domain and the agent loop: the ports in `packages/domain/src/Ports.ts` (`PiHarnessPort`, `WorkspacePort`, `DoneWhenPort` and the rest), which `packages/harness` and `apps/server/src/ports/` fill with pi-durable, git and the host. Tests fill them with fakes.

_Avoid_: provider adapter, harness (alone)

**Fake brain**: The in-memory brain the web app's tests talk to (`apps/web/test/FakeBrain.ts`): it answers the domain API and the transcript routes as a real brain would, so a test drives the views without a server.

**End-to-end suite**: The server tests that boot a real brain on a temporary data directory and drive it over HTTP and WebSockets (`apps/server/test/EndToEnd*.test.ts`, with `EndToEndKit.ts`).

**Test slack**: The factor every test deadline scales by (`CAIRN_TEST_SLACK`, at least 1): a half plus the one-minute load average per core, which `pnpm check` reads when it starts and `vitest.config.ts` reads again when the tests start, keeping the larger (a caller can name a value to raise it, not to lower it). It stretches every deadline a test sets for itself: `eventually`'s, Vitest's default test and hook limits, a test's own limit (`testLimit`), its `Effect.timeout` bounds and the budgets of polling loops of its own. `apps/server/test/TestKit.ts` holds `TEST_SLACK` and `testLimit`. So a quiet machine runs the tests' own numbers, and a busy one does not fail a test because it waited too little. It does not stretch a requirement a test measures (boot ready in under 3 s, a SIGTERM exit within 3 s, a cost ratio), which is the claim under test, not a deadline, and it is fixed when the tests start, so load that arrives later is not counted. _Avoid_: timeout multiplier.

**Bridge**: Cairn's Claude provider, which serves the Claude subscription to pi-durable through the unmodified `claude` binary.

_Avoid_: Claude provider, proxy

**Child**: A `claude` process the bridge spawns for one conversation. Children run in the thread's real folder with every Claude Code tool, hook and setting turned off; the bridge's tools reach them through an in-process MCP server.

**Held query**: A child's open Claude query that the bridge keeps waiting across a tool call, so the tool result returns into the same query instead of a new turn. A held child with no provider call open dies after its held time to live (30 minutes), and its session resumes from the stamp at the next call.

_Avoid_: parked query

**Stamp**: The record on a Claude reply's final assistant message (`cairn.claude`) naming the Claude Code session that answered, so the next turn resumes it. Committed with the reply, and never sent to clients.

**Handoff**: The history the bridge sends a fresh Claude Code session when no stamp can be resumed (the history diverged, another provider answered, the model or folder changed): the thread's active messages as a transcript ahead of the newest turn, the transcript within the handoff budget of 16,000 tokens, counted at four characters a token (`budgetedSeed`). The newest turn goes in whole beside it. The first request goes in first, then the tool results the session is waiting for, then the newest messages, then older tool results. Reasoning, images and the history's attachment text become short markers (an attachment's marker keeps its path). A message that does not fit is left out whole and named by its position in a closing line. A newest message over 100,000 tokens, above what one message's text and attachment text can reach, is refused before any child starts; when the newest turn is several messages over that limit, only the newest goes in as the turn and the earlier ones join the history, so a refused message never blocks the next. A compaction summary still reads the whole history.

**Claude slot**: One of the bridge's generation permits (four by default). A child holds one only while it generates, never across a tool call; a thread waiting for one shows "waiting for a Claude slot".

**Usage probe**: A Claude Code child the bridge starts with no prompt, to read the login and the plan windows. It costs nothing and runs at boot, when a client starts watching usage, every five minutes while usage is watched or Claude turns run, and once after a rejection.

**One-shot**: A request to the bridge that joins no conversation (compaction and other summaries, or a call without a session id). It runs in its own child, keeps no session and serves no tools. It takes a one-shot permit, not a Claude slot: at most two run at once, and never more than there are Claude slots.

_Avoid_: Claude seat, Claude lane

**Executor**: The self-hosted service beside the brain that holds every MCP server and third-party credential. Agents reach tools through it. `packaging/docker-compose.yml` runs it on the brain's private network.

**Executor grant**: Cairn's one OAuth grant to its Executor connection, kept in the credential vault and held by one brain at a time under a lock. When Executor refuses it, Cairn shows that Executor needs sign-in and pushes once.

**Boot sweep**: The boot repair that declines at Executor every Executor approval request the brain recorded and never finished before a restart, so a late accept can never run it.

_Avoid_: MCP gateway, tool server

**Stdio relay**: The supervised process on the home server that carries Cairn's stdio MCP servers to Executor over HTTP, one session's server process per call.

_Avoid_: bridge (that is the Claude provider), MCP gateway

**Extension (Cairn's)**: A pi-durable extension Cairn installs in the brain (coding tools, the HTML render tools, the delegation tools, the schedule tools, code mode, Executor's tools, the skills, context and Cairn sections, judge tools), in one fixed order: each carries its `ExtensionOrder` key (`packages/harness/src/pi/ExtensionOrder.ts`; `htmlRender` is `cairn.html-render`, right after the coding tools; `scheduleTools` is `cairn.schedule-tools`, right after the delegation tools), and `CairnExtensions.ts` lists them.

**Domain model**: `Cairn` (`packages/domain/src/Cairn.ts`), the one declaration of the product's state and rules, written with `@alchemy.run/domain`: its aggregates (project, thread, approval, workflow, goal, capacity, settings, provider account, device, peer brain), decisions, views, queries, policies and sagas. It imports no Node, SQLite, Pi or app code (coding standard S45). `CairnApi` (`CairnApi.ts`) is its RPC surface, served at `/api/domain`.

**Aggregate**: One consistency boundary of the domain model (`packages/domain/src/aggregates/`): its commands, the events they commit and the state folded from them. A **decision** commits across several aggregates at once (`decisions/`); a **view** is a read model folded from events (`views/`); a **policy** reacts to an event with a command (`policies/`); a **saga** is a durable, multi-step reaction that runs on the workflow store (`sagas/`).

_Avoid_: feature manifest (the server-side registry the domain model replaced), plugin, registry entry

**Port**: What the domain needs from the outside world, declared as a service in `packages/domain/src/Ports.ts` and filled by a live layer in `apps/server/src/ports/` or `packages/harness`: the workspace, the harness, done-when checks, peer delegation, push, provider accounts.

**Skill catalog**: The skills a thread can use, per working directory, as pi resolves them with the project trusted: the agent dir's `skills`, `~/.agents/skills`, the project's `.pi/skills`, each `.agents/skills` from the thread's folder up to the git root, and the skills of installed pi packages, with the `skills` entries of pi's `settings.json` (the agent dir's and the project's `.pi/settings.json`) switching skills on and off. The brain installs no package and runs no command to resolve them. A skill that only the user may invoke, or whose name, description or path the Claude bridge would refuse, is left out of the prompt.

**Command expansion**: What the harness does to a typed message that holds a slash command or a skill mention before the model sees it. By pi's rules, a message that starts with `/skill:name args` becomes pi's `<skill>` block holding the skill's text, followed by the args, for any skill in the skill catalog, whether or not the prompt lists it, and one that starts with `/name args` becomes the text of the prompt template of that name with its placeholders filled. Beyond pi, a `/skill:name` later in the message, or a skill mention (`$name` at a word boundary, ending at a space or the message's end), also brings that skill's block, placed ahead of the message, which stays as typed; each skill comes once, in the order the message names them. A `$` word that names no skill in the catalog (`$PATH`), a currency amount (`$100`, `$5k`, `$1e6`) and anything inside a code span, a code fence or math (`$x$`, `$$...$$`, `\(...\)`) stay as typed. A file mention is never expanded: the model reads its link and opens the path with its tools. Anything else is sent as typed. The entry keeps the typed text, and the transcript shows that in place of the expansion.

**Composer menu**: The list the composer opens above itself while the caret ends a word that starts with a trigger, over the hero's headline in the hero. `/` at the prompt's start lists every prompt template and skill of the thread's folder (the project's folder in the hero composer), and `/skill` later in the prompt lists the skills alone; a word with a second slash (`/tmp/build.sh`) is a path and opens nothing. `$` lists the skills and puts in a skill mention, `$name`; a currency amount (`$100`, `$5k`) opens nothing, and neither `$` nor `@` opens inside code or math. `@` searches the files and folders of the thread's folder (the project's folder in the hero) as the word grows, each row a file or folder mark, the name and its parent path, with "Searching files…" while a search runs and a line saying so when nothing matches; it puts in a file mention, a Markdown link from the name to the path inside the folder (`[plan.md](docs/plan.md)`, a folder's path ending in `/`, and `./` leading a path a file link would not read otherwise, such as `./.gitignore`), which shows as a file link chip in the sent message. A search answer for an earlier word is never put in. Typing narrows the list, the arrow keys move the highlight, Enter, Tab or a click puts the pick in followed by a space and returns the caret to the box, and Escape closes the menu for that word until it changes. _Avoid_: slash menu.

**Prompt template**: A Markdown file that pi turns into a `/name` command named after the file: those in the agent dir's `prompts`, the project's `.pi/prompts` and installed pi packages, with the `prompts` entries of pi's `settings.json` applied. Its `$1`, `$@`, `$ARGUMENTS`, `${1:-default}` and `${@:2}` placeholders are filled from the typed arguments.

**Context sections**: The parts of the system prompt the brain builds from the files pi reads, named and ordered as pi does: the untagged preamble (`SYSTEM.md`), `addendum` (`APPEND_SYSTEM.md`), `project_context` (the `AGENTS.md` files), `skills` (the skill catalog) and `cwd` (the thread's folder). `SYSTEM.md` and `APPEND_SYSTEM.md` each come from the thread folder's `.pi` when it holds one, else from the agent dir. The instruction files are one from the agent dir and one from each folder between the filesystem root and the thread's folder, outermost first; in a folder the first of `AGENTS.override.md`, `AGENTS.md` and `CLAUDE.md` is the one read. A file the Claude bridge would refuse, an empty one or one over 64,000 characters is left out and logged. The files are read once per run. On the Claude bridge the preamble follows Claude Code's own prompt and does not replace it. Cairn adds its own role section to these.

_Avoid_: plugin

**Guard**: The brain's check on every request and socket before routing (`apps/server/src/routes/Guard.ts`): an allowed host, an allowed origin (`CAIRN_PUBLIC_URL`'s and `CAIRN_ALLOWED_ORIGINS`), then the auth gate's actor.

**Auth gate**: `AuthGate` (`apps/server/src/auth/AuthGate.ts`): admits a request as an actor (a paired device, a peer brain or the system) under the brain's auth mode, and issues pairing codes and WebSocket tickets.

**Auth mode**: How a brain admits requests (`CAIRN_AUTH_MODE`): `token` (a device's bearer token from pairing), `proxy` (a trusted proxy's identity header, from listed proxy addresses), `tailscale` (Tailscale Serve's `Tailscale-User-Login` header, loopback bind only) or `local` (every request, loopback only). The default is local on loopback and token elsewhere.

**Pairing**: A device trading a six-character pairing code, good for five minutes, for its own bearer token, recorded as a `Device` aggregate. The first code comes only from the brain's own machine over loopback (`cairn pair --uri`, a `cairn://pair` link); after that a paired device issues them.

**Peer brain**: Another brain this one has linked (`PeerBrain` aggregate), with its capabilities and health. A thread may delegate work to it, and it calls back as a `PeerBrain` actor.

**Boot seed**: What the brain writes into the domain store at boot before it accepts requests (`apps/server/src/model/BootSeed.ts`): the scratch project and the settings the brain file and environment carry.

**Stop hook**: The step that runs when a thread is stopped, whoever stopped it (`BridgeStopHook`, fired through the domain's `BridgeStopPort`): the bridge's explicit abort of a held child.

**Turn content stage**: One step that turns a user turn into model content and its `cairn.user` entry, in a fixed order.

**Commit feed**: The brain fiber (`CommitFeed`, `apps/server/src/rim/CommitFeedRim.ts`) that reads every pi-durable commit and records what the domain must know of it (a run started or settled, the run that took the thread over in the commit that ended it, its failure class and the provider's words, cut to 500 characters with key-shaped strings redacted, its spend receipt) as commands in the domain store, each under a command id derived from the commit, so a replayed commit lands once.

**Boot reconcile**: The commit feed's pass at boot that compares every thread the domain shows as running with what pi-durable holds and settles the ones whose run ended while the brain was down, and records a run that a later live run took over as handed on rather than ended, so a crash cannot leave a row wrong. _Avoid_: replay.

**Close hook**: A step SIGTERM runs after every socket has closed and before the stores close, in a fixed order, the brain's own last, each with its own timeout.

**Command receipt**: The domain store's record of a command id's first answer (the sequence it committed at, or its rejection), so a resent command lands once.

**Stored shape**: The shape a pi-durable document or a domain store row is kept in. A change to a document's shape bumps its `version` with a `migrate` that rewrites the old shape when the store hands the document out; a change to a row's JSON gets a numbered migration; a reader that still tolerates an old shape is a shim, and carries the date after which it goes. _Avoid_: legacy reader, compat.

**Events log**: The brain's structured JSON log lines (Effect's `Logger.formatJson`). Each line carries an event name (the `event` annotation), for example `listening` with the bound port.

## Streams and the client

**Window**: The newest part of a long thread that a transcript stream subscription starts with (at most 10 user turns, 75 entries, 1 MiB). `entriesOffset` counts the active entries before it, and `GET /api/threads/:id/history` pages them in.

**Brain catalog**: The web app's list of the brains this browser knows (`apps/web/src/domain/BrainCatalog.ts`): each brain's id, name, URL, device id and auth mode, with the active one, saved in localStorage under `cairn:brains:v1`, and each device token under `cairn:brain-tokens:v1`. A `cairn://pair` link adds a brain to it.

**Connection supervisor**: The web app's service that keeps one live connection per catalogued brain (`apps/web/src/queries/ConnectionSupervisor.ts`): it checks each brain's health every 20 seconds, reconnects with a backoff from one to thirty seconds, and runs a request against a brain only while it is live. When the device reports that it lost its network, a live brain is asked once and is parked Offline only if it does not answer; while the device reports no network, a brain that is not live is held Offline without being asked anything. It says so in words apart from a brain that does not answer, and connects the moment the network returns; a brain on loopback, and a Reconnect the user presses, are tried anyway. However long a brain stays away, its services stay mounted and the shell stays on screen, Reconnecting meanwhile: when the same brain answers again on the same address and token it goes live on them. A view's live read that dials while the brain is away is held until then, and a view or thread that could not be read meanwhile, or whose live read gave up, is read again once the brain answers. Only a refused device, a brain that answers as another, or a new address or token mounts fresh services.

**Heartbeat**: The transcript socket's sign of life, and the terminal socket's. The brain sends one every 15 seconds and answers any frame the browser sends on the transcript socket with one, and a `Ping` on the terminal socket. The browser dials a transcript socket again once it has carried no frame for 35 seconds, and on a wake (the window gains focus, the page becomes visible or the network returns) it sends a probe: a socket still silent 2.5 seconds later while the brain answers `whoami` is replaced at once.

**Live catch-up**: What a transcript socket sends a client that opens a thread, or dials again, while a reply streams: the snapshot first, then the whole text and thinking of the reply so far as its first live deltas, so the client draws the full reply rather than only what streams after it joined. While pi-durable waits to retry a failed model request, the socket also sends the retry (the next attempt, how many there are in all, and the wait) and its end when the next attempt starts, and the working row reads "Retrying, attempt 2 of 4". A web build that does not know a live delta ignores it.

**Context meter**: The chat header's small bar for how full the open thread's context window is ("41% of 200k"; "41%" on the phone), with the exact tokens and where automatic compaction starts in its title, in the waiting tone from 80% and the failed tone from 90%. The brain measures it, not the client: the input, cache and output tokens of the thread's last measured response since its context last started, against the conversation's model's window, and streams it on the transcript socket when a client joins and after each response. Hidden until a response has been measured against a known window, and again after a compaction or reset until the next response.

**Terminal**: A shell the brain runs for a thread on its host, in the thread's folder and as the brain's user (`apps/server/src/terminal/`). A paired device opens it over the terminal socket, `/api/threads/<id>/terminals/<n>` with `n` from 1 to 8, with the same ticket and thread check as the transcript socket; a peer brain may not open one, and a terminal is reached only through its own thread's path. It keeps running while no socket is attached, and a socket that comes back first gets the last 512 Ki characters it printed. The browser acknowledges the output characters it has drawn, and the brain closes a socket more than 4 Mi characters behind with 4408 (`lagging`), so it dials again for the scrollback. It ends when its shell exits, when its thread is archived, after 30 minutes with no socket attached, or when the brain stops. The brain logs only that a terminal opened, was refused, resized, exited or closed, with ids, sizes and the reason, never what was typed or printed. _Avoid_: console, PTY (for the Cairn concept).

**Domain UI**: `CairnUi`, the web app's binding of the domain API to `effect/ui` queries and commands (`DomainEffectUI.make(CairnApi)` in `apps/web/src/queries/CairnUi.ts`), carrying the device's bearer token on every command.

**Client settings**: The settings that belong to one device (send mode, follow-up behaviour, timestamp format, confirm delete, composer collapse, theme, font sizes, chat width, Sounds, diff layout, and the thinking level last picked for each model, up to 64 models), saved in localStorage under `cairn:client-settings:v1`. The send mode is Enter, Cmd or Ctrl+Enter once a message has more than one line, or Cmd or Ctrl+Enter always; while a phone's software keyboard is open Return always breaks the line and only the send button sends. The follow-up behaviour says what a running thread's default send does, queue or steer, and makes that the primary button, beside Stop; the other takes Cmd or Ctrl with the send key. Composer collapse, Open or One line when idle, collapses an open thread's composer to one line while it is not in use. Server settings are the ones the brain keeps for every device. A setting whose feature has no surface is hidden while that is so and keeps its stored value: confirm delete and diff layout.

**Kit (view)**: The view helpers in `apps/web/src/kit/` (badge, banner, button, card, chip, field, icons, menu, sheet, tone) drawn with design tokens only. A view builds on the kit rather than raw classes, and every helper is drawn by a live view. _Avoid_: primitive, `ui/` (the kit's old name and folder).

**Design token**: A named value in `apps/web/src/tokens.css` (a surface, ink, stroke, selection ladder step, accent, status tone, radius, space, type step, duration, layer or shadow) that the views use in place of any literal colour or palette utility, in dark and light. _Avoid_: token alone where Spend's model tokens could be meant; say design token or the token's name.

**Look**: The set of design token values the views draw with: one look, in dark and light in `tokens.css`; there is no look switch, and the tokens are scoped to the frame's `data-ui` attribute. The look uses an Inset tonal surface ladder (outer frame, sidebar, elevated rounded canvas, raised composer, floating overlay) with gentle shadows and quiet hairlines, Geist Sans and Geist Mono, Phosphor icons, provider marks, and the status tones as the semantic hue. _Avoid_: theme (that is dark or light), skin.

**Sheet (view)**: The kit helper every overlay is drawn on (`apps/web/src/kit/Sheet.ts`): a bottom sheet on a phone; wider, a side panel, a dialog card or a thread's card. Over the page it is a modal dialog: focus moves in and back to what held it, Tab stays inside, Escape, the scrim and Close close it, and the page behind is inert and does not scroll. The work and goal panels are its parts as a column beside the chat from 1,024 px. The phone's sidebar drawer (the shell's projects and threads, from the start edge over a scrim) is not drawn on it.

**Pages (view)**: The full-page views outside a thread (`apps/web/src/pages/`): the usage page, the scheduled page and settings. A feature's own views live under `apps/web/src/features/` (brains, onboarding, projects, providers, the shell, the thread).

**Shell (view)**: The views' frame around the page (`apps/web/src/features/shell`): the project rail and the selected project's list at the left (a sheet on a phone), the chat header and the hold banner. The list shows the project's project thread on top and under it the threads it manages, newest first, each with its status mark from the one thread-state function, then its earlier project threads folded under "Previous (n)"; there are no groups and no inbox. A search button at the list's head opens the command palette, and on a phone closes the list's sheet as it does. The project's name heads the list with its menu (Rename project, Remove project, which confirms first), and the chat header has the open thread's menu (Rename thread, and Archive thread on a subagent) on every thread but the project thread, whose header and row name its project. Its foot holds Scheduled, Usage and Settings, with no meters. It owns the page's clock, the visits, the page's attention signals and the keys. The signals: the tab title names the open thread and its project, or the project alone for a project thread ("Seedlings · Garden · Cairn", "Settings · Cairn"), with the Needs you count in front while it is above zero ("(2) Garden · Cairn"); the favicon draws that count on Cairn's icon, and the installed app's badge shows it, both set by the page on every change so they drop as soon as a request is answered, not at the next push; a thread opened in a visible tab closes this device's notifications tagged with its root; and the chime, a short tone this browser plays when a thread the user talks to finishes its run or a request reaches the user, while no visible Cairn tab on this device shows that thread or its root, each event judged on its own (tabs share which brain and thread they show over a BroadcastChannel and count only tabs on their own brain; a hidden tab leaves the chime to a visible one on the same brain with Sounds on, a tab that leaves the shell withdraws, a subagent's finish is not chimed and a root's finish folds into its own ask, and a chime within 1.5 seconds of the last one is skipped). The chime is off until Settings, This browser, Sounds turns it on, and a browser lets it play only after a click or key press on the page. The keys: Previous and Next thread on Cmd or Ctrl+Shift+[ and ] (over the rows the list always draws: the project thread, then the managed threads not folded under "Resting (n)", in the list's order, wrapping at the ends), Cmd or Ctrl+1 to 9 for the thread in that row, the scratch thread's Cmd+J or Ctrl+J, and the command palette's Cmd+K or Ctrl+K; the composer adds Cmd or Ctrl+Shift+M, E and A for its model, thinking and permission pickers, and Cmd or Ctrl+Shift+Up or Down switches provider inside the model picker. None of them fires while a dialog is open, except that Cmd+J or Ctrl+J hides the scratch thread from its own sheet and Cmd+K or Ctrl+K closes the command palette. Settings' Keyboard section lists the thread, scratch, palette and picker keys from the table the handlers read, and Escape closes what is open.

**Project rail**: The shell's column of project bubbles: one squircle with a low corner radius per folder project, filled edge to edge by the project's favicon (found in the project's root as t3code finds it, served at `/api/projects/<id>/favicon`) or showing its first letter, with a mark when a thread in the project needs the user or is working. A bubble opens its project's project thread, or, when it has none, a new draft in that project whose first message starts it. Below the last bubble, a + bubble of the same shape opens the add-project picker (a sheet on a phone, a dialog on a desktop): a folder on the brain's host, browsed to or typed, becomes a project the rail selects, and a folder that is already a project selects that project. The picker can also make that folder first, inside a folder on the brain's host that the user picks: it clones a GitHub repo there with the brain's own git, or starts a new git repo there with one empty first commit. On the hero and a draft's page the rail and the list show the draft's project, the one the hero names, whether the picker chose it or it is the hero's default. _Avoid_: inbox.

**Command palette**: The search over the shell that Cmd+K or Ctrl+K opens and closes, or the search button at the head of the thread list (`apps/web/src/features/palette/`): a dialog on the sheet, its field on top and one list under it. Typing finds threads in every folder project of the brain by title, project and kind (each project thread, the threads it manages with their status words, other top-level threads, and the open project's first page of earlier project threads), and the actions: Find in this thread and Copy link to this thread while a thread shows, Show the scratch thread, Add a project, Switch to the dark or light theme, Open settings, Open usage, and Switch to each other brain. Unsearched, it lists the open project's threads first, at most eight threads, then every action. The arrow keys move the highlight, Enter or a press runs it, and Escape closes it and gives focus back. Opening a thread or a page closes it; Find in this thread closes it and then presses the thread's own find key; a copy or a theme the browser refuses says so in the palette. _Avoid_: quick open, command bar.

**Scratch overlay**: The floating panel over any page that holds the scratch thread, a dialog on the sheet: Cmd+J or Ctrl+J shows and hides it without losing it (a header button on a phone, Escape or Hide on any), and shown, it takes the keyboard. At its foot is the composer itself, which serves the overlay while it shows (its model, attachments, queue or steer and Stop), with a draft of its own; its first message launches the scratch thread there, always with full access, since nothing in the overlay answers an approval (its mode shows but cannot be picked), and Clear deletes the thread and its folder.

**Scheduled page**: `/scheduled`, opened from the shell's foot (`apps/web/src/pages/ScheduledPage.ts`): every scheduled task of the brain, the user's and those a project thread made, each with its project, its schedule in words (weekdays by name, a daily task's time in its own time zone), its next run, its last run and how it went (a failure with its reason), and how many it has sent. New task and Edit open one form (title, project, prompt, and every so many minutes, a time on chosen days, or once), whose times are read in the browser's time zone, except that a daily task keeps the zone it was made in while it stays daily; an edit that leaves the schedule alone sends it unchanged, so the next due time stays. Each task has its on switch, Run now, and Delete, which asks first.

**Usage page**: `/usage`, opened from the shell's foot (`apps/web/src/pages/UsagePage.ts`): the spend ledger with each figure's basis, the model plans' windows (an unknown share reads Unknown, never zero) and the budgets. The default budget changes there, and each thread with spend recorded takes a budget of its own from its row (Set budget).

**Measured list**: The transcript's own scroll list (`timeline/list`). A row counts in the scroll range only once it has been measured (history it never drew is measured off-screen first), parked rows keep frozen heights, the first visible row keeps its offset through any change above it, and a glyph bookmark keeps the reader's place through width changes. _Avoid_: virtual list (that was `@foldkit/ui`'s, which estimated heights).

**Hold**: What keeps an open thread from moving on without the user: a turn waiting for a Claude slot, or a plan's spent usage limit (Limited): a Claude plan window or OpenCode Go's.

**Projection**: The client's view of a thread: pi-durable's conversation with brain-only documents and Claude stamps removed, image data replaced by references and long strings cut.

**Draft**: A message not yet sent, kept in the browser per thread (or per new-thread draft, under the hero's scope) so typing never waits on the network: its text, the refs of its attachments that finished uploading, the names of the ones still uploading with the tab that uploads them, and when it was saved. A restored draft asks the brain about each attachment and drops the ones it no longer holds, and shows each upload a reload of that same tab cut off as a file to attach again (another tab never shows it); removing an attachment or clearing the draft discards it on the brain. Tabs open on one thread share its draft: a composer takes the newer draft another tab saved while its box is not focused, or is focused but unchanged since it loaded, and never while it holds a send that failed, so typing is never overwritten. Taking it keeps the attachments both drafts hold and asks the brain only about the new ones.

**Composer**: Where the user writes a turn: one box of two lines. The prompt line holds the editor (with its composer menu for `/`, `$` and `@`), the paperclip and send; the status line under it names what the turn runs on and where, in the code face: the model tag with its provider's mark, the mode, the checkout and the branch. Docked under an open thread, inside the hero for a draft, or at the scratch overlay's foot while that shows; there is one, wherever it is drawn. Its footer follows the composer's own width: where the model pill and the mode do not fit beside the paperclip, the stash and the send buttons, they fold into More with the checkout name, and More lists the model (a pick opens the model picker), the modes and the checkout, and Cmd or Ctrl+Shift+A then opens it. With composer collapse on, an open thread's composer (never the hero's) rests as one line, the draft's first line (with how many lines follow and how many files it holds) or the placeholder, beside the send buttons. It opens when the box takes focus, by a tap or a click on that line or from the keyboard, or for the model picker's key, and rests again after a press or focus lands outside it, once its box has lost focus and no menu, model picker or drag holds it open.

**Model pill**: The composer footer's first control: the provider's mark (Claude, OpenAI, OpenCode, or the provider's initial when it has no mark), the model's short name and its thinking level ("Opus 5.5 · High"). It always names a real model: the thread's, or for a new thread (and a thread from before favorites that names none) the last used model while a healthy connected provider still offers it, else the first such favorite, else the first model of the first healthy connected provider. What it shows is what the thread runs on: the hero, the scratch thread and a refresh launch on it, and a thread that names none is set to it before its next message. Only when no connected provider offers a model does it read "Choose a model", drawn as a prompt, with Send held and a line saying why. It opens the model picker.

**Model picker**: The popup the model pill opens, above the composer on a desktop and as a sheet along the bottom on a phone. Its rail runs down the left edge: a Favorites tab first when any favorite model is offered now, then one mark per connected provider. It opens on Favorites when there are any, otherwise on the current model's provider. A provider's tab lists its whole model list, the models it offers and those added by id, with its favorites first. Each row has a star beside it that makes the model a favorite model or stops it being one without closing the picker. A search ranks matches from every provider, favorites lifted, each row with its provider's mark. Arrow keys move through the rows, Enter picks and Escape closes. The thinking levels are a segmented choice in their own band under the list; switching to a model brings back the level last picked for it on this device. In a thread that has started, a pick changes that thread's model and level: its next model request uses them, so a running turn changes at its next step. The composer's picker has no row that clears the choice. _Avoid_: model menu.

**Favorite model**: A model (`provider/modelId`, without a thinking level) the user starred from a connected provider's model list, in the model picker or on the provider's card in Settings. Favorites are server settings, so every device shares them, at most 64. They fill the picker's Favorites tab, lead their provider's list and rank higher in a search. A favorite whose provider is disconnected or whose model is gone stays saved and is not listed until it comes back.

**Last used model**: The model spec, with its thinking level, that a top-level thread last launched on or that any of this brain's own threads was last switched to, kept in the server settings so every device starts a new thread on it. A subagent's or workflow node's launch and a thread a peer brain started never change it. A launch that names no model starts on it, and with none the brain refuses the launch as `ModelRequired`. It never stands in for the title model or the judge model.

**Attachment tray**: The composer's row of a draft's attachments (image thumbnails, file rows, upload progress, retry and remove), filled from the paperclip, a drop or a paste. Before an upload the web app converts a HEIC photo to JPEG and fits an image to 1,568 px on its long edge and under 10 MiB; a file it refuses stays in the tray saying why. Up to three uploads run at once per brain. A send pressed while uploads are in flight waits and fires when the last one answers, and is held while one has failed. An upload that failed only because the brain or the connection was down starts again by itself once the connection supervisor has the brain live again. The tray's finished attachments live in the draft, so they survive a reload, and the hero's carry over into the project thread its Send opens. A paste of 32 KiB of text or more, or one that would take the message past its 65,536 characters, becomes a text attachment named from its first line; Cmd or Ctrl+Shift+V pastes it into the box instead. Near the limit the composer says how many characters are left.

**Stash**: Drafts the user parked to bring back later, up to the newest 100, kept in the browser under `cairn:stash:prompts` and shared by every thread and tab. Each entry records the brain its attachments were uploaded to. Cmd or Ctrl+S in the composer moves its text and finished attachments to the stash and empties the box; it refuses, and says why, while an upload is in flight or a file did not upload. In an empty composer it opens the stash's menu, which the composer's stash button with its count also opens. A pick puts the prompt back, joined to what the box holds, saves that draft before it takes the prompt out of the stash, and asks the brain about its attachments as a restored draft does: a stashed attachment is still pending, so the brain discards it after 24 hours. An entry whose files are on another brain is marked in the menu and stays in the stash when picked, to be picked from a thread on that brain. _Avoid_: saved prompts.

**Hero**: The new-thread page: "What should we build in <project>?" above the composer, with the project picker and the workspace strip. Its default project is the most recently updated folder project. When the project it names has a project thread, Send opens that thread with the message and its attachments waiting unsent in its composer, rather than starting a thread. Its composer menu (`/`, `$` and `@`) opens over the headline, so the box never moves.

**Outbox**: The browser's list of sends not yet acknowledged. It resends them after a reconnect, and the brain admits each one once. A shell command older than the resend window (seven days) is dropped unsent. It sends in lanes, one item at a time in each: a thread's sends and launch in that thread's lane, shell commands in the shell's (one naming a thread whose launch still waits joins that thread's), so a launch the brain holds holds only its own thread. A send waiting in it shows at the end of its thread's transcript as a pending row, the user's message dimmed and marked "Not sent yet"; once the brain acknowledges it the row says "Sent" ("Queued" while the thread works, "Steering" for a steer) and stays until the thread's own row (or the brain's queue) shows it, so the words never blink out between the two.

**Connection mark**: The chat header's word for a socket that is not live, beside a spinner in the waiting tone: Connecting on the page's first dial, Reconnecting while it dials again or waits to, Catching up while the shell stream brings the page current. Hidden while the page is live. A page whose dials keep failing asks the server which build it serves over plain HTTP and reloads for a new one.

**Presence**: Whether a focused, visible Cairn window shows a thread. When a push arrives, the service worker (`apps/web/public/sw.js`) asks each focused, visible window which thread it shows, and the page answers from its current route (`PushRegistrar.answerShownThread`), never from the address it was loaded at. No notification shows while a window answers with the push's own thread (`sourceThreadId`) or its root (the push's tag); the badge still updates. A window that does not answer within a second counts as showing no thread. The brain does not track presence and sends every push to every pushable device.

**Approval push**: The push for a request that comes to the user, directly or by escalation, sent at once: "Cairn needs you", or "A subagent needs you" for a subagent's request, naming the request's kind. It is tagged with the root of the thread's lineage, so a project thread and its subagents share one notification that each push replaces. No notification shows while presence finds the requesting thread or its root on screen.

**Needs you**: A thread the user talks to (a folder project's project thread, or the scratch thread this device holds) with a request waiting anywhere in its tree, or a result of its own the user has not seen. A subagent's result reaches its parent, so only its requests count, and they count once, on the root (`ShellSidebarView.needsYouCount`). An archived earlier project thread never counts.

**State table**: The mapping from a thread's state to its word, tone and mark (`apps/web/src/features/Describe.ts`) so the sidebar, chat header, parent banner, work panel and transcript rows use one name and mark per state. Words are sentence case ("Waiting for Go", "To do"); only states waiting on the user carry the needs-you dot.

## Asking the user

**Approval**: A durable record in the brain that holds one decision (a gated tool call, a question from `ask_user` or a child's `ask_parent`, or a brief) until it is answered, from any device, or it expires. It records who decided and why. Executor's own approval prompts are answered by Cairn, never shown as a second question.

_Avoid_: permission request, prompt (for the record)

**Brief**: The written plan a subagent starts from: what to do, why, what is already known, what done means and what its report must hold. The child sees nothing of its parent's conversation, so the brief is all it knows. A top-level thread writes it as `subagent_spawn`'s `task`, and the child starts at once; a brief raised as an approval (`subagent_brief`) waits on its card for Go. Either way the child gets it as its first input, a brain input. A brief may name a command that exits 0 once the work is done (`done_when`), shown on a brief's card before Go; Cairn runs it as an outside judge in the child's workspace once the child's run completes, and its verdict is the settlement's check. In a mode where a command asks first Cairn does not run it, and without one no outside judge checks the result: the parent (or the workflow script) accepts it. A brief raised as an approval starts nothing until the user answers it with Go or it fits its workflow's envelope.

_Avoid_: task, spec, ticket

**Go**: The user's yes to a brief raised as an approval or to a workflow's launch. It starts the child (or the workflow) in the same commit that accepts the record. A subagent a top-level thread spawns itself needs no Go. On a subagent's brief card or a launch card, the user may change the budget before Go (dollars at list price and tokens); the change travels with the answer and the proposal stays as the model wrote it. Go approves the budget the card shows, which reads "No limit" only when no limit will run. The card offers Go only once every model the brief or launch names is ready; while one is not, Go is blocked with the reason.

_Avoid_: approve (for a brief), run

**Send back**: The user's answer to a subagent's brief that asks its parent for a new one, or to a workflow's launch that asks its model to propose the script again: it needs notes on what to change, starts nothing, and the proposer reads the notes. A node's own brief takes Go or Decline only.

_Avoid_: revise (in prose; it is the decision's wire name), reject

**Decider**: Who settled an approval record: the user, a parent thread answering its child's question, the permission mode, a workflow's envelope, a judge, expiry, or the system (a stop or boot). Every record past pending names one.

**Escalate**: To pass a child's question up from its parent to the user, because the parent chose to, the parent was stopped or failed, the run that saw the question ended, the parent thread was archived or deleted, or 15 minutes passed after the child asked it with no answer (`QuestionTimeout`). The parent's `cairn.escalations` records each one and why. The user answers it in the child's thread, which the parent thread's banner opens, and the first answer, the user's or the parent's, settles the one record.

_Avoid_: forward, bubble up

**Criterion**: One stated, checkable condition of a goal or a brief, naming the outside judge that decides it. It is met only by a verdict recorded after it last changed.

**Verdict**: A judge run's recorded result for a criterion: pass or fail, the judge, and the evidence (exit code, output tail, commit, model). Only the verdict writer records one.

**Judge run**: The durable task `goal_check` queues for one criterion. It runs the criterion's judge and records the verdict, its index entry and a verdict note in one completing commit; met is set only by that commit, and a rerun or a second check queues nothing.

**Verdict note**: The note a judge run leaves for the thread's model, saying how the criterion was judged. It does not wake the thread.

**Request card**: The card above the composer that holds what waits on the user in a thread: an approval, a question or a brief, one at a time with its place among them ("2/3"). On the phone it takes the composer's slot while a request shows. A request that arrives while the user types in the composer waits until they pause for 1.5 s, send or leave the composer, while the thread's row and header show it at once. Every request can be declined with a reason, a question too. A question's answers wait out a 3 second undo window before they are sent; a request settled elsewhere, stopped or expired while it showed closes with that settled line and keeps what the user had typed. Once answered, it leaves one line in the transcript saying who decided and why.

_Avoid_: prompt, modal, panel

**Crash limit**: Cairn's own count of crashes in a row that cut a task off without progress. pi-durable ends no task for crashes in Cairn's brain; at boot, a task cut off five times in a row is aborted, except the waits, which run on however often the brain dies: a tool call that holds a record (an approval wait among them), a workflow's script call, `subagent_status`, a workflow's `agent` and `verify` calls, a call one of those is nested under, and the subagent and workflow tasks that wait. A tool call that waits on nothing is aborted like other work, and the model reads that it was. _Avoid_: parked, which pi-durable 1.5 no longer does.

**Permission mode**: A thread's rule for which tool calls need an approval, after t3code's modes, kept in the conversation's `cairn.thread` document and read by each gated tool at call time. Full access, the default, asks for none; Auto-accept edits asks before commands and Executor calls; Supervised asks before everything but reads. Auto cannot be picked until it has a rule of its own: the gate runs it as Auto-accept edits, and a thread that already holds it shows it in the picker without offering it. The picker explains each mode in a line. A mode picked after launch applies from the thread's next gated call, while a call already waiting for an answer still waits, and keeps every tool the thread already allows; a thread a peer brain runs keeps the mode it launched with. A thread may also allow one tool for the rest of its life (Allow for this thread), or always (Always allow): a standing allow, which only the user gives, kept in the server settings and listed under Settings' Allowed tools, where Remove takes it back. Every thread the user starts on this brain afterwards opens allowing the tool, whatever its mode, though no mode is widened. A thread with a parent (a subagent, a workflow node, a judge) does not, on this brain or a peer: after t3code, where a grant never passes from a thread to its child, it opens with the mode its launch names, never wider than its parent's, and asks like any other thread. A thread already open allows it only when it was the one asked, and removing one leaves open threads allowing it. A workflow script's `approve` asks every time, so its card offers only Allow once and Decline. A subagent's mode is never wider than its parent's, though narrowing a parent leaves its running subagents on their own modes.

_Avoid_: approval policy, trust level

**Effect mark**: The memo a gated tool commits right before its effect, so a rerun after a crash that finds it reports the call may have run and never repeats it.

**Plan window**: One rate-limit window of a subscription plan (five hours, seven days), with how much of it is used and when it resets. Unknown is shown as unknown, never as zero. A provider whose windows could not be read says `unreadable`; one that has none to read (OpenCode Go, an API key login) says `unsupported`, so an empty list never means two things.

**Spend**: What a thread, goal or workflow run used, derived from each conversation's `pi.usage`: tokens per model, and their list price where the model has one. Tokens with no price are counted and named, never priced at zero.

**List price**: A model's catalog price per token, which Cairn uses to put a dollar figure on spend. On a plan (the bridge, OpenCode Go) it is not a bill, and the figure says so.

_Avoid_: cost (for a plan's figure)

**Spend ledger**: The derived record of each conversation's `pi.usage` in the domain store, priced one response at a time and rebuilt from `pi.usage` at boot when it drifts. A kill never counts a response twice.

**Provider health**: Whether a provider is answering: ok, limited (under a plan's usage limit, until the next success or for an hour) or failing (its login broke, or three transient failures came inside five minutes with no success between; such a streak lapses fifteen minutes after its newest failure, so one request can find out). Each request counts once, by its last attempt. A child named onto a limited or failing provider's model is refused.

**Endpoint provider**: A provider that is an address, not a company: Ollama, or any OpenAI-compatible endpoint. It has no catalog of its own, so the brain asks it for its model list (`GET <base URL>/models`, with its key when it has one) when it is connected and again when the user presses Refresh models on its card in Settings. An endpoint that lists models reads ok. One that does not answer or refuses the key reads failing, and keeps the models it listed before. One that answers without a list reads unknown ("Unchecked"), and the user adds each model by its id on the card; an added model joins the provider's model list beside the listed ones. A thinking level picked for an endpoint's model goes out as `reasoning_effort`: low, medium or high, with Minimal sent as low and Extra high and Max as high. Off sends none, so the endpoint's own default applies.

**Budget**: The limits a brief, a workflow's launch or a thread carries: list-price dollars and tokens, with a warning line at 80% by default. A model's call names them (`max_usd`, `max_tokens` on `subagent_spawn` and `workflow_plan`) or the default budget fills them. A spawn takes the result as it is; a proposal on a card freezes it, and the user may change it on the card before Go. Reaching it stops new work and asks for a raise. Turns, minutes and a plan window guard stay in the schema and are offered by nothing.

**Default budget**: The server setting a spawn, a brief or a workflow's launch starts from for each limit its model's call does not name, changed on the usage page. A proposal freezes what it started from, so a later change moves no budget already asked.

**Budget scope**: A thread and its lineage subtree under one budget. A subagent's comes from its spawn, or from its brief as the user set it at Go; a thread's own is declared from the usage page (`budget.declare`, a `stop` scope), whose form opens filled with the line the thread stands at (`budget.get`). A declare replaces that line whole, raises included; one with no limit removes it, a subagent's brief budget too. A goal's `drain` scope has no caller yet.

**Budget mode**: How a scope acts at its limit: `stop` (every thread of the scope stops, overshooting by at most one response per running child) or `drain` (no new subagent work starts; running children finish under their own budgets).

**Budget guard**: What acts once per epoch when a scope crosses its warning line or its limit: a notice, a push, the stop or drain, and the raise.

**Raise**: A `budget_raise` approval proposing the larger of double the line and the spend plus one line. Each accepted raise starts a new epoch, as does each declare. A workflow's raise names the run (its scope is the workflow id) and raises that run only. Its card names the scope by its title, reads what it spent against its line and the line proposed, and offers Decline and Approve only. A thread's raise still pending when a new budget is declared is declined, as the user's answer, in the declare's commit.

**Workflow meter**: What a workflow run spent, summed over its nodes' children (tokens, list-price dollars priced one response at a time, model turns) and recorded on the `Workflow` aggregate. Crossing the soft or hard budget line emits `BudgetThresholdCrossed`, once per threshold, and `WorkflowBudgetGuard` sends a notice or aborts the workflow and stops live node children.

**Usage hold (node)**: A workflow node whose child's run ended on a provider's usage limit is `held` for fifteen minutes, then its child is asked to go on; other nodes keep running.

## Results

**Result tool**: `submit_result`, the tool a subagent ends with: a typed value checked against its brief's result schema, plus its divergence (the envelope `{ result, divergence }`). A child gets two attempts.

**Typed result**: The value a subagent hands back through the result tool, kept in its `cairn.result`.

**Nudge**: The one input a subagent gets when its run ends without a result, asking it to call the result tool. It counts as an attempt when it comes before any call.

**Divergence**: What a subagent says it did differently from its brief, carried beside its result.

**Verification**: A project's own launch, drive, evidence and cleanup recipe under `.cairn/verify/`, which an outside judge runs against a result.

_Avoid_: e2e, test suite (for the recipe)

**Outside judge**: Anything other than the model that did the work that decides whether the work is right: a test, a conformance suite, a screenshot comparison, a model judge or verifier on another model, or the user. A goal's model judge on the thread's own model is refused unless the user names that model for it, and a subagent's parent accepting its result is not one; a brief's `done_when` command, which Cairn runs when the child's run completes, is one.

_Avoid_: reviewer (alone), checker

**Attachment**: A file the user adds to a message, up to 50 MiB and 20 to a message: an image, a PDF, a DOCX, text, or any other file, which the model gets only by its saved path (an HTML page a tool renders is one too). The brain sniffs and prepares it when it is uploaded and keeps it in `attachments/` in the data directory. It is pending until a message sends it, which claims it for that thread for good; a pending attachment is discarded after 24 hours. The model gets an image as image content, text and a document's extracted text framed inline within a budget, and every attachment's saved path. The brain refuses HEIC photos; the web app converts them to JPEG before it uploads them.

**Upload URL**: The one-shot, signed address a client posts one attachment's raw bytes to, with no bearer token. It expires after ten minutes and takes exactly the size it was asked for.

**Signed asset URL**: A signed address (`/api/assets/<token>`) that serves one stored file, such as an attachment's original, prepared image or extracted text, or an image, PDF or HTML file in a thread's folder, with no bearer token, so an `<img>`, a frame or a download can load it. It expires after an hour, names the thread the file belongs to, and is signed with `asset-signing.key`. A thread's file is checked against the thread's folder again when it is served.

**HTML render**: A page an agent shows the reader inline in a thread, above its reply and outside the folded work. The agent checks it with `html_preview`, which renders it in headless Chromium on the brain's host and returns a screenshot, its content height and its console, and shows it with `html_render`, which stores it as an HTML attachment claimed for the thread, measures its height at a set of widths when Chromium is there, and returns a reference the web app draws. Both tools are read-only and never ask for approval. Before either renders, the brain refuses viewport height units, inlines local images from the thread's folder or the attachments (10 MiB each, 25 MiB a page) and adds a bootstrap that sets Cairn's theme and reports the page's height. The headless browser goes through a proxy that refuses loopback, private, link-local and the host's own addresses; `CAIRN_CHROMIUM_PATH` names its binary. The web app loads the page from a signed asset URL in a frame that runs scripts but never as Cairn's origin, sizes it to the page, passes the theme in and keeps it current, opens its links in a new tab and its images in the lightbox, and offers a full screen view with zoom from 50% to 200%.

**Prepared image**: An uploaded image fitted to 1,568 px at upload time: the bytes the model receives.

**Checkpoint**: A git ref (`refs/cairn/checkpoints/<thread>/turn/<n>`) the brain records for a thread's working folder before its first run (turn 0) and at the end of each run, so the diff of any turn, or of the whole thread, can be shown. Scratch threads have none.

**Changed-files card**: The card under a run's last reply listing the files the run changed, with their diff stats. It covers the whole run, from one checkpoint to the next: a queued follow-up that starts in the commit that ends the run belongs to the same run, so its edits share the card with the first turn's (decided 2026-10-24, review task T42). _Avoid_: per-turn diff.

## Milestones

**Daily driver**: The state in which the user does a full day of real work in Cairn instead of herdr.

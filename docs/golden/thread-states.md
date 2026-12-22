# Thread states

The one reference for every state a thread can be in: its run, its stop, the requests it waits on, its queue, its listing, and the words the web app shows for each. It is read against the live record: the Thread aggregate in `packages/domain`, the harness in `packages/harness`, and the web app in `apps/web`.

The shape follows HumanLayer's `golden/session_state_machine.md` (humanlayer/humanlayer at `f16f286`, Apache-2.0): a status table with a category column, a transition diagram, transitions by actor with their handlers, numbered invariants and source references. The content is Cairn's own.

Source references name a path and the symbols in it, as `path` (`symbol`), never a line range, which rots unseen. Nothing holds this page to the code, so check a row against its source before relying on it.

## Categories

| Category | Means |
| --- | --- |
| Active | The brain or the arms are working on the thread now. |
| Waiting on you | Nothing moves until the user answers. |
| Held | The thread keeps something for later and will not move on by itself (a held queue). |
| Resting | Nothing runs and nothing is asked. |
| Failed | The latest run or launch failed; a send starts a new run. |
| Ended | Nothing more happens to it: a settled request, a run that ended. |
| Listing | Whether and where the thread is listed, apart from what it is doing. |

## Statuses

The first column names the schema. `RunActivity` is the `activity` of the thread record's `run` (`RunState`, `packages/domain/src/aggregates/Thread.ts`), which the thread detail view and the sidebar view carry to every client. `RunOutcome` is how a run settled (`RunSettled`). `RunFailureClass` is the run's `errorClass` while its activity is `failed`. `ApprovalStatus` is the status of each request (`Approval`, `packages/domain/src/aggregates/Approval.ts`). `QueuedRow.from` and `QueuedRow.mode` describe each queued input the transcript stream lists (`packages/harness/src/transcript/TranscriptQueue.ts`).

| Schema | Value | Category | Meaning |
| --- | --- | --- | --- |
| `RunActivity` | `preparing` | Active | A launch is under way: the record exists, the brain prepares the workspace and opens the conversation. No run yet. |
| `RunActivity` | `idle` | Resting | No run is live. Either the launch finished and nothing was sent yet, or the last run completed. |
| `RunActivity` | `working` | Active | A run is live (`runId` names it, `startedAt` says when it started). Pending requests do not change it. |
| `RunActivity` | `failed` | Failed | The last run failed, or the launch failed before its first run; `errorClass` says why and `errorDetail` may carry the provider's words. |
| `RunActivity` | `stopped` | Resting | The last run was stopped, or the launch was stopped before its first run. What was queued for it is a held queue. |
| `RunOutcome` | `completed` | Ended | The run answered; the activity becomes `idle`, unless the same commit started the next run (`continuedBy`). |
| `RunOutcome` | `failed` | Failed | The run failed; the activity becomes `failed`. |
| `RunOutcome` | `stopped` | Ended | pi-durable aborted the run; the activity becomes `stopped`. |
| `RunFailureClass` | `usage_limit` | Failed | The provider refused the request for a spent usage limit, rate limit or quota. |
| `RunFailureClass` | `provider_error` | Failed | The model provider refused the request for another reason. |
| `RunFailureClass` | `transport_error` | Failed | The model provider could not be reached. |
| `RunFailureClass` | `brain_restart` | Failed | At boot the thread shows a run as working that pi-durable has no record of. A run that ended while the brain was down keeps its own outcome. |
| `RunFailureClass` | `unknown` | Failed | The run or launch failed with no message to classify. |
| `ApprovalStatus` | `pending` | Waiting on you | The request waits for an answer: from the user when its route is `user`, from the parent's model when it is `parent`. |
| `ApprovalStatus` | `answered` | Ended | Answered once; `answer` and `decider` say how and by whom. |
| `ApprovalStatus` | `cancelled` | Ended | Withdrawn unanswered; `cancelReason` is `run_stopped`, `thread_archived`, `superseded` or `boot`. |
| `ApprovalStatus` | `expired` | Ended | Nobody answered in time. |
| `QueuedRow.from` | `user` | Active | A message the user sent while the run worked, a `cairn.user` entry once placed. |
| `QueuedRow.from` | `brain` | Active | A brain input: a launch brief, a parent's `subagent_send`, a workflow's message or a scheduled task's prompt. |
| `QueuedRow.from` | `note` | Active | A note that wakes the thread (a settlement wake). |
| `QueuedRow.mode` | `followUp` | Active | Placed when the run ends, one follow-up per run, in the order queued. |
| `QueuedRow.mode` | `steer` | Active | Placed at the run's next boundary, inside the same run. |

### States without a status value

Some states have no literal of their own; the record, a view or the transcript stream says them through other fields.

| State | How it is said | Category |
| --- | --- | --- |
| Launch | `activity` is `preparing` and `launched` is false. `ThreadLaunched` sets `launched` and turns `preparing` into `idle`. | Active |
| Run | `activity` is `working` and `runId` names the run. pi-durable shows it as `pi.live.run`; `RunStarted` and `RunSettled` bracket it on the Thread. | Active |
| Waiting | No activity value: a thread waits while it has `pending` requests routed to the user, its own or a descendant's. The sidebar row carries their kinds (`requestKinds`) and count (`pendingRequests`); the thread detail view carries the requests themselves (`approvals`). The run stays `working` while it waits. | Waiting on you |
| Stop requested | `stopRequested` is true from `StopRequested` until the next `RunStarted`; `stop` names the parent that asked and its reason when a parent's `subagent_stop` asked. | Active |
| Wakes held | `wakeHeld` is true from a Stop all (`StopRequested` with `subagents: stop`, an archive among them) until the next `RunStarted`; a child's settlement then reaches the thread as a note and never wakes it. | Held |
| Queued input | The transcript stream's `Queue` event lists the inputs that wait in `pi.inbox`, in order, each with its `from`, `mode`, text, attachments and the request id the user's own sends carry. It is sent with every snapshot while the queue holds anything and again on every change. | Active |
| Held queue | The `Queue` event's `held` is true: no run is live and inputs are still queued, which a Stop leaves behind (and a failed run). The user's next message, a steer or a Continue places them first. | Held |
| Children working | `liveChildren` on the sidebar row counts the thread's children whose activity is `preparing` or `working`. | Active |
| Unseen | A top-level thread whose run settled (`idle` or `failed`, with `endedAt`) after its last visit (`ThreadVisit`). | Resting |
| Subagent | `lineage` is set: the thread is a child. The sidebar lists it under the project thread that manages it. | Listing |
| Archived | `archived` is true. Archiving stops the thread with Stop all and drops its queue; an archived thread is read only. | Listing |

## Transitions

### Activity

```mermaid
stateDiagram-v2
    [*] --> preparing: user launches (RequestLaunch)
    preparing --> idle: the launch finishes (ThreadLaunched)
    preparing --> failed: the launch fails (LaunchFailure)
    preparing --> stopped: the launch is stopped (LaunchFailure)
    idle --> working: a run starts (RunStarted)
    failed --> working: a run starts (RunStarted)
    stopped --> working: a run starts (RunStarted)
    working --> working: the run hands over to the next in one commit (RunSettled with continuedBy)
    working --> idle: the run completes (RunSettled)
    working --> failed: the run fails (RunSettled)
    working --> stopped: the run is stopped (RunSettled)
```

### Request

```mermaid
stateDiagram-v2
    [*] --> pending: a gated call, a question, a brief or a proposal asks (RequestApproval)
    pending --> answered: the user or the parent's model answers (AnswerApproval)
    pending --> cancelled: its run is stopped, its thread archived, or it is superseded (CancelApproval)
    pending --> expired: nobody answers in time (ExpireApproval, TimeOutQuestion)
```

### Queue

```mermaid
stateDiagram-v2
    [*] --> empty
    empty --> queued: an input arrives while the run works
    queued --> empty: the run places what was queued
    queued --> held: the user stops the run, or the run fails
    held --> empty: the user's message, a steer or a Continue places it, the message after it
    held --> held: a scheduled prompt or a waking note queues behind it
    queued --> empty: the thread is archived (the queue is dropped)
    held --> empty: the thread is archived (the queue is dropped)
```

### Caused by the user

| From | To | Trigger | Handler | Source |
| --- | --- | --- | --- | --- |
| none | `preparing` | Launch | `RequestLaunch` emits `LaunchRequested`, which creates the record `preparing` | `packages/domain/src/aggregates/Thread.ts` (`RequestLaunch`, `LaunchRequested`) |
| `idle`, `failed`, `stopped` | `working` | A send | `POST /api/threads/:id/messages` calls `PiHarness.submitTurn`; the run settler records `RunStarted` from the run pi-durable starts | `apps/server/src/routes/TranscriptRoutes.ts`, `packages/harness/src/pi/PiHarness.ts` (`submitTurn`), `packages/harness/src/pi/RunSettler.ts` (`RunSettler`) |
| queue empty | queued | A send while the run works | `PiHarness.submitTurn` admits it as a follow-up, `steer` as a steer, each with its request id in the `cairn.user` entry data | `packages/harness/src/pi/PiHarness.ts` (`submitTurn`, `steer`) |
| `working` | `stopped` | Stop | `RequestStop` emits `StopRequested`; `ExecuteStop` aborts the conversation keeping its queue, cancels the thread's pending requests and, for Stop all, stops the live children | `packages/domain/src/policies/ExecuteStop.ts` (`ExecuteStopLive`, `keepsQueue`), `packages/harness/src/pi/PiHarness.ts` (`abortConversation`) |
| queued | held | Stop | `settleStoppedQueue` keeps the user's inputs and a scheduled task's, withdraws the brain's other inputs, lands a queued wake as a note | `packages/harness/src/pi/InboxQueue.ts` (`settleStoppedQueue`) |
| any | archived | Archive | `ArchiveThread` emits a Stop all and `ThreadArchived`; `ExecuteStop` drops the queue because the thread is archived | `packages/domain/src/aggregates/Thread.ts` (`archiveEvents`), `packages/domain/src/policies/ExecuteStop.ts` (`keepsQueue`) |
| archived | listed | Unarchive | `UnarchiveThread` emits `ThreadUnarchived` | `packages/domain/src/aggregates/Thread.ts` (`UnarchiveThread`) |
| `pending` | `answered` | An answer | `AnswerApproval` emits `ApprovalAnswered` | `packages/domain/src/aggregates/Approval.ts` (`AnswerApproval`) |

### Caused by the brain

| From | To | Trigger | Handler | Source |
| --- | --- | --- | --- | --- |
| `preparing` | `idle` | The workspace is ready and the conversation exists | `MarkLaunched` emits `ThreadLaunched` | `packages/domain/src/aggregates/Thread.ts` (`MarkLaunched`) |
| `preparing` | `failed`, `stopped` | The launch fails, or a stop reaches it first | `LaunchFailure` records a settled report on the launch's run id | `packages/domain/src/sagas/LaunchFailure.ts` (`launchFailedReport`, `launchSettledReport`) |
| `working` | `idle`, `failed`, `stopped` | The run's generation task settles | The run settler reads its outcome (`completed`, `aborted` as `stopped`, anything else `failed`, classified by `failureClassOf`) and sends `RecordRunState`, again until the domain takes it | `packages/harness/src/pi/RunSettler.ts` (`RunSettler`), `packages/harness/src/pi/RunSettlement.ts` (`settlementOf`, `failureClassOf`), `apps/server/src/rim/RunRecorderLive.ts` |
| `working` | `failed` | Boot finds a run it lost | The reconcile records it failed with `brain_restart` | `apps/server/src/rim/CommitFeedRim.ts` (`bootReconcile`), `packages/harness/src/pi/RunSettler.ts` (`repair`) |
| `working` | `stopped` | A parent's `subagent_stop` | `RequestSubagentStop` emits `StopRequested` naming the parent; `ExecuteStop` carries it out | `packages/domain/src/aggregates/Thread.ts` (`RequestSubagentStop`) |
| queued, held | empty | The run reaches a boundary | pi-durable places the queued inputs; the inbox observer sends the new queue | `packages/harness/src/pi/QueueObservation.ts` (`observeQueueState`) |
| `pending` | `cancelled`, `expired` | A stop, an archive or a timeout | `CancelApproval`, `ExpireApproval`, `TimeOutQuestion` | `packages/domain/src/aggregates/Approval.ts` |

## Invariants

1. `activity` changes only through Thread events: `LaunchRequested` sets `preparing`, `ThreadLaunched` turns `preparing` into `idle`, `RunStarted` sets `working`, and `RunSettled` for the current run sets `idle`, `failed` or `stopped` from its outcome, or keeps `working` under the run that `continuedBy` names. A `RunSettled` for another run only adds its spend.
2. `runId` is set from the first `RunStarted` on and names the last run; `startedAt` and `endedAt` bracket it, and `endedAt` is none while it works.
3. `errorClass` is set exactly when `activity` is `failed`. `RunStarted` clears it, with `errorDetail`.
4. `stopRequested`, `stop` and `wakeHeld` are cleared together by the next `RunStarted`.
5. There is no waiting activity. A thread waits exactly while a `pending` request routed to the user is its own or a descendant's; its run stays `working` meanwhile, and a request no run holds (a brief, an escalated question) leaves the activity as it was.
6. A request leaves `pending` once and never returns to it.
7. The queue's `held` is true exactly when no run is live and at least one input is queued (`queueStateOf`, the same test `holdsQueue` makes before it queues a scheduled prompt behind the hold).
8. Every client lists the queue from the brain's `pi.inbox`, never from a tab's memory alone. The sending tab joins its own sends to it by request id and draws each message once: in its queue panel until the run places it, then in the transcript.
9. Every status reaches the UI through a word (see the label map); no raw value is shown.

## Label map

What the web client shows for each state today. Two functions give a thread's word and tone. `describeThreadState` in `apps/web/src/features/Describe.ts` words a thread's row in the sidebar, the command palette and a subagent's row in its parent's transcript, and a pending request wins over the activity there. `runStatus` in `apps/web/src/features/thread/WorkPanel.ts` words the run alone, for the chat header's status badge and the work panel.

| State | The UI shows | Where |
| --- | --- | --- |
| `pending` request routed to the user, other than a question | "Needs approval", in the waiting tone; the request card asks it. | Sidebar row, request card |
| `pending` question routed to the user | "Needs answer". | Sidebar row, request card |
| `preparing` | "Preparing". | Sidebar row, chat header, work panel |
| `working` | "Working". | Sidebar row, chat header, work panel |
| `failed` with `usage_limit` | "Limited" on the row and "Failed" on the badge; the run banner says the provider's usage limit is spent, and when it resets once the usage page knows. | Sidebar row, chat header, run banner |
| `failed` otherwise | "Failed"; the run banner says "This thread's last run failed." with the class's sentence and the provider's words, and offers Continue. | Sidebar row, chat header, run banner |
| `idle` or `stopped` with live children | "Waiting on subagents" on the row. | Sidebar row |
| `idle`, unseen | "Completed", in the done tone, on the row. | Sidebar row |
| `idle` or `stopped` otherwise | "Settled" on the row; "Resting" or "Stopped" on the badge. | Sidebar row, chat header, work panel |
| Queued input | Its row in the queue panel above the composer, marked "Queued", or "Steering" for a steer, with "Brain input" or "Note" before an input the user did not send. | Queue panel |
| Held queue | The queue panel's heading with the count, "Held after Stop" after a Stop and "Held after a failed run" after a failed run, and "Your next message sends these first." | Queue panel |
| A send the brain has not acknowledged | "Not sent yet", in the queue panel while the thread works, else at the end of the transcript; "Sent" there once acknowledged. | Queue panel, transcript |
| `answered`, `cancelled`, `expired` request | The settled-request line under the turn that asked it. | Transcript |

## Source references

- Thread record and events: `packages/domain/src/aggregates/Thread.ts` (`RunState`, `ThreadRecord`, `RunStarted`, `RunSettled`, `StopRequested`, `WakeHeld`, `stopEvents`, `archiveEvents`); `packages/domain/src/Types.ts` (`RunActivity`, `RunOutcome`, `RunFailureClass`, `ApprovalKind`, `ApprovalRoute`).
- Requests: `packages/domain/src/aggregates/Approval.ts` (`ApprovalStatus`, `CancelReason`, `EscalationReason`).
- Views: `packages/domain/src/views/ThreadDetailView.ts`, `packages/domain/src/views/ShellSidebarView.ts` (`ThreadRow`, `isLiveActivity`), `packages/domain/src/aggregates/ThreadVisit.ts` (`hasUnseenResult`).
- Launch and stop: `packages/domain/src/sagas/LaunchFailure.ts`, `packages/domain/src/policies/ExecuteStop.ts`.
- Runs from the harness: `packages/harness/src/pi/RunLedger.ts` (`RunLedger`), `packages/harness/src/pi/RunSettler.ts` (`RunSettler`), `packages/harness/src/pi/RunSettlement.ts` (`settlementOf`, `failureClassOf`), `apps/server/src/rim/RunRecorderLive.ts`, `apps/server/src/rim/CommitFeedRim.ts` (`CommitFeed`).
- Queue: `packages/harness/src/pi/InboxQueue.ts` (`holdsQueue`, `settleStoppedQueue`), `packages/harness/src/pi/QueueObservation.ts` (`observeQueueState`), `packages/harness/src/transcript/QueueState.ts` (`queueStateOf`), `packages/harness/src/transcript/TranscriptStream.ts` (`TranscriptEvent`), `apps/web/src/queries/TranscriptState.ts`.
- Words: `apps/web/src/features/Describe.ts` (`describeThreadState`, `runFailureText`), `apps/web/src/features/thread/WorkPanel.ts` (`runStatus`), `apps/web/src/features/thread/RunBanner.ts`, `apps/web/src/features/thread/QueuePanel.ts`, `apps/web/src/features/thread/TranscriptModel.ts` (`outboxLabel`).

import { RootWorkspace, ThreadLaunchInput } from "@cairn/protocol/Launch";
import { Hello, PROTOCOL_VERSION } from "@cairn/protocol/Rpc";
import { ShellSnapshot } from "@cairn/protocol/Shell";
import { SendInput } from "@cairn/protocol/Thread";
import { Option, Schema } from "effect";

import { idleComposer } from "./card/Model.ts";
import { OutboxItem } from "./connection/Outbox.ts";
import { ConnectionState } from "./connection/Reconnect.ts";
import type { Model } from "./Model.ts";
import { noThread } from "./Model.ts";
import { AppRoute } from "./Route.ts";

export const emptySnapshot: ShellSnapshot = Schema.decodeSync(ShellSnapshot)({
  snapshotSequence: 0,
  projects: [],
  threads: [],
});

export const connectingModel: Model = {
  route: AppRoute.Hero(),
  connection: { epoch: 0, state: ConnectionState.Connecting({ attempt: 0 }) },
  hello: Option.none(),
  shell: Option.none(),
  outbox: [],
  outboxStored: [],
  outboxRead: Option.none(),
  outboxInFlight: [],
  outboxAttempt: {},
  outboxResend: [],
  sentTurns: {},
  outboxSince: {},
  outboxEchoes: [],
  outboxAdopted: [],
  outboxLeft: [],
  notice: Option.none(),
  isMac: false,
  thread: noThread,
  scratchThread: noThread,
  scratch: { isOpen: false, threadId: Option.none() },
  composerDraftKey: Option.none(),
  draftProjectId: Option.none(),
  retryDrafts: [],
  attachmentEvents: [],
  composerRequests: [],
  shellRequests: [],
  composerActivity: idleComposer,
  toggleDiffSeq: 0,
};

export const liveModel = (epoch: number): Model => ({
  ...connectingModel,
  connection: { epoch, state: ConnectionState.Live() },
  shell: Option.some(emptySnapshot),
});

export const backingOff = (epoch: number, attempt: number): Model => ({
  ...liveModel(epoch),
  connection: { epoch, state: ConnectionState.Backoff({ attempt }) },
});

export const hello: Hello = Schema.decodeSync(Schema.toCodecJson(Hello))({
  protocol: PROTOCOL_VERSION,
  build: "test",
  serverTime: "2026-10-22T00:00:00.000Z",
  viewer: "owner@github",
  defaults: {
    model: { provider: "opencode-go", modelId: "small" },
    thinkingLevel: "medium",
  },
  vapidPublicKey: null,
});

export const sendItem = (requestId: string): OutboxItem =>
  OutboxItem.Send({
    input: Schema.decodeSync(SendInput)({
      threadId: "01890a5d-ac96-774b-bcce-b302099a8057",
      input: {
        requestId,
        text: `message ${requestId}`,
        attachments: [],
        skillRefs: [],
      },
      whenBusy: "followUp",
    }),
  });

export const launchItem = (threadId: string): OutboxItem =>
  OutboxItem.Launch({
    input: Schema.decodeSync(ThreadLaunchInput)({
      commandId: "01890a5d-ac96-774b-bcce-b302099a80c1",
      threadId,
      projectId: "project-1",
      title: null,
      model: { provider: "opencode-go", modelId: "small" },
      thinkingLevel: "medium",
      runtimeMode: "full-access",
      workspace: Schema.encodeSync(RootWorkspace)(
        RootWorkspace.make({ branch: Option.none() })
      ),
      initialMessage: {
        requestId: "launch-request-1",
        text: "start here",
        attachments: [],
        skillRefs: [],
      },
    }),
  });

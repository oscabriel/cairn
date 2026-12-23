import type {
  Context,
  JsonValue,
  Reference,
  RequestId,
  SessionId,
} from "@earendil-works/pi-roam/v1";
import {
  contribute,
  defineFacet,
  SessionRequestWrites,
  withTicks,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import type {
  ConversationId,
  HookApi,
  RequestSettledValue,
  ToolHookCall,
} from "@earendil-works/pi-roam/v1/worker";
import {
  chord,
  defineExtension,
  hook,
  raiseAsAgents,
  RequestSettled,
  section,
  ToolTask,
  withRequestInvocation,
  WorkerBusy,
  WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import type {
  HeldThing,
  Holding,
  OpenHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
  againAll,
  againWhen,
  HarnessPlugins,
  HeldThings,
  SessionHarness,
  thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";

import type { Standing } from "./allowed.ts";
import { allowForSession, isAllowed, underOf } from "./allowed.ts";
import { UNKNOWN, waitForAnswer } from "./answer.ts";
import type { ToolApprovalInput } from "./contract.ts";
import {
  InEffect,
  PermissionsKind,
  SHOWN_MAX,
  ToolApproval,
} from "./contract.ts";
import type { PermissionMode } from "./modes.ts";
import { actionOf, verdictOf } from "./modes.ts";
import { permissionsPlugin } from "./plugin.ts";
import { fingerprint, shownCall } from "./shown-call.ts";
import { WaitingCalls } from "./waiting-calls.ts";

type ModeNow =
  | { readonly kind: "known"; readonly standing: Standing | undefined }
  | { readonly kind: "waiting" }
  | { readonly kind: "unreadable" };

const ASKED = permissionsPlugin.id("asked");

const ASKING = permissionsPlugin.id("asking");

type Asking = {
  about: string;
  under: string;
  input: ToolApprovalInput;
};

const LOOK_AGAIN_MS = 500;

const WHY = "The permission mode here asks before this runs.";

const MODE_SECTIONS: Readonly<Record<PermissionMode, string | undefined>> = {
  "full-access": undefined,
  "auto-accept-edits":
    "Permission mode: auto-accept edits. You may read and edit files freely. Commands, connected services and changes to Pi wait for a person's yes, so group them and say why you need them.",
  supervised:
    "Permission mode: supervised. You may read freely. Every edit, command and other change waits for a person's yes, so keep them few and say why you need them.",
  "read-only":
    "Permission mode: read only. You may read and answer. Every edit, command and other change is refused and nobody is asked. When the task needs a change, describe it and ask the person to change the mode.",
};

const modeNow = (
  held: Holding | null | undefined,
  inEffect: Reference<typeof InEffect>
): ModeNow => {
  if (inEffect.state.value.kind !== "live") {
    return { kind: "waiting" };
  }

  const wanted = inEffect.thing.value;

  if (wanted === null) {
    return { kind: "known", standing: undefined };
  }

  const nearest = held?.things
    .get(PermissionsKind.name)
    ?.find(({ thing }) => thing === wanted);

  if (nearest?.ref.state.value.kind !== "live") {
    return { kind: "waiting" };
  }

  const read = withTicks(
    nearest.ref as unknown as Reference<typeof PermissionsKind.contract>,
    "read"
  );

  return read === undefined
    ? { kind: "unreadable" }
    : {
        kind: "known",
        standing: {
          thing: nearest.thing,
          mode: read.mode.value,
          since: read.since.value,
        },
      };
};

const answerOf = (
  result: JsonValue | undefined
): { readonly allow: boolean; readonly remember: boolean } =>
  typeof result === "object" && result !== null && !Array.isArray(result)
    ? {
        allow: result.allow === true,
        remember: result.remember === true,
      }
    : { allow: false, remember: false };

const refusal = (status: RequestSettledValue["status"]): string => {
  if (status === "expired") {
    return "Nobody allowed this in time, so it did not run.";
  }

  if (status === "closed") {
    return "The question was closed, so this did not run.";
  }

  return "A person declined this, so it did not run. Ask them what to do instead.";
};

const withdraw = async (
  session: SessionId,
  request: RequestId | undefined,
  context: Context
): Promise<void> => {
  if (request === undefined) {
    return;
  }

  try {
    await chord(async (ctx) => {
      const writes = await ctx.get(SessionRequestWrites, { session });

      await writes.withdraw({ request }, ctx);
    }, context);
  } catch {}
};

interface Where {
  readonly key: string;
  readonly shown: string;
}

const NOWHERE: Where = { key: "", shown: "" };

const nameOf = ({ ref, thing }: HeldThing): string => {
  const machine = ref as unknown as Reference<typeof ThisDevice.contract>;

  return machine.state.value.kind === "live" ? machine.name.value : thing;
};

const whereOf = async (
  open: OpenHarness,
  held: Holding | null | undefined,
  conversation: ConversationId,
  context: Context
): Promise<Where> => {
  const place = await open.location(conversationKey(conversation), context);

  if (place === undefined) {
    return NOWHERE;
  }

  const { machine, folder } = place;

  const remote = [...(held?.things.values() ?? [])]
    .flat()
    .find(({ thing, kind }) => thing === machine && kind !== ThisDevice.name);

  return {
    key: `${machine}:${folder}`,
    shown: remote === undefined ? folder : `${nameOf(remote)}: ${folder}`,
  };
};

interface Question {
  readonly where: Where;
  readonly standing: Standing;
  readonly asked: RequestId | undefined;
  readonly call: ToolHookCall;
}

const raise = async (
  { input }: Asking,
  call: ToolHookCall,
  api: HookApi,
  context: Context
) => {
  const invocation = withRequestInvocation(
    {
      conversationId: api.conversationId,
      callId: call.id,
      taskId: api.taskId,
    },
    context
  );

  return await raiseAsAgents(ToolApproval, { input, why: WHY }, invocation);
};

const askPerson = async (
  { where, standing, asked, call }: Question,
  api: HookApi,
  context: Context
) => {
  const { shown, hidden } = shownCall(call.name, call.arguments, SHOWN_MAX);

  if (call.name === "bash" && hidden > 0) {
    return {
      block: `This command is too long to show a person whole (${shown.length + hidden} characters). Put it in a file and run that.`,
    };
  }

  const asking = await api.memo<Asking>(
    ASKING,
    {
      about: fingerprint(call.name, call.arguments, where.key),
      under: underOf(standing),
      input: { tool: call.name, shown, hidden, folder: where.shown },
    },
    context
  );

  const receipt = await raise(asking, call, api, context).catch(
    (error: unknown) => {
      if (asked === undefined) {
        throw error;
      }

      return { request: asked, status: UNKNOWN };
    }
  );

  if (asked === undefined) {
    await api.memo<RequestId>(ASKED, receipt.request, context);
  }

  return receipt.status === "open" ||
    receipt.status === "resolved" ||
    receipt.status === UNKNOWN
    ? await waitForAnswer(receipt, api, context)
    : { block: refusal(receipt.status) };
};

const gate =
  (
    session: SessionId,
    inEffect: () => Reference<typeof InEffect>,
    holding: () => Holding | null | undefined,
    harness: () => OpenHarness | undefined
  ) =>
  async (call: ToolHookCall, api: HookApi, context: Context) => {
    if (actionOf(call.name) === "read") {
      return;
    }

    const lookAgain = { sleep: { until: api.now() + LOOK_AGAIN_MS } };
    const now = modeNow(holding(), inEffect());
    const open = harness();

    if (now.kind === "waiting" || open === undefined) {
      return lookAgain;
    }

    if (now.kind === "unreadable") {
      return {
        block:
          "The agents may not read the permission mode here, so nothing but reading runs.",
      };
    }

    const { standing } = now;
    const asked = await api.memo<RequestId>(ASKED, context);
    const asking = await api.memo<Asking>(ASKING, context);
    const verdict =
      standing === undefined ? "allow" : verdictOf(standing.mode, call.name);

    if (standing === undefined || verdict !== "ask") {
      await withdraw(session, asked, context);

      return verdict === "refuse"
        ? {
            block: `This session is read only, so ${call.name} did not run. Describe the change and ask the person to change the permission mode.`,
          }
        : undefined;
    }

    const where = await whereOf(open, holding(), api.conversationId, context);

    if (
      asking !== undefined &&
      asking.about !== fingerprint(call.name, call.arguments, where.key)
    ) {
      await withdraw(session, asked, context);

      return {
        block:
          "The call, or where it runs, changed after a person was asked about it. Make the call again.",
      };
    }

    const settled =
      asked === undefined
        ? undefined
        : await api.readSignal(RequestSettled, asked, context);

    if (settled?.kind === "value") {
      const answer = answerOf(settled.value.result);

      if (settled.value.status !== "resolved" || !answer.allow) {
        return { block: refusal(settled.value.status) };
      }

      if (answer.remember && asking?.under === underOf(standing)) {
        await allowForSession(open.durable, standing, call.name, context);
      }

      return;
    }

    if (await isAllowed(open.durable, standing, call.name, context)) {
      await withdraw(session, asked, context);

      return;
    }

    return await askPerson({ where, standing, asked, call }, api, context);
  };

const closeQuestion = async (
  session: SessionId,
  call: ToolHookCall,
  api: HookApi,
  context: Context
): Promise<void> => {
  const asking = await api.memo<Asking>(ASKING, context);

  if (asking === undefined) {
    return;
  }

  const request =
    (await api.memo<RequestId>(ASKED, context)) ??
    (await raise(asking, call, api, context)).request;

  if ((await api.readSignal(RequestSettled, request, context)) === undefined) {
    await withdraw(session, request, context);
  }
};

const afterTool =
  (session: SessionId, calls: WaitingCalls) =>
  async (
    call: ToolHookCall,
    _result: unknown,
    api: HookApi,
    context: Context
  ): Promise<undefined> => {
    calls.ended(api.taskId);
    await closeQuestion(session, call, api, context).catch(() => {});
  };

export default defineFacet((host) => {
  contribute(host, permissionsPlugin.id("gate"), (self) => {
    const runtime = self.registry(WorkerRuntime);
    const { session } = runtime.value;
    const held = self.registry(HeldThings);
    const harness = self.registry(SessionHarness);

    const inEffect = self.open(
      async (context) =>
        runtime.value.host.hold(InEffect, { session }, context),
      async (reference) => {
        reference.release();
      }
    );

    const waiting = self.writable(0);
    const calls = new WaitingCalls((count) => {
      waiting.set(count);
    });
    self.contribute(WorkerBusy, waiting);

    self.contribute(HarnessPlugins, [
      defineExtension({
        name: permissionsPlugin.id("gate"),
        hooks: [
          hook(ToolTask, {
            beforeTool: calls.following(
              gate(
                session,
                () => inEffect.value,
                () => held.value,
                () => harness.value
              )
            ),
            afterTool: afterTool(session, calls),
          }),
        ],
      }),
    ]);

    thingHarness(self, PermissionsKind, (things) => {
      const nearest = things.at(-1);

      const read =
        nearest === undefined ? undefined : withTicks(nearest.ref, "read");

      if (read === undefined) {
        return {};
      }

      const text = MODE_SECTIONS[read.mode.value];

      return {
        ...(text === undefined
          ? {}
          : {
              prompt: [section("cairn_permission_mode", () => text)],
            }),
        again: againAll(
          againWhen([read.mode], (mode) => mode),
          againWhen([inEffect.value.thing], (thing) => thing)
        ),
      };
    });
  });
});

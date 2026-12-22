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
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import type {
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
  WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import type {
  Holding,
  OpenHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
  againWhen,
  HarnessPlugins,
  HeldThings,
  SessionHarness,
  thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";

import type { Standing } from "./allowed.ts";
import { allowForSession, isAllowed } from "./allowed.ts";
import { PermissionsKind, SHOWN_MAX, ToolApproval } from "./contract.ts";
import type { PermissionMode } from "./modes.ts";
import { actionOf, verdictOf } from "./modes.ts";
import { permissionsPlugin } from "./plugin.ts";
import { fingerprint, shownCall } from "./shown-call.ts";

type Asked = {
  request: RequestId;
  call: string;
};

type ModeNow =
  | { readonly kind: "known"; readonly standing: Standing | undefined }
  | { readonly kind: "waiting" }
  | { readonly kind: "unreadable" };

const ASKED = permissionsPlugin.id("asked");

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

const modeNow = (held: Holding | null | undefined): ModeNow => {
  if (held === null || held === undefined) {
    return { kind: "waiting" };
  }

  const nearest = held.things.get(PermissionsKind.name)?.at(-1);

  if (nearest === undefined) {
    return { kind: "known", standing: undefined };
  }

  if (nearest.ref.state.value.kind !== "live") {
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
        standing: { thing: nearest.thing, mode: read.mode.value },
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
  request: RequestId,
  context: Context
): Promise<void> => {
  try {
    await chord(async (ctx) => {
      const writes = await ctx.get(SessionRequestWrites, { session });

      await writes.withdraw({ request }, ctx);
    }, context);
  } catch {}
};

interface Question {
  readonly open: OpenHarness;
  readonly asked: Asked | undefined;
  readonly call: ToolHookCall;
}

const askPerson = async (
  { open, asked, call }: Question,
  api: HookApi,
  context: Context
) => {
  const { shown, hidden } = shownCall(call.name, call.arguments, SHOWN_MAX);

  if (call.name === "bash" && hidden > 0) {
    return {
      block: `This command is too long to show a person whole (${shown.length + hidden} characters). Put it in a file and run that.`,
    };
  }

  const place = await open.location(
    conversationKey(api.conversationId),
    context
  );

  const invocation = withRequestInvocation(
    {
      conversationId: api.conversationId,
      callId: call.id,
      taskId: api.taskId,
    },
    context
  );

  const input = { tool: call.name, shown, hidden, folder: place?.folder ?? "" };

  const receipt = await raiseAsAgents(
    ToolApproval,
    { input, why: WHY },
    invocation
  ).catch((error: unknown) => {
    if (asked === undefined) {
      throw error;
    }

    return { request: asked.request, status: "open" as const };
  });

  if (asked === undefined) {
    await api.memo<Asked>(
      ASKED,
      {
        request: receipt.request,
        call: fingerprint(call.name, call.arguments),
      },
      context
    );
  }

  return receipt.status === "open" || receipt.status === "resolved"
    ? { sleep: { signals: [RequestSettled.key(receipt.request)] } }
    : { block: refusal(receipt.status) };
};

const gate =
  (
    session: SessionId,
    holding: () => Holding | null | undefined,
    harness: () => OpenHarness | undefined
  ) =>
  async (call: ToolHookCall, api: HookApi, context: Context) => {
    if (actionOf(call.name) === "read") {
      return;
    }

    const lookAgain = { sleep: { until: api.now() + LOOK_AGAIN_MS } };
    const now = modeNow(holding());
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
    const asked = await api.memo<Asked>(ASKED, context);
    const print = fingerprint(call.name, call.arguments);

    if (asked !== undefined && asked.call !== print) {
      return { block: "The call changed after a person was asked about it." };
    }

    const verdict =
      standing === undefined ? "allow" : verdictOf(standing.mode, call.name);

    if (standing === undefined || verdict !== "ask") {
      if (asked !== undefined) {
        await withdraw(session, asked.request, context);
      }

      return verdict === "refuse"
        ? {
            block: `This session is read only, so ${call.name} did not run. Describe the change and ask the person to change the permission mode.`,
          }
        : undefined;
    }

    const settled =
      asked === undefined
        ? undefined
        : await api.readSignal(RequestSettled, asked.request, context);

    if (settled?.kind === "value") {
      const answer = answerOf(settled.value.result);

      if (settled.value.status !== "resolved" || !answer.allow) {
        return { block: refusal(settled.value.status) };
      }

      if (answer.remember) {
        await allowForSession(open.durable, standing, call.name, context);
      }

      return;
    }

    if (await isAllowed(open.durable, standing, call.name, context)) {
      if (asked !== undefined) {
        await withdraw(session, asked.request, context);
      }

      return;
    }

    return await askPerson({ open, asked, call }, api, context);
  };

export default defineFacet((host) => {
  contribute(host, permissionsPlugin.id("gate"), (self) => {
    const { session } = self.registry(WorkerRuntime).value;
    const held = self.registry(HeldThings);
    const harness = self.registry(SessionHarness);

    self.contribute(HarnessPlugins, [
      defineExtension({
        name: permissionsPlugin.id("gate"),
        hooks: [
          hook(ToolTask, {
            beforeTool: gate(
              session,
              () => held.value,
              () => harness.value
            ),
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
        again: againWhen([read.mode], (mode) => mode),
      };
    });
  });
});

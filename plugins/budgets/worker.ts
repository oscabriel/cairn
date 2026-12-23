import type {
  Context,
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
import type {
  HookApi,
  RunEndApi,
  ToolHookCall,
} from "@earendil-works/pi-roam/v1/worker";
import {
  chord,
  defineExtension,
  GenerationTask,
  hook,
  hookTask,
  raiseAsAgents,
  RequestSettled,
  ToolTask,
  withRequestInvocation,
  WorkerBusy,
  WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import type {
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

import { UNKNOWN, waitForAnswer } from "./answer.ts";
import type { BudgetRaiseInput, SpendReport } from "./contract.ts";
import { BudgetKind, BudgetRaise, InEffect, SessionSpend } from "./contract.ts";
import { StopRun } from "./ending.ts";
import type { Outcome, Standing } from "./ledger.ts";
import {
  dropLostAsker,
  giveUpAsking,
  positionOf,
  releaseStop,
  roundEnds,
  settleAsking,
  spentOf,
  takeAsking,
  underOf,
} from "./ledger.ts";
import type { Limits, Spent } from "./line.ts";
import { isReached, raisedLine } from "./line.ts";
import { budgetsPlugin } from "./plugin.ts";
import { WaitingCalls } from "./waiting-calls.ts";

const LOOK_AGAIN_MS = 500;

const STOPPED =
  "This session's budget is spent and no more was allowed, so this did not run. Your work ends here.";

const SPENT_AGAIN =
  "The budget was reached again after a person raised it for this call, so this did not run. Make the call again to ask for more.";

const WHY = "This session reached its budget, so its agents stopped.";

type Asking = {
  under: string;
  input: BudgetRaiseInput;
};

const ASKING = budgetsPlugin.id("asking");

const ASKED = budgetsPlugin.id("asked");

interface Session {
  readonly session: SessionId;
  readonly inEffect: () => Reference<typeof InEffect>;
  readonly holding: () => Holding | null | undefined;
  readonly harness: () => OpenHarness | undefined;
}

type BudgetNow =
  | { readonly kind: "none" }
  | { readonly kind: "waiting" }
  | { readonly kind: "unreadable" }
  | { readonly kind: "known"; readonly standing: Standing };

const budgetNow = ({ holding, ...at }: Session): BudgetNow => {
  const inEffect = at.inEffect();

  if (inEffect.state.value.kind !== "live") {
    return { kind: "waiting" };
  }

  const wanted = inEffect.thing.value;

  if (wanted === null) {
    return { kind: "none" };
  }

  const nearest = holding()
    ?.things.get(BudgetKind.name)
    ?.find(({ thing }) => thing === wanted);

  if (nearest?.ref.state.value.kind !== "live") {
    return { kind: "waiting" };
  }

  const read = withTicks(
    nearest.ref as unknown as Reference<typeof BudgetKind.contract>,
    "read"
  );

  return read === undefined
    ? { kind: "unreadable" }
    : {
        kind: "known",
        standing: { thing: nearest.thing, limits: read.limits.value },
      };
};

const report = async (at: Session, context: Context): Promise<void> => {
  const { session } = at;
  const open = at.harness();

  if (open === undefined || open.closing) {
    return;
  }

  const now = budgetNow(at);
  const spent = spentOf(await open.durable.usage(context));

  const standing =
    now.kind === "known"
      ? {
          budget: now.standing.limits,
          line: (await positionOf(open.durable, now.standing, context)).line,
        }
      : null;

  const told: SpendReport = { spent, standing };

  try {
    await chord(async (ctx) => {
      await (await ctx.get(SessionSpend, { session })).report(told, ctx);
    }, context);
  } catch {}
};

const withdraw = async (
  session: SessionId,
  request: RequestId,
  context: Context
): Promise<void> => {
  try {
    await chord(async (ctx) => {
      await (
        await ctx.get(SessionRequestWrites, { session })
      ).withdraw({ request }, ctx);
    }, context);
  } catch {}
};

type Receipt = Awaited<ReturnType<typeof raiseAsAgents>>;

const raise = async (
  { input }: Asking,
  call: ToolHookCall,
  api: HookApi,
  context: Context
): Promise<Receipt> => {
  const invocation = withRequestInvocation(
    {
      conversationId: api.conversationId,
      callId: call.id,
      taskId: api.taskId,
    },
    context
  );

  return await raiseAsAgents(BudgetRaise, { input, why: WHY }, invocation);
};

const lineAfter = (
  { under, input: { proposed } }: Asking,
  now: {
    readonly spent: Spent;
    readonly line: Limits;
    readonly standing: Standing;
  }
): Limits =>
  under === underOf(now.standing)
    ? proposed
    : raisedLine(now.spent, now.line, now.standing.limits);

const gate =
  (at: Session) =>
  async (call: ToolHookCall, api: HookApi, context: Context) => {
    const now = budgetNow(at);
    const open = at.harness();

    const lookAgain = { sleep: { until: api.now() + LOOK_AGAIN_MS } };

    if (now.kind === "waiting" || open === undefined) {
      return lookAgain;
    }

    const { durable } = open;
    const asking = await api.memo<Asking>(ASKING, context);
    const asked = await api.memo<RequestId>(ASKED, context);

    const settle = async (to: Outcome): Promise<void> => {
      await settleAsking(
        durable,
        { task: api.taskId, request: asked, to },
        context
      );

      await report(at, context);
    };

    if (now.kind === "none") {
      if (asked !== undefined) {
        await withdraw(at.session, asked, context);
        await settle({ kind: "dropped" });
      }

      return;
    }

    if (now.kind === "unreadable") {
      return { block: "The agents may not read this session's budget." };
    }

    const { standing } = now;

    const { line, stopped, round, applied } = await positionOf(
      durable,
      standing,
      context
    );

    if (stopped) {
      return { block: STOPPED };
    }

    const spent = spentOf(await durable.usage(context));

    if (!isReached(spent, line)) {
      if (asked !== undefined) {
        await withdraw(at.session, asked, context);
        await settle({ kind: "dropped" });
      }

      return;
    }

    if (asked !== undefined && applied.includes(asked)) {
      return { block: SPENT_AGAIN };
    }

    if (asking !== undefined && asked !== undefined) {
      const settled = await api.readSignal(RequestSettled, asked, context);

      if (settled?.kind === "value") {
        const allowed = settled.value.status === "resolved";
        await settle(
          allowed
            ? {
                kind: "line",
                line: lineAfter(asking, { spent, line, standing }),
              }
            : { kind: "stopped" }
        );

        return allowed ? undefined : { block: STOPPED };
      }
    }

    const turn = await takeAsking(
      durable,
      { task: api.taskId, round },
      context
    );

    if (turn === "moved") {
      return lookAgain;
    }

    if (turn === "waits") {
      return { sleep: { signals: [roundEnds(round)] } };
    }

    const question = await api.memo<Asking>(
      ASKING,
      {
        under: underOf(standing),
        input: {
          spent: { ...spent },
          line: { ...line },
          proposed: { ...raisedLine(spent, line, standing.limits) },
        },
      },
      context
    );

    const receipt = await raise(question, call, api, context).catch(
      (error: unknown) => {
        if (asked === undefined) {
          throw error;
        }

        return { request: asked, status: UNKNOWN };
      }
    );

    await api.memo<RequestId>(ASKED, receipt.request, context);

    return await waitForAnswer(receipt, api, context);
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
  (at: Session, calls: WaitingCalls) =>
  async (
    call: ToolHookCall,
    _result: unknown,
    api: HookApi,
    context: Context
  ): Promise<undefined> => {
    calls.ended(api.taskId);

    const open = at.harness();

    if (open !== undefined && !open.closing) {
      await giveUpAsking(open.durable, api.taskId, context);
    }

    await closeQuestion(at.session, call, api, context).catch(() => {});
  };

const afterTools =
  (at: Session) =>
  async (
    _assistant: unknown,
    _results: unknown,
    _api: HookApi,
    context: Context
  ) => {
    await report(at, context);

    const now = budgetNow(at);
    const open = at.harness();

    if (now.kind !== "known" || open === undefined) {
      return;
    }

    const { stopped } = await positionOf(open.durable, now.standing, context);

    return stopped ? { tasks: [hookTask(StopRun, null)] } : undefined;
  };

const onRunEnd =
  (at: Session) =>
  async (_end: unknown, api: RunEndApi, context: Context): Promise<void> => {
    const open = at.harness();

    if (open === undefined || open.closing) {
      return;
    }

    const root = await open.durable.root(context);

    if (root.id === api.conversationId) {
      await releaseStop(open.durable, context);
    }

    await dropLostAsker(open.durable, context);

    await report(at, context);
  };

const wakesParkedCalls = () => hook(ToolTask, { beforeTool: async () => {} });

export default defineFacet((host) => {
  contribute(host, budgetsPlugin.id("gate"), (self) => {
    const held = self.registry(HeldThings);
    const harness = self.registry(SessionHarness);

    const runtime = self.registry(WorkerRuntime);
    const { session } = runtime.value;

    const inEffect = self.open(
      async (context) =>
        runtime.value.host.hold(InEffect, { session }, context),
      async (reference) => {
        reference.release();
      }
    );

    const at: Session = {
      session,
      inEffect: () => inEffect.value,
      holding: () => held.value,
      harness: () => harness.value,
    };

    const waiting = self.writable(0);
    const calls = new WaitingCalls((count) => {
      waiting.set(count);
    });
    self.contribute(WorkerBusy, waiting);

    self.contribute(HarnessPlugins, [
      defineExtension({
        name: budgetsPlugin.id("gate"),
        tasks: [StopRun],
        hooks: [
          hook(ToolTask, {
            beforeTool: calls.following(gate(at)),
            afterTool: afterTool(at, calls),
          }),
          hook(GenerationTask, {
            afterTools: afterTools(at),
            onRunEnd: onRunEnd(at),
          }),
        ],
      }),
    ]);

    thingHarness(self, BudgetKind, (things) => {
      const nearest = things.at(-1);

      const read =
        nearest === undefined ? undefined : withTicks(nearest.ref, "read");

      return read === undefined
        ? {}
        : {
            hooks: [wakesParkedCalls()],
            again: againAll(
              againWhen([read.limits], (limits) => limits),
              againWhen([inEffect.value.thing], (thing) => thing)
            ),
          };
    });
  });
});

import { ThreadId } from "@cairn/protocol/Ids";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { HookApi } from "@earendil-works/pi-durable";
import {
  AgentDoc,
  defineExtension,
  GenerationTask,
  hook,
  ProviderDoc,
} from "@earendil-works/pi-durable";
import { Context, Effect, FiberSet, Layer, Option, Ref, Schema } from "effect";

import { ThreadMeta } from "../brain/CairnDocs.ts";
import { ExtensionOrder } from "../brain/Extensions.ts";
import type { CairnExtension } from "../brain/Extensions.ts";
import { BridgeProvider } from "./BridgeProvider.ts";
import { BRIDGE_PROVIDER } from "./HarnessSettings.ts";

export const BRIDGE_CWD_EXTENSION = "cairn.bridge-cwd";

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

export interface BridgePlace {
  readonly sessionId: string;
  readonly cwd: string;
  readonly threadId: Option.Option<ThreadId>;
}

const placeOf = async (
  api: HookApi,
  context: ChordContext
): Promise<Option.Option<BridgePlace>> => {
  const agent = await api.snapshot(AgentDoc, api.conversationId, context);

  if (
    agent?.model?.provider !== BRIDGE_PROVIDER ||
    agent.cwd === undefined ||
    agent.cwd === ""
  ) {
    return Option.none();
  }

  const provider = await api.snapshot(ProviderDoc, api.conversationId, context);

  if (provider === undefined) {
    return Option.none();
  }

  const meta = await api.snapshot(ThreadMeta, api.conversationId, context);

  return Option.some({
    sessionId: provider.sessionId,
    cwd: agent.cwd,
    threadId: decodeThreadId(meta?.threadId),
  });
};

export const SESSIONS_PER_THREAD = 8;

export const THREADS_KEPT = 256;

export const rememberSession = (
  all: ReadonlyMap<ThreadId, ReadonlyArray<string>>,
  threadId: ThreadId,
  sessionId: string
): ReadonlyMap<ThreadId, ReadonlyArray<string>> => {
  const known = all.get(threadId) ?? [];

  if (known.at(-1) === sessionId) {
    return all;
  }

  const next = new Map(all);

  next.delete(threadId);
  next.set(
    threadId,
    [...known.filter((id) => id !== sessionId), sessionId].slice(
      -SESSIONS_PER_THREAD
    )
  );

  for (const oldest of next.keys()) {
    if (next.size <= THREADS_KEPT) {
      break;
    }

    next.delete(oldest);
  }

  return next;
};

export class BridgeCwd extends Context.Service<
  BridgeCwd,
  {
    readonly extension: CairnExtension;
    note(place: BridgePlace): Effect.Effect<void>;
    sessionsOf(threadId: ThreadId): Effect.Effect<ReadonlyArray<string>>;
  }
>()("cairn/server/models/BridgeCwdExtension/BridgeCwd") {
  static readonly layer = Layer.effect(
    BridgeCwd,
    Effect.gen(function* () {
      const bridge = yield* BridgeProvider;
      const run = yield* FiberSet.makeRuntimePromise();

      const sessions = yield* Ref.make<
        ReadonlyMap<ThreadId, ReadonlyArray<string>>
      >(new Map());

      const note = Effect.fn("BridgeCwd.note")(function* (place: BridgePlace) {
        if (Option.isNone(bridge.claude)) {
          return;
        }

        if (Option.isSome(place.threadId)) {
          const threadId = place.threadId.value;

          yield* Ref.update(sessions, (all) =>
            rememberSession(all, threadId, place.sessionId)
          );
        }

        yield* bridge.claude.value.noteConversation(place.sessionId, {
          cwd: place.cwd,
          threadId: place.threadId,
        });
      });

      const sessionsOf = (threadId: ThreadId) =>
        Effect.map(Ref.get(sessions), (all) => all.get(threadId) ?? []);

      const extension = defineExtension({
        name: BRIDGE_CWD_EXTENSION,
        hooks: [
          hook(GenerationTask, {
            beforeRequest: async (_request, api, context) => {
              const place = Option.isSome(bridge.claude)
                ? await placeOf(api, context)
                : Option.none<BridgePlace>();

              if (Option.isSome(place)) {
                await run(note(place.value));
              }
            },
          }),
        ],
      });

      return BridgeCwd.of({
        extension: { order: ExtensionOrder.bridgeCwd, extension },
        note,
        sessionsOf,
      });
    })
  );
}

import type { ThreadId } from "@cairn/domain/Ids";
import { Context, Effect, HashMap, Layer, Ref } from "effect";
import type { Option } from "effect";

import { DoneWhenCommands } from "./DoneWhenPortLive.ts";

export class DoneWhenRegistry extends Context.Service<
  DoneWhenRegistry,
  {
    register(threadId: ThreadId, command: string): Effect.Effect<void>;
    forget(threadId: ThreadId): Effect.Effect<void>;
    lookup(threadId: ThreadId): Effect.Effect<Option.Option<string>>;
  }
>()("cairn/server/ports/DoneWhenRegistry") {
  static readonly layer = Layer.effect(
    DoneWhenRegistry,
    Effect.map(Ref.make(HashMap.empty<ThreadId, string>()), (commands) =>
      DoneWhenRegistry.of({
        register: (threadId, command) =>
          Ref.update(commands, HashMap.set(threadId, command)),
        forget: (threadId) => Ref.update(commands, HashMap.remove(threadId)),
        lookup: (threadId) =>
          Effect.map(Ref.get(commands), HashMap.get(threadId)),
      })
    )
  );

  static readonly commands = Layer.effect(
    DoneWhenCommands,
    Effect.gen(function* () {
      const registry = yield* DoneWhenRegistry;

      return (threadId: ThreadId) => registry.lookup(threadId);
    })
  );
}

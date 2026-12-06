import type { CairnRpcs } from "@cairn/protocol/Rpc";
import { Layer } from "effect";
import type { Rpc, RpcGroup } from "effect/rpc";

import type { Feature } from "../Features.ts";
import { DiffHandlers } from "./DiffHandlers.ts";
import { EventHandlers } from "./EventHandlers.ts";
import { ProjectHandlers } from "./ProjectHandlers.ts";
import { SessionHandlers } from "./SessionHandlers.ts";
import { ShellHandlers } from "./ShellHandlers.ts";
import { ThreadCommandHandlers } from "./ThreadCommandHandlers.ts";
import { ThreadStreamHandlers } from "./ThreadStreamHandlers.ts";

type CairnHandler = Rpc.ToHandler<RpcGroup.Rpcs<typeof CairnRpcs>>;

export const servesEveryRpc = <E, R>(layer: Layer.Layer<CairnHandler, E, R>) =>
  layer;

export const handlersOf = (features: ReadonlyArray<Feature>) =>
  Layer.mergeAll(
    SessionHandlers,
    ShellHandlers,
    ThreadStreamHandlers.layer,
    ProjectHandlers.layer,
    ThreadCommandHandlers.layer,
    DiffHandlers.layer,
    EventHandlers,
    ...features.map((feature): Feature["handlers"] => feature.handlers)
  );

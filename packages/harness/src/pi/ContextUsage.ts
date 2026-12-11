import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai";
import {
  AgentDoc,
  DEFAULT_COMPACTION_POLICY,
} from "@earendil-works/pi-durable";
import type {
  AgentState,
  CompactionPolicy,
  CompactionSettings,
  ConversationId,
  EntryRecord,
  Harness,
  HarnessSettings,
  ModelRef,
} from "@earendil-works/pi-durable";
import { Effect, Function, Option } from "effect";

import type { LiveDelta } from "../transcript/TranscriptHub.ts";
import { durable } from "./Durable.ts";
import type { PiDurableError } from "./Durable.ts";

export type ContextDelta = Extract<LiveDelta, { readonly _tag: "Context" }>;

const ASSISTANT_ENTRY_KIND = "pi.assistant";

const UNMEASURED_STOPS: ReadonlySet<string> = new Set(["error", "aborted"]);

const countOf = (value: number): number =>
  Number.isFinite(value) && value > 0 ? Math.round(value) : 0;

export const responseTokensOf = (entry: EntryRecord): Option.Option<number> => {
  if (entry.kind !== ASSISTANT_ENTRY_KIND) {
    return Option.none();
  }

  const message = (entry.model ?? []).find(
    (candidate) => candidate.role === "assistant"
  );

  if (
    message?.role !== "assistant" ||
    UNMEASURED_STOPS.has(message.stopReason)
  ) {
    return Option.none();
  }

  const { usage } = message;
  const total =
    countOf(usage.input) +
    countOf(usage.cacheRead) +
    countOf(usage.cacheWrite) +
    countOf(usage.output);

  return total > 0 ? Option.some(total) : Option.none();
};

export const contextUsedOf = (
  entries: ReadonlyArray<EntryRecord>
): Option.Option<number> => {
  const marker = entries.findLast((entry) => entry.head !== undefined);
  const since =
    marker === undefined
      ? entries
      : entries.filter((entry) => entry.id > marker.id);
  const measured = since.findLast((entry) =>
    Option.isSome(responseTokensOf(entry))
  );

  return measured === undefined ? Option.none() : responseTokensOf(measured);
};

const compactionPolicyOf = (
  settings: HarnessSettings,
  model: ModelRef,
  conversation: CompactionSettings | undefined
): CompactionPolicy => {
  const key = `${model.provider}/${model.modelId}`;
  const { modelOverrides, ...general } = settings.compaction ?? {};
  const harness: CompactionPolicy = {
    enabled: general.enabled ?? DEFAULT_COMPACTION_POLICY.enabled,
    reserveTokens:
      general.reserveTokens ?? DEFAULT_COMPACTION_POLICY.reserveTokens,
    keepRecentTokens:
      general.keepRecentTokens ?? DEFAULT_COMPACTION_POLICY.keepRecentTokens,
    backgroundTokens:
      general.backgroundTokens ?? DEFAULT_COMPACTION_POLICY.backgroundTokens,
  };
  const ownModel = conversation?.modelOverrides?.[key];
  const layers: ReadonlyArray<Partial<CompactionPolicy> | undefined> = [
    ownModel,
    modelOverrides?.[key],
    conversation,
  ];
  const tokens = (
    name: "reserveTokens" | "keepRecentTokens" | "backgroundTokens"
  ): number =>
    layers.find((layer) => layer?.[name] !== undefined)?.[name] ??
    harness[name];
  const enabled =
    ownModel?.enabled ??
    (conversation?.enabled === false
      ? false
      : (layers.find((layer) => layer?.enabled !== undefined)?.enabled ??
        harness.enabled));

  return {
    enabled,
    reserveTokens: tokens("reserveTokens"),
    keepRecentTokens: tokens("keepRecentTokens"),
    backgroundTokens: tokens("backgroundTokens"),
  };
};

export const windowTokensOf = (
  models: Models,
  model: ModelRef
): Option.Option<number> =>
  Option.filter(
    Option.map(
      Option.fromUndefinedOr(models.getModel(model.provider, model.modelId)),
      (descriptor) => descriptor.contextWindow
    ),
    (window) => Number.isFinite(window) && window > 0
  );

export const autoCompactionAt = (
  settings: HarnessSettings,
  agent: Readonly<AgentState>,
  model: ModelRef,
  windowTokens: number
): Option.Option<number> => {
  const policy = compactionPolicyOf(settings, model, agent.compaction);

  if (!policy.enabled) {
    return Option.none();
  }

  const blocking = windowTokens - policy.reserveTokens;
  const starts =
    policy.backgroundTokens > 0 ? blocking - policy.backgroundTokens : blocking;

  return starts > 0 ? Option.some(starts) : Option.none();
};

export const contextDeltaOf = (
  usedTokens: number,
  agent: Option.Option<Readonly<AgentState>>,
  models: Models,
  settings: HarnessSettings
): ContextDelta => {
  const model = Option.flatMap(agent, (found) =>
    Option.fromUndefinedOr(found.model)
  );
  const windowTokens = Option.flatMap(model, (ref) =>
    windowTokensOf(models, ref)
  );
  const compactAt = Option.flatMap(
    Option.all({ agent, model, windowTokens }),
    (known) =>
      autoCompactionAt(settings, known.agent, known.model, known.windowTokens)
  );

  return {
    _tag: "Context",
    usedTokens,
    windowTokens: Option.getOrNull(windowTokens),
    compactAt: Option.getOrNull(compactAt),
  };
};

export interface ContextSources {
  readonly harness: Harness;
  readonly models: () => Models;
  readonly settings: HarnessSettings;
  readonly activeEntries: Effect.Effect<
    ReadonlyArray<EntryRecord>,
    PiDurableError
  >;
}

interface ContextFeed {
  used: Option.Option<number>;
  agent: Option.Option<Readonly<AgentState>>;
  heardEntries: boolean;
  heardAgent: boolean;
  joined: boolean;
  sent: string;
}

export const observeContext = Effect.fnUntraced(function* (
  sources: ContextSources,
  conversationId: ConversationId,
  offer: (delta: LiveDelta) => void
) {
  const feed: ContextFeed = {
    used: Option.none(),
    agent: Option.none(),
    heardEntries: false,
    heardAgent: false,
    joined: false,
    sent: "",
  };

  const emit = () => {
    if (!feed.joined) {
      return;
    }

    if (Option.isNone(feed.used)) {
      feed.sent = "";

      return;
    }

    const delta = contextDeltaOf(
      feed.used.value,
      feed.agent,
      sources.models(),
      sources.settings
    );
    const signature = JSON.stringify(delta);

    if (signature !== feed.sent) {
      feed.sent = signature;
      offer(delta);
    }
  };

  const heard = (entry: EntryRecord): boolean => {
    if (entry.head !== undefined) {
      feed.used = Option.none();

      return true;
    }

    const tokens = responseTokensOf(entry);

    if (Option.isSome(tokens)) {
      feed.used = tokens;
    }

    return Option.isSome(tokens);
  };

  yield* Effect.acquireRelease(
    Effect.sync(() =>
      sources.harness.observeCommits({
        advance: (publication) => {
          let changed = false;

          for (const change of publication.changes) {
            if (
              change.type === "entry" &&
              change.value.conversationId === conversationId &&
              heard(change.value)
            ) {
              changed = true;
            }
          }

          if (changed) {
            feed.heardEntries = true;
            emit();
          }
        },
        end: Function.constVoid,
      })
    ),
    (observation) =>
      Effect.sync(() => {
        observation.detach();
      })
  );

  const agent = yield* Effect.acquireRelease(
    durable(
      "observe-agent",
      async (context: ChordContext) =>
        await sources.harness.observeDoc(
          AgentDoc,
          conversationId,
          {
            advance: (call) => {
              if (call.kind === "value") {
                feed.agent = Option.some(call.value);
                feed.heardAgent = true;
                emit();
              }
            },
            end: Function.constVoid,
          },
          context
        )
    ),
    (found) =>
      Effect.sync(() => {
        found?.detach();
      })
  );

  if (!feed.heardAgent && agent !== undefined) {
    feed.agent = Option.some(agent.value);
  }

  const entries = yield* sources.activeEntries;

  if (!feed.heardEntries) {
    feed.used = contextUsedOf(entries);
  }

  feed.joined = true;
  emit();
});

import { BrainId } from "@cairn/domain/Ids";
import { Effect, Equal, Option, Schema, Stream } from "effect";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Banner } from "../../kit/Banner.ts";
import { Button, buttonDefaults } from "../../kit/Button.ts";
import { BRAIN_PROTOCOL_VERSION } from "../../queries/BrainWire.ts";
import {
  ConnectionSupervisor,
  isLive,
} from "../../queries/ConnectionSupervisor.ts";
import type { BrainConnection } from "../../queries/ConnectionSupervisor.ts";
import { PageBuild, servesThisPage } from "../../queries/PageBuild.ts";
import type { PageBuildShape } from "../../queries/PageBuild.ts";

export const ProtocolSkew = Schema.TaggedStruct("ProtocolSkew", {
  name: Schema.String,
  brainProtocol: Schema.Int,
  pageProtocol: Schema.Int,
  reloadable: Schema.Boolean,
});

export const BuildSkew = Schema.TaggedStruct("BuildSkew", {
  name: Schema.String,
});

export const BrainSkewNotice = Schema.Union([ProtocolSkew, BuildSkew]);

export type BrainSkewNotice = typeof BrainSkewNotice.Type;

const protocolSkewOf = (
  connection: BrainConnection,
  page: PageBuildShape
): Option.Option<BrainSkewNotice> =>
  Option.flatMap(connection.descriptor, (descriptor) =>
    descriptor.protocolVersion === BRAIN_PROTOCOL_VERSION
      ? Option.none()
      : Option.some(
          ProtocolSkew.make({
            name: descriptor.name,
            brainProtocol: descriptor.protocolVersion,
            pageProtocol: BRAIN_PROTOCOL_VERSION,
            reloadable: servesThisPage(page, connection.target),
          })
        )
  );

const buildSkewOf = (
  connection: BrainConnection,
  page: PageBuildShape
): Option.Option<BrainSkewNotice> =>
  isLive(connection) &&
  servesThisPage(page, connection.target) &&
  Option.isSome(page.build) &&
  Option.isSome(connection.build) &&
  page.build.value !== connection.build.value
    ? Option.some(
        BuildSkew.make({
          name: Option.match(connection.descriptor, {
            onNone: () => connection.entry.name,
            onSome: (descriptor) => descriptor.name,
          }),
        })
      )
    : Option.none();

export const brainSkewOf = (
  connection: BrainConnection,
  page: PageBuildShape
): Option.Option<BrainSkewNotice> =>
  Option.orElse(protocolSkewOf(connection, page), () =>
    buildSkewOf(connection, page)
  );

export const brainSkewTitle = (skew: BrainSkewNotice): string => {
  if (skew._tag === "BuildSkew") {
    return `Cairn on ${skew.name} was updated after this page loaded.`;
  }

  return skew.brainProtocol > skew.pageProtocol
    ? `${skew.name} runs a newer Cairn than this page.`
    : `${skew.name} runs an older Cairn than this page.`;
};

export const brainSkewDetail = (skew: BrainSkewNotice): string => {
  if (skew._tag === "BuildSkew") {
    return "Reload to load the page it serves now.";
  }

  const versions = `The brain speaks protocol ${String(skew.brainProtocol)} and this page speaks ${String(skew.pageProtocol)}, so this page does not connect to it.`;

  if (skew.reloadable) {
    return `${versions} Reload to load the page the brain serves.`;
  }

  return skew.brainProtocol > skew.pageProtocol
    ? `${versions} Update the Cairn that serves this page, then reload.`
    : `${versions} Update Cairn on that brain, then reconnect.`;
};

const reloadableSkew = (skew: BrainSkewNotice): boolean =>
  skew._tag === "BuildSkew" || skew.reloadable;

export const BrainSkewProps = Schema.Struct({ brainId: BrainId });

export type BrainSkewProps = typeof BrainSkewProps.Type;

export const BrainSkewMessage = UiSchema.TaggedEnum({
  ChangedSkew: { skew: Schema.Option(BrainSkewNotice) },
  PressedReload: {},
});

export type BrainSkewMessage = typeof BrainSkewMessage.Type;

export const BrainSkewModel = Schema.Struct({
  skew: Schema.Option(BrainSkewNotice),
});

export type BrainSkewModel = typeof BrainSkewModel.Type;

export const BRAIN_SKEW_SUBSCRIPTION = "brain-skew";

export const ReloadPage = Command.make(
  "BrainSkew.ReloadPage",
  { args: {} },
  () =>
    Effect.sync(() => {
      globalThis.location.reload();

      return Component.noop;
    })
);

export const brainSkewChanges = (
  brainId: BrainId
): Stream.Stream<Option.Option<BrainSkewNotice>, never, ConnectionSupervisor> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const supervisor = yield* ConnectionSupervisor;
      const page = yield* PageBuild;

      return supervisor.changes.pipe(
        Stream.map((connections) =>
          Option.flatMap(
            Option.fromUndefinedOr(connections.get(brainId)),
            (connection) => brainSkewOf(connection, page)
          )
        ),
        Stream.changesWith((left: Option.Option<BrainSkewNotice>, right) =>
          Equal.equals(left, right)
        )
      );
    })
  );

const skewChanges = (brainId: BrainId) =>
  Subscription.make(BRAIN_SKEW_SUBSCRIPTION, brainId, (key) =>
    brainSkewChanges(key).pipe(
      Stream.map((skew) => BrainSkewMessage.ChangedSkew({ skew }))
    )
  );

export const BrainSkew = Html.component({
  name: "BrainSkew",
  props: BrainSkewProps,
  model: BrainSkewModel,
  message: BrainSkewMessage,
}).make({
  init: () => ({ skew: Option.none() }),
  update: {
    ChangedSkew: ($, { skew }) => $.evolve({ skew }),
    PressedReload: ($) => $.run(ReloadPage.make()),
  },
  subscriptions: ($) => [skewChanges($.props.brainId)],
  view: (h, model) =>
    h.div
      .attr("data-slot", "brain-skew")
      .class(
        Option.isNone(model.skew) ? "hidden" : "px-(--space-4) pt-(--space-2)"
      )
      .children(
        Option.match(model.skew, {
          onNone: () => null,
          onSome: (skew) =>
            Banner(h, {
              tone: skew._tag === "BuildSkew" ? "waiting" : "failed",
              mark: Option.none(),
              title: brainSkewTitle(skew),
              detail: Option.some(brainSkewDetail(skew)),
              actions: reloadableSkew(skew)
                ? [
                    Button(
                      h,
                      {
                        ...buttonDefaults<BrainSkewMessage>(),
                        size: "small",
                        onPress: Option.some(BrainSkewMessage.PressedReload()),
                      },
                      ["Reload"]
                    ),
                  ]
                : [],
            }),
        })
      ),
});

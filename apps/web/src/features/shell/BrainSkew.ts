import { BrainId } from "@cairn/domain/Ids";
import { Effect, Equal, Option, Schema, Stream } from "effect";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Banner } from "../../kit/Banner.ts";
import { Button, buttonDefaults } from "../../kit/Button.ts";
import { BRAIN_PROTOCOL_VERSION } from "../../queries/BrainWire.ts";
import { ConnectionSupervisor } from "../../queries/ConnectionSupervisor.ts";
import type { BrainConnection } from "../../queries/ConnectionSupervisor.ts";
import { PageBuild, servesThisPage } from "../../queries/PageBuild.ts";
import type { PageBuildShape } from "../../queries/PageBuild.ts";

export const ProtocolSkew = Schema.Struct({
  name: Schema.String,
  brainProtocol: Schema.Int,
  pageProtocol: Schema.Int,
  reloadable: Schema.Boolean,
});

export type ProtocolSkew = typeof ProtocolSkew.Type;

export const protocolSkewOf = (
  connection: BrainConnection,
  page: PageBuildShape
): Option.Option<ProtocolSkew> =>
  Option.flatMap(connection.descriptor, (descriptor) =>
    descriptor.protocolVersion === BRAIN_PROTOCOL_VERSION
      ? Option.none()
      : Option.some({
          name: descriptor.name,
          brainProtocol: descriptor.protocolVersion,
          pageProtocol: BRAIN_PROTOCOL_VERSION,
          reloadable:
            descriptor.protocolVersion > BRAIN_PROTOCOL_VERSION ||
            servesThisPage(page, connection.target),
        })
  );

export const protocolSkewTitle = (skew: ProtocolSkew): string =>
  skew.brainProtocol > skew.pageProtocol
    ? `${skew.name} runs a newer Cairn than this page.`
    : `${skew.name} runs an older Cairn than this page.`;

export const protocolSkewDetail = (skew: ProtocolSkew): string => {
  const versions = `The brain speaks protocol ${String(skew.brainProtocol)} and this page speaks ${String(skew.pageProtocol)}, so what this page shows or sends may be wrong.`;

  if (skew.reloadable) {
    return `${versions} Reload to load the page the brain serves.`;
  }

  return `${versions} Update Cairn on that brain, then reconnect.`;
};

export const BrainSkewProps = Schema.Struct({ brainId: BrainId });

export type BrainSkewProps = typeof BrainSkewProps.Type;

export const BrainSkewMessage = UiSchema.TaggedEnum({
  ChangedSkew: { skew: Schema.Option(ProtocolSkew) },
  PressedReload: {},
});

export type BrainSkewMessage = typeof BrainSkewMessage.Type;

export const BrainSkewModel = Schema.Struct({
  skew: Schema.Option(ProtocolSkew),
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
): Stream.Stream<Option.Option<ProtocolSkew>, never, ConnectionSupervisor> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const supervisor = yield* ConnectionSupervisor;
      const page = yield* PageBuild;

      return supervisor.changes.pipe(
        Stream.map((connections) =>
          Option.flatMap(
            Option.fromUndefinedOr(connections.get(brainId)),
            (connection) => protocolSkewOf(connection, page)
          )
        ),
        Stream.changesWith((left: Option.Option<ProtocolSkew>, right) =>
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
              tone: "failed",
              mark: Option.none(),
              title: protocolSkewTitle(skew),
              detail: Option.some(protocolSkewDetail(skew)),
              actions: skew.reloadable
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

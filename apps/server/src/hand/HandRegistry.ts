import {
  Hand,
  handConfigOf,
  RecordHandStatus,
  SeedHand,
} from "@cairn/domain/aggregates/Hand";
import type { HandState, RegisteredHand } from "@cairn/domain/aggregates/Hand";
import type { HandStatus } from "@cairn/domain/HandStatus";
import { BRAIN_KEY } from "@cairn/domain/Ids";
import { HandName, Title } from "@cairn/domain/Types";
import type { HandPath } from "@cairn/domain/Types";
import { MachinesView } from "@cairn/domain/views/MachinesView";
import { Context, DateTime, Duration, Effect, Layer, Option } from "effect";

import { BrainConfig } from "../config/BrainConfig.ts";
import { DomainAccess } from "../model/DomainAccess.ts";
import { HandProbe } from "./HandProbe.ts";
import type { FolderFinding } from "./HandProbe.ts";

const FRESH_FOR = Duration.minutes(1);

const SEEN_AT_ONCE = 8;

export interface NamedHand {
  readonly name: HandName;
  readonly hand: RegisteredHand;
}

export interface CheckedHand extends NamedHand {
  readonly status: HandStatus;
  readonly folder: FolderFinding;
}

const isFresh = (status: HandStatus, now: DateTime.Utc): boolean =>
  Option.exists(status.checkedAt, (checkedAt) =>
    Duration.isLessThan(DateTime.distance(checkedAt, now), FRESH_FOR)
  );

export class HandRegistry extends Context.Service<
  HandRegistry,
  {
    readonly seed: Effect.Effect<void>;
    readonly list: Effect.Effect<ReadonlyArray<NamedHand>>;
    find(name: HandName): Effect.Effect<HandState>;
    check(
      named: NamedHand,
      folder: Option.Option<HandPath>
    ): Effect.Effect<CheckedHand>;
    readonly listFresh: Effect.Effect<ReadonlyArray<NamedHand>>;
  }
>()("cairn/server/hand/HandRegistry") {
  static readonly layerNoDeps = Layer.effect(
    HandRegistry,
    Effect.gen(function* () {
      const { hands: configured } = yield* BrainConfig;
      const domain = yield* DomainAccess;
      const probe = yield* HandProbe;

      const find = (name: HandName) =>
        domain.run(
          Effect.gen(function* () {
            const hands = yield* Hand;

            return yield* hands.get(name);
          })
        );

      const seed = Effect.forEach(
        Object.entries(configured),
        ([key, config]) =>
          Effect.gen(function* () {
            const hand = HandName.make(key);

            if ((yield* find(hand))._tag !== "Absent") {
              return;
            }

            yield* domain.run(
              Effect.gen(function* () {
                const hands = yield* Hand;

                yield* hands.send(
                  new SeedHand({ hand, title: Title.make(key), config }),
                  { commandId: `hand-seed:${hand}` }
                );
              })
            );
            yield* Effect.logInfo("took up a hand from brain.json").pipe(
              Effect.annotateLogs({ event: "hand.seeded", hand })
            );
          }),
        { discard: true }
      ).pipe(Effect.orDie);

      const list = Effect.gen(function* () {
        const view = yield* domain.run(
          Effect.gen(function* () {
            const machines = yield* MachinesView;

            return yield* machines.get(BRAIN_KEY);
          })
        );
        const names = new Set([
          ...Object.keys(configured).map((key) => HandName.make(key)),
          ...Option.match(view, {
            onNone: () => [],
            onSome: ({ hands }) => hands.map(({ name }) => name),
          }),
        ]);
        const found = yield* Effect.forEach(names, (name) =>
          Effect.map(find(name), (hand) => ({ name, hand }))
        );

        return found.flatMap(({ name, hand }) =>
          hand._tag === "Registered" ? [{ name, hand }] : []
        );
      }).pipe(Effect.orDie);

      const check = Effect.fn("HandRegistry.check")(function* (
        { name, hand }: NamedHand,
        folder: Option.Option<HandPath>
      ) {
        const config = handConfigOf(hand);
        const { report, folder: found } = yield* probe.check(config, folder);
        const status: HandStatus = {
          ...report,
          checkedAt: Option.some(yield* DateTime.now),
        };

        yield* domain
          .run(
            Effect.gen(function* () {
              const hands = yield* Hand;

              yield* hands.send(
                new RecordHandStatus({ hand: name, config, report })
              );
            })
          )
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("could not record a hand's status", cause).pipe(
                Effect.annotateLogs({ hand: name })
              )
            )
          );
        yield* Effect.logInfo("checked a hand").pipe(
          Effect.annotateLogs({
            event: "hand.checked",
            hand: name,
            reach: report.reach,
            runtime: report.runtime,
            agent: report.agent.state,
          })
        );

        return { name, hand: { ...hand, status }, status, folder: found };
      });

      const listFresh = Effect.gen(function* () {
        const now = yield* DateTime.now;

        return yield* Effect.forEach(
          yield* list,
          (named) =>
            isFresh(named.hand.status, now)
              ? Effect.succeed(named)
              : check(named, Option.none()),
          { concurrency: SEEN_AT_ONCE }
        );
      });

      return HandRegistry.of({ seed, list, find, check, listFresh });
    })
  );

  static readonly layer = HandRegistry.layerNoDeps.pipe(
    Layer.provide(Layer.mergeAll(HandProbe.layer, DomainAccess.layer))
  );
}

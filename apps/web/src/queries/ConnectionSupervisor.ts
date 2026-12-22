import type { BrainId } from "@cairn/domain/Ids";
import { BRAIN_PROTOCOL_VERSION } from "@cairn/domain/wire/Access";
import type { AuthDescriptor, BrainHealth } from "@cairn/domain/wire/Access";
import {
  Clock,
  Context,
  Duration,
  Effect,
  Equal,
  Exit,
  FiberMap,
  Layer,
  Option,
  Queue,
  Ref,
  Schema,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import type { Redacted } from "effect";

import { BrainCatalog, isLoopbackHost } from "../domain/BrainCatalog.ts";
import type { BrainEntry } from "../domain/BrainCatalog.ts";
import { BrainClock } from "./BrainClock.ts";
import type { BrainRequestReason, BrainTarget } from "./BrainHttp.ts";
import { BrainHttp, BrainRequestFailed } from "./BrainHttp.ts";
import { BrainApiTransport, mountBrainUi } from "./CairnUi.ts";
import type { BrainServices } from "./CairnUi.ts";
import { HeldWebSocket } from "./HeldWebSocket.ts";
import type { BrainGate } from "./HeldWebSocket.ts";
import { reloadIfStale } from "./PageBuild.ts";

export const ConnectionState = Schema.Literals([
  "connecting",
  "live",
  "reconnecting",
  "unauthenticated",
  "offline",
]);

export type ConnectionState = typeof ConnectionState.Type;

export const ConnectionProblem = Schema.Literals([
  "unreachable",
  "no_network",
  "brain_mismatch",
  "unauthenticated",
  "forbidden",
  "refused",
  "malformed",
  "protocol_mismatch",
]);

export type ConnectionProblem = typeof ConnectionProblem.Type;

export interface BrainConnection {
  readonly entry: BrainEntry;
  readonly target: BrainTarget;
  readonly state: ConnectionState;
  readonly problem: Option.Option<ConnectionProblem>;
  readonly descriptor: Option.Option<AuthDescriptor>;
  readonly build: Option.Option<string>;
  readonly services: Option.Option<Context.Context<BrainServices>>;
  readonly mount: number;
}

export const HEALTH_INTERVAL = Duration.seconds(20);

export const PROBE_LIMIT = Duration.seconds(10);

export const RECONNECT_BASE = Duration.seconds(1);

export const RECONNECT_CAP = Duration.seconds(30);

export const reconnectDelay = (attempt: number): Duration.Duration =>
  Duration.min(
    Duration.times(RECONNECT_BASE, 2 ** Math.min(attempt, 16)),
    RECONNECT_CAP
  );

export const ConnectionWake = Context.Reference<Stream.Stream<unknown>>(
  "cairn/web/queries/ConnectionSupervisor/ConnectionWake",
  {
    defaultValue: () =>
      "document" in globalThis
        ? Stream.mergeAll(
            [
              Stream.fromEventListener(globalThis, "online"),
              Stream.fromEventListener(globalThis, "focus"),
              Stream.fromEventListener(
                globalThis.document,
                "visibilitychange"
              ).pipe(
                Stream.filter(
                  () => globalThis.document.visibilityState === "visible"
                )
              ),
            ],
            { concurrency: "unbounded" }
          )
        : Stream.never,
  }
);

export interface DeviceNetworkReport {
  readonly online: Effect.Effect<boolean>;
  readonly changes: Stream.Stream<boolean>;
}

export const DeviceNetwork = Context.Reference<DeviceNetworkReport>(
  "cairn/web/queries/ConnectionSupervisor/DeviceNetwork",
  {
    defaultValue: () =>
      "document" in globalThis
        ? {
            online: Effect.sync(() => globalThis.navigator.onLine),
            changes: Stream.merge(
              Stream.fromEventListener(globalThis, "online").pipe(
                Stream.as(true)
              ),
              Stream.fromEventListener(globalThis, "offline").pipe(
                Stream.as(false)
              )
            ),
          }
        : { online: Effect.succeed(true), changes: Stream.never },
  }
);

export class BrainNotLive extends Schema.TaggedError<BrainNotLive>()(
  "BrainNotLive",
  { brainId: Schema.String, state: Schema.Option(ConnectionState) }
) {}

export type Connections = ReadonlyMap<BrainId, BrainConnection>;

interface Mounted {
  readonly generation: number;
  readonly scope: Option.Option<Scope.Closeable>;
}

const PROBLEM_OF_REASON: Readonly<
  Record<BrainRequestReason, ConnectionProblem>
> = {
  unreachable: "unreachable",
  unauthenticated: "unauthenticated",
  forbidden: "forbidden",
  refused: "refused",
  malformed: "malformed",
  invalid_input: "malformed",
  timeout: "unreachable",
};

const problemOf = (failed: BrainRequestFailed): ConnectionProblem =>
  PROBLEM_OF_REASON[failed.reason];

const answeredInTime = <A>(
  operation: BrainRequestFailed["operation"],
  asked: Effect.Effect<A, BrainRequestFailed>
): Effect.Effect<A, BrainRequestFailed> =>
  Effect.timeoutOrElse(asked, {
    duration: PROBE_LIMIT,
    orElse: () =>
      Effect.fail(
        new BrainRequestFailed({
          operation,
          reason: "unreachable",
          status: Option.none(),
          code: Option.none(),
          detail: Option.some("The brain did not answer in time."),
        })
      ),
  });

const closeScope = (scope: Option.Option<Scope.Closeable>) =>
  Option.match(scope, {
    onNone: () => Effect.void,
    onSome: (open) => Scope.close(open, Exit.void),
  });

const targetOf = (
  entry: BrainEntry,
  token: Option.Option<Redacted.Redacted>
): BrainTarget => ({ baseUrl: entry.url, token });

const sameAccess = (left: BrainTarget, right: BrainTarget): boolean =>
  left.baseUrl === right.baseUrl && Equal.equals(left.token, right.token);

const servicesFor = (
  known: Option.Option<BrainConnection>,
  target: BrainTarget
): Option.Option<BrainConnection> =>
  Option.filter(
    known,
    (connection) =>
      Option.isSome(connection.services) &&
      sameAccess(connection.target, target)
  );

const isLoopback = (target: BrainTarget): boolean =>
  isLoopbackHost(new URL(target.baseUrl).hostname);

const isAuthProblem = (problem: ConnectionProblem): boolean =>
  problem === "unauthenticated" || problem === "forbidden";

const stateOfProblem = (problem: ConnectionProblem): ConnectionState =>
  isAuthProblem(problem) ? "unauthenticated" : "offline";

const endsRecovery = (problem: ConnectionProblem): boolean =>
  problem === "brain_mismatch" ||
  problem === "no_network" ||
  problem === "protocol_mismatch";

const waitingState = (problem: ConnectionProblem): ConnectionState =>
  problem === "no_network" ? "offline" : "reconnecting";

const answers = (current: Connections, brainId: BrainId): boolean =>
  current.get(brainId)?.state === "live";

const keepsServices = (problem: ConnectionProblem): boolean =>
  !isAuthProblem(problem) &&
  problem !== "brain_mismatch" &&
  problem !== "protocol_mismatch";

const isRecoverable = (connection: BrainConnection): boolean =>
  (connection.state === "offline" || connection.state === "reconnecting") &&
  !Option.contains(connection.problem, "brain_mismatch");

type Probe =
  | {
      readonly _tag: "Answered";
      readonly descriptor: AuthDescriptor;
      readonly health: BrainHealth;
    }
  | {
      readonly _tag: "Failed";
      readonly problem: ConnectionProblem;
      readonly descriptor: Option.Option<AuthDescriptor>;
      readonly health: Option.Option<BrainHealth>;
    };

export const isLive = (connection: BrainConnection): boolean =>
  connection.state === "live" && Option.isSome(connection.services);

export class ConnectionSupervisor extends Context.Service<
  ConnectionSupervisor,
  {
    connect(entry: BrainEntry): Effect.Effect<BrainConnection>;
    reconnect(brainId: BrainId): Effect.Effect<Option.Option<BrainConnection>>;
    disconnect(brainId: BrainId): Effect.Effect<void>;
    report(brainId: BrainId, failed: BrainRequestFailed): Effect.Effect<void>;
    readonly checkAll: Effect.Effect<void>;
    readonly connectAll: Effect.Effect<ReadonlyArray<BrainConnection>>;
    get(brainId: BrainId): Effect.Effect<Option.Option<BrainConnection>>;
    readonly list: Effect.Effect<ReadonlyArray<BrainConnection>>;
    readonly changes: Stream.Stream<Connections>;
    run<A, E>(
      brainId: BrainId,
      effect: Effect.Effect<A, E, BrainServices>
    ): Effect.Effect<A, E | BrainNotLive>;
  }
>()("cairn/web/queries/ConnectionSupervisor") {
  static readonly layerNoDeps = Layer.effect(
    ConnectionSupervisor,
    Effect.gen(function* () {
      const catalog = yield* BrainCatalog;
      const http = yield* BrainHttp;
      const outer =
        yield* Effect.context<
          Layer.Services<ReturnType<typeof mountBrainUi>>
        >();
      const connections = yield* SubscriptionRef.make<Connections>(new Map());
      const mounted = yield* Ref.make<ReadonlyMap<BrainId, Mounted>>(new Map());
      const recoveries = yield* FiberMap.make<BrainId>();
      const supervision = yield* Effect.scope;
      const wake = yield* ConnectionWake;
      const network = yield* DeviceNetwork;
      const wakes = yield* Queue.sliding<true>(1);
      const transport = yield* BrainApiTransport;
      const brainClock = yield* BrainClock;

      const publish = (connection: BrainConnection) =>
        SubscriptionRef.update(
          connections,
          (current) =>
            new Map([...current, [connection.entry.brainId, connection]])
        );

      const forget = (brainId: BrainId) =>
        SubscriptionRef.update(
          connections,
          (current) =>
            new Map([...current].filter(([known]) => known !== brainId))
        );

      const get = (brainId: BrainId) =>
        Effect.map(SubscriptionRef.get(connections), (current) =>
          Option.fromUndefinedOr(current.get(brainId))
        );

      const claim = (brainId: BrainId) =>
        Ref.modify(
          mounted,
          (
            current
          ): readonly [
            {
              readonly generation: number;
              readonly previous: Option.Option<Scope.Closeable>;
            },
            ReadonlyMap<BrainId, Mounted>,
          ] => {
            const previous = current.get(brainId);
            const generation = (previous?.generation ?? 0) + 1;

            return [
              {
                generation,
                previous: Option.flatMap(
                  Option.fromUndefinedOr(previous),
                  (found) => found.scope
                ),
              },
              new Map([
                ...current,
                [brainId, { generation, scope: Option.none() }],
              ]),
            ];
          }
        );

      const settle = (
        brainId: BrainId,
        generation: number,
        scope: Option.Option<Scope.Closeable>
      ) =>
        Ref.modify(
          mounted,
          (current): readonly [boolean, ReadonlyMap<BrainId, Mounted>] => {
            const known = current.get(brainId);

            if (known === undefined || known.generation !== generation) {
              return [false, current];
            }

            return [
              true,
              new Map([...current, [brainId, { generation, scope }]]),
            ];
          }
        );

      const generationOf = (brainId: BrainId) =>
        Effect.map(
          Ref.get(mounted),
          (current) => current.get(brainId)?.generation ?? 0
        );

      const unmount = (brainId: BrainId) =>
        Effect.flatMap(claim(brainId), ({ previous }) => closeScope(previous));

      const gateOf = (brainId: BrainId): BrainGate => ({
        isOpen: () => answers(SubscriptionRef.getUnsafe(connections), brainId),
        opened: SubscriptionRef.changes(connections).pipe(
          Stream.filter((current) => answers(current, brainId)),
          Stream.take(1),
          Stream.runDrain
        ),
      });

      const heldTransport =
        (brainId: BrainId) =>
        (target: BrainTarget): ReturnType<typeof transport> =>
          transport(target).pipe(Layer.provide(HeldWebSocket(gateOf(brainId))));

      const withoutNetwork = (target: BrainTarget) =>
        Effect.map(network.online, (online) => !online && !isLoopback(target));

      const blame = Effect.fnUntraced(function* (
        target: BrainTarget,
        problem: ConnectionProblem
      ): Effect.fn.Return<ConnectionProblem> {
        return problem === "unreachable" && (yield* withoutNetwork(target))
          ? "no_network"
          : problem;
      });

      const probe = Effect.fnUntraced(function* (
        brainId: BrainId,
        target: BrainTarget,
        heedNetwork: boolean
      ): Effect.fn.Return<Probe> {
        if (heedNetwork && (yield* withoutNetwork(target))) {
          return {
            _tag: "Failed",
            problem: "no_network",
            descriptor: Option.none(),
            health: Option.none(),
          };
        }

        const askedAtMs = yield* Clock.currentTimeMillis;
        const probed = yield* Effect.all(
          [
            answeredInTime("fetchDescriptor", http.fetchDescriptor(target)),
            Effect.zipWith(
              answeredInTime("fetchHealth", http.fetchHealth(target)),
              Clock.currentTimeMillis,
              (health, answeredAtMs) => ({ health, answeredAtMs })
            ),
          ],
          { concurrency: 2 }
        ).pipe(Effect.result);

        if (probed._tag === "Failure") {
          return {
            _tag: "Failed",
            problem: yield* blame(target, problemOf(probed.failure)),
            descriptor: Option.none(),
            health: Option.none(),
          };
        }

        const [descriptor, { health, answeredAtMs }] = probed.success;

        if (descriptor.brainId !== brainId || health.brainId !== brainId) {
          return {
            _tag: "Failed",
            problem: "brain_mismatch",
            descriptor: Option.some(descriptor),
            health: Option.none(),
          };
        }

        const whoami = yield* answeredInTime(
          "whoami",
          http.whoami(target)
        ).pipe(Effect.result);

        if (whoami._tag === "Failure") {
          return {
            _tag: "Failed",
            problem: yield* blame(target, problemOf(whoami.failure)),
            descriptor: Option.some(descriptor),
            health: Option.none(),
          };
        }

        if (Option.isSome(health.time)) {
          yield* brainClock.record(brainId, {
            brainMs: health.time.value,
            askedAtMs,
            answeredAtMs,
          });
        }

        if (
          descriptor.protocolVersion !== BRAIN_PROTOCOL_VERSION ||
          health.protocolVersion !== BRAIN_PROTOCOL_VERSION
        ) {
          return {
            _tag: "Failed",
            problem: "protocol_mismatch",
            descriptor: Option.some(descriptor),
            health: Option.some(health),
          };
        }

        return { _tag: "Answered", descriptor, health };
      });

      const report = (
        brainId: BrainId,
        failed: BrainRequestFailed
      ): Effect.Effect<void> =>
        Effect.asVoid(
          Effect.forkIn(handleFailure(brainId, failed), supervision)
        );

      const resume = Effect.fnUntraced(function* (
        known: BrainConnection,
        entry: BrainEntry,
        opening: ConnectionState,
        heedNetwork: boolean
      ): Effect.fn.Return<BrainConnection> {
        const { brainId } = entry;
        const generation = yield* generationOf(brainId);
        const base: BrainConnection = {
          ...known,
          entry,
          state: opening,
          problem: Option.none(),
        };

        yield* publish(base);

        const answer = yield* probe(brainId, known.target, heedNetwork);
        const stillMounted = (yield* generationOf(brainId)) === generation;

        if (answer._tag === "Answered") {
          const live: BrainConnection = {
            ...base,
            state: "live",
            descriptor: Option.some(answer.descriptor),
            build: answer.health.build,
          };

          if (stillMounted) {
            yield* publish(live);
          }

          return live;
        }

        const kept = keepsServices(answer.problem);
        const failed: BrainConnection = {
          ...base,
          state: stateOfProblem(answer.problem),
          problem: Option.some(answer.problem),
          descriptor: Option.orElse(answer.descriptor, () => known.descriptor),
          services: kept ? known.services : Option.none(),
        };

        if (!stillMounted) {
          return failed;
        }

        if (!kept) {
          yield* unmount(brainId);
        }

        yield* publish(failed);

        return failed;
      });

      const establish = Effect.fnUntraced(function* (
        entry: BrainEntry,
        opening: ConnectionState,
        heedNetwork: boolean
      ): Effect.fn.Return<BrainConnection> {
        const { brainId } = entry;
        const before = yield* get(brainId);
        const target = targetOf(entry, yield* catalog.tokenOf(brainId));
        const reusable = servicesFor(before, target);

        if (Option.isSome(reusable)) {
          return yield* resume(reusable.value, entry, opening, heedNetwork);
        }

        const { generation, previous } = yield* claim(brainId);

        yield* closeScope(previous);

        const base: BrainConnection = {
          entry,
          target,
          state: opening,
          problem: Option.none(),
          descriptor: Option.none(),
          build: Option.none(),
          services: Option.none(),
          mount: Option.match(before, {
            onNone: () => 0,
            onSome: (known) => known.mount,
          }),
        };

        yield* publish(base);

        const answer = yield* probe(brainId, target, heedNetwork);

        if (answer._tag === "Failed") {
          const failed: BrainConnection = {
            ...base,
            state: stateOfProblem(answer.problem),
            problem: Option.some(answer.problem),
            descriptor: answer.descriptor,
          };

          if (yield* settle(brainId, generation, Option.none())) {
            yield* publish(failed);
          }

          return failed;
        }

        const scope = yield* Scope.make();
        const services = yield* Layer.buildWithScope(
          mountBrainUi(target, (failed) => report(brainId, failed)),
          scope
        ).pipe(
          Effect.provideContext(
            Context.add(outer, BrainApiTransport, heldTransport(brainId))
          )
        );
        const live: BrainConnection = {
          ...base,
          state: "live",
          descriptor: Option.some(answer.descriptor),
          build: answer.health.build,
          services: Option.some(services),
          mount: generation,
        };

        if (!(yield* settle(brainId, generation, Option.some(scope)))) {
          yield* Scope.close(scope, Exit.void);

          return live;
        }

        yield* publish(live);

        return live;
      });

      const deauthorize = Effect.fnUntraced(function* (
        brainId: BrainId,
        problem: ConnectionProblem
      ): Effect.fn.Return<void> {
        yield* FiberMap.remove(recoveries, brainId);
        yield* unmount(brainId);

        const current = yield* get(brainId);

        if (Option.isSome(current)) {
          yield* publish({
            ...current.value,
            state: "unauthenticated",
            problem: Option.some(problem),
            services: Option.none(),
          });
        }
      });

      const recover = Effect.fnUntraced(function* (
        brainId: BrainId,
        immediate: boolean
      ): Effect.fn.Return<void> {
        const first = yield* get(brainId);

        if (Option.isNone(first)) {
          return;
        }

        const wasLive =
          first.value.state === "live" || first.value.state === "reconnecting";

        if (first.value.state === "live") {
          const problem = yield* blame(first.value.target, "unreachable");

          yield* publish({
            ...first.value,
            state: waitingState(problem),
            problem: Option.some(problem),
          });
        }

        let attempt = 0;

        while (true) {
          if (!(immediate && attempt === 0)) {
            yield* Effect.sleep(reconnectDelay(attempt));
          }

          attempt += 1;

          const entry = yield* catalog.find(brainId);
          const current = yield* get(brainId);

          if (Option.isNone(entry) || Option.isNone(current)) {
            return;
          }

          const target = targetOf(entry.value, yield* catalog.tokenOf(brainId));
          const answer = yield* probe(brainId, target, true);

          if (answer._tag === "Answered") {
            yield* reloadIfStale(target, answer.health);

            if (Option.isSome(servicesFor(current, target))) {
              yield* publish({
                ...current.value,
                state: "live",
                problem: Option.none(),
                descriptor: Option.some(answer.descriptor),
                build: answer.health.build,
              });

              return;
            }

            yield* establish(entry.value, "reconnecting", true);

            return;
          }

          if (Option.isSome(answer.health)) {
            yield* reloadIfStale(target, answer.health.value);
          }

          if (isAuthProblem(answer.problem)) {
            yield* deauthorize(brainId, answer.problem);

            return;
          }

          const keep = keepsServices(answer.problem);

          if (!keep && Option.isSome(current.value.services)) {
            yield* unmount(brainId);
          }

          yield* publish({
            ...current.value,
            state: keep && wasLive ? waitingState(answer.problem) : "offline",
            problem: Option.some(answer.problem),
            descriptor: Option.orElse(
              answer.descriptor,
              () => current.value.descriptor
            ),
            services: keep ? current.value.services : Option.none(),
          });

          if (endsRecovery(answer.problem)) {
            return;
          }
        }
      });

      const startRecovery = (
        brainId: BrainId,
        immediate: boolean
      ): Effect.Effect<void> =>
        Effect.asVoid(
          FiberMap.run(recoveries, brainId, recover(brainId, immediate), {
            onlyIfMissing: !immediate,
          })
        );

      const handleFailure = (
        brainId: BrainId,
        failed: BrainRequestFailed
      ): Effect.Effect<void> =>
        Effect.gen(function* () {
          const problem = problemOf(failed);

          if (isAuthProblem(problem)) {
            yield* deauthorize(brainId, problem);

            return;
          }

          const current = yield* get(brainId);

          if (
            problem === "unreachable" &&
            Option.exists(current, (connection) => connection.state === "live")
          ) {
            yield* startRecovery(brainId, false);
          }
        });

      const heard = Effect.fnUntraced(function* (
        brainId: BrainId,
        health: BrainHealth
      ) {
        if (health.protocolVersion !== BRAIN_PROTOCOL_VERSION) {
          yield* startRecovery(brainId, true);

          return;
        }

        const current = yield* get(brainId);

        if (
          Option.isSome(current) &&
          isLive(current.value) &&
          !Equal.equals(current.value.build, health.build)
        ) {
          yield* publish({ ...current.value, build: health.build });
        }
      });

      const check = (connection: BrainConnection, woken: boolean) =>
        Effect.gen(function* () {
          const { brainId } = connection.entry;

          if (isLive(connection)) {
            const whoami = yield* answeredInTime(
              "whoami",
              http.whoami(connection.target)
            ).pipe(Effect.result);

            if (whoami._tag === "Failure") {
              yield* handleFailure(brainId, whoami.failure);

              return;
            }

            const health = yield* answeredInTime(
              "fetchHealth",
              http.fetchHealth(connection.target)
            ).pipe(Effect.option);

            if (Option.isSome(health)) {
              yield* heard(brainId, health.value);
            }

            return;
          }

          if (isRecoverable(connection)) {
            yield* startRecovery(brainId, woken);
          }
        });

      const sweep = (woken: boolean) =>
        Effect.flatMap(SubscriptionRef.get(connections), (current) =>
          Effect.forEach(
            [...current.values()],
            (connection) => check(connection, woken),
            { concurrency: "unbounded", discard: true }
          )
        );

      yield* Stream.runForEach(Stream.merge(wake, network.changes), () =>
        Queue.offer(wakes, true)
      ).pipe(Effect.forkScoped);

      yield* Queue.take(wakes).pipe(
        Effect.timeoutOrElse({
          duration: HEALTH_INTERVAL,
          orElse: () => Effect.succeed(false),
        }),
        Effect.flatMap(sweep),
        Effect.forever,
        Effect.forkScoped
      );

      const connect = Effect.fn("ConnectionSupervisor.connect")(function* (
        entry: BrainEntry
      ) {
        return yield* establish(entry, "connecting", true);
      });

      const reconnect = Effect.fn("ConnectionSupervisor.reconnect")(function* (
        brainId: BrainId
      ) {
        const entry = yield* catalog.find(brainId);

        if (Option.isNone(entry)) {
          return Option.none<BrainConnection>();
        }

        return Option.some(
          yield* establish(entry.value, "reconnecting", false)
        );
      });

      const disconnect = Effect.fn("ConnectionSupervisor.disconnect")(
        function* (brainId: BrainId) {
          const scope = yield* Ref.modify(
            mounted,
            (
              current
            ): readonly [
              Option.Option<Scope.Closeable>,
              ReadonlyMap<BrainId, Mounted>,
            ] => {
              const known = current.get(brainId);

              return [
                Option.flatMap(
                  Option.fromUndefinedOr(known),
                  (found) => found.scope
                ),
                new Map([
                  ...current,
                  [
                    brainId,
                    {
                      generation: (known?.generation ?? 0) + 1,
                      scope: Option.none(),
                    },
                  ],
                ]),
              ];
            }
          );

          yield* FiberMap.remove(recoveries, brainId);
          yield* closeScope(scope);
          yield* forget(brainId);
        }
      );

      const connectAll = Effect.fn("ConnectionSupervisor.connectAll")(
        function* () {
          const entries = yield* catalog.list;

          return yield* Effect.forEach(entries, connect, {
            concurrency: "unbounded",
          });
        }
      );

      const run = <A, E>(
        brainId: BrainId,
        effect: Effect.Effect<A, E, BrainServices>
      ): Effect.Effect<A, E | BrainNotLive> =>
        Effect.flatMap(
          get(brainId),
          (connection): Effect.Effect<A, E | BrainNotLive> => {
            const services = Option.flatMap(connection, (found) =>
              isLive(found) ? found.services : Option.none()
            );

            return Option.match(services, {
              onNone: () =>
                Effect.fail(
                  new BrainNotLive({
                    brainId,
                    state: Option.map(connection, (found) => found.state),
                  })
                ),
              onSome: (context) => Effect.provideContext(effect, context),
            });
          }
        );

      yield* Effect.addFinalizer(() =>
        Effect.flatMap(Ref.get(mounted), (current) =>
          Effect.forEach(
            [...current.values()],
            (known) => closeScope(known.scope),
            {
              discard: true,
            }
          )
        )
      );

      return ConnectionSupervisor.of({
        connect,
        reconnect,
        disconnect,
        report,
        checkAll: sweep(true),
        connectAll: connectAll(),
        get,
        list: Effect.map(SubscriptionRef.get(connections), (current) => [
          ...current.values(),
        ]),
        changes: SubscriptionRef.changes(connections),
        run,
      });
    })
  );
}

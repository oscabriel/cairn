import {
  className,
  SUBSCRIPTION_HEADER,
} from "@alchemy.run/domain/DurableObjects";
import type { Attachment, Host } from "@alchemy.run/domain/DurableObjects";
import type { Subscription } from "@alchemy.run/domain/Platform";
import type { HttpEffect } from "alchemy/Http";
import { RuntimeContext } from "alchemy/RuntimeContext";
import {
  ObjectState,
  objectName,
  parseObjectName,
} from "alchemy/Workers/ObjectHost";
import type {
  InstanceServices,
  Namespace,
  ObjectImpl,
  ObjectSocket,
  ObjectStateShape,
  Stub,
} from "alchemy/Workers/ObjectHost";
import { storageCallbacks } from "alchemy/Workers/StorageCallbacks";
import {
  Cause,
  Clock,
  Context,
  Deferred,
  Effect,
  Exit,
  FiberSet,
  Latch,
  Layer,
  Option,
  Queue,
  Schedule,
  Scope,
  Semaphore,
} from "effect";
import { Headers, HttpServerRequest, HttpServerResponse } from "effect/http";
import { Socket } from "effect/socket";
import type { SqlClient } from "effect/sql";

import { makeObjectStorage } from "./SqliteObjectStorage.ts";
import type { Alarms } from "./SqliteObjectStorage.ts";

type Frame = string | Socket.CloseEvent;
type Method = (...args: ReadonlyArray<unknown>) => unknown;

interface LocalSocket extends ObjectSocket {
  readonly frames: Queue.Queue<Frame>;
  readonly detach: Effect.Effect<void>;
}

interface Instance {
  readonly record: Readonly<Record<string, unknown>>;
  readonly context: Context.Context<InstanceServices>;
  readonly fire: Effect.Effect<void>;
}

class PendingSocket extends Context.Service<
  PendingSocket,
  Deferred.Deferred<LocalSocket>
>()("cairn/domain-sqlite/SqliteObjectHost/PendingSocket") {}

const HeldObjects = Context.Reference<ReadonlySet<string>>(
  "cairn/domain-sqlite/SqliteObjectHost/HeldObjects",
  { defaultValue: () => new Set() }
);

const RETRY_FAILED_ALARM_MILLIS = 1000;
const SHUTDOWN_GRACE = "5 seconds";
const SCHEDULER_RETRY = Schedule.min([
  Schedule.exponential("100 millis"),
  Schedule.spaced("10 seconds"),
]);

const runtime: RuntimeContext["Service"] = {
  Type: "DomainSqlite",
  id: "domain-sqlite",
  env: {},
  get: () => Effect.undefined,
  set: (id) => Effect.succeed(id),
};

const isEffectValue: (value: unknown) => boolean = Effect.isEffect;

const asInstanceEffect = (value: unknown) =>
  isEffectValue(value)
    ? // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      (value as Effect.Effect<unknown, never, InstanceServices>)
    : Effect.succeed(value);

const invoke = (member: unknown, args: ReadonlyArray<unknown>) =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  (member as Method)(...args.map((arg) => structuredClone(arg)));

// oxlint-disable-next-line typescript/no-unnecessary-type-parameters
const restore = <T>(text: string | null): T | null =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  text === null ? null : (JSON.parse(text) as T);

const makeSockets = () => {
  const open = new Set<LocalSocket>();
  const accept = () =>
    Effect.gen(function* () {
      const frames = yield* Queue.unbounded<Frame>();
      let attachment: string | null = null;
      const detach = Effect.sync(() => {
        open.delete(socket);
      });
      const socket: LocalSocket = {
        frames,
        detach,
        send: (message: string) => Effect.asVoid(Queue.offer(frames, message)),
        close: (code: number, reason: string) =>
          Effect.andThen(
            detach,
            Queue.offer(frames, new Socket.CloseEvent(code, reason))
          ).pipe(Effect.asVoid),
        serializeAttachment: (value: unknown) => {
          attachment = JSON.stringify(value) ?? null;
        },
        deserializeAttachment: () => restore(attachment),
      };
      open.add(socket);
      const pending = yield* Effect.serviceOption(PendingSocket);
      if (pending._tag === "Some") {
        yield* Deferred.succeed(pending.value, socket);
      }
      return [HttpServerResponse.empty({ status: 101 }), socket] as const;
    });
  return { accept, all: () => Effect.sync(() => [...open]) };
};

const pump = (socket: LocalSocket, upgraded: Socket.Socket) =>
  Effect.gen(function* () {
    const writer = yield* upgraded.writer;
    const pushed = Effect.gen(function* () {
      let frame = yield* Queue.take(socket.frames);
      while (!Socket.isCloseEvent(frame)) {
        yield* writer.write(frame);
        frame = yield* Queue.take(socket.frames);
      }
      yield* writer.write(frame);
    });
    const clientClosed = Effect.scoped(
      Effect.flatMap(upgraded.reader, ({ pull }) => Effect.forever(pull))
    );
    yield* Effect.raceFirst(pushed, clientClosed).pipe(
      Effect.catchCause((cause) =>
        Effect.logDebug("Domain live read socket ended", cause)
      )
    );
  }).pipe(Effect.scoped);

const detachAccepted = (pending: Deferred.Deferred<LocalSocket>) =>
  Effect.gen(function* () {
    const accepted = yield* Deferred.poll(pending);
    if (Option.isSome(accepted)) {
      const socket = yield* accepted.value;
      yield* socket.detach;
    }
  });

export const makeObjectHost = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  alarms: Alarms
) {
  const hostScope = yield* Effect.scope;
  const instancesScope = yield* Scope.fork(hostScope);
  const claim = {};
  const classes = new Map<string, ObjectImpl>();
  const namespaces = new WeakMap<Namespace, string>();
  const instances = new Map<string, Deferred.Deferred<Instance>>();
  const firing = new Map<string, { readonly due: number; rearmed: boolean }>();
  const wake = yield* Queue.sliding<true>(1);
  const ready = yield* Latch.make(false);
  const fires = yield* FiberSet.make();
  const extended = yield* FiberSet.make();
  let closing = false;
  const nudge = Effect.asVoid(Queue.offer(wake, true));

  const isolated = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.provideService(HeldObjects, new Set<string>()),
      Effect.updateContext((context: Context.Context<never>) =>
        Context.omit(sql.transactionService)(context)
      )
    );

  const extend = (effect: Effect.Effect<void>) =>
    FiberSet.run(extended, isolated(effect));

  const alarmOf = (id: string) => ({
    set: (at: number) =>
      Effect.gen(function* () {
        yield* alarms.set(id, at);
        const current = firing.get(id);
        if (current !== undefined) {
          current.rearmed = true;
        }
        yield* nudge;
      }),
    get: Effect.suspend(() =>
      firing.get(id)?.rearmed === false ? Effect.succeed(null) : alarms.get(id)
    ),
  });

  const assemble = Effect.fnUntraced(function* (
    id: string,
    impl: ObjectImpl,
    scope: Scope.Scope
  ) {
    const storage = makeObjectStorage(sql, id);
    const callbacks = storageCallbacks(storage, alarmOf(id));
    const semaphore = yield* Semaphore.make(1);
    const state: ObjectStateShape = {
      storage,
      exclusive: (effect) =>
        Effect.gen(function* () {
          const held = yield* HeldObjects;
          if (held.has(id)) {
            return yield* effect;
          }
          return yield* semaphore.withPermit(
            Effect.provideService(effect, HeldObjects, new Set([...held, id]))
          );
        }),
      waitUntil: (effect) => Effect.asVoid(extend(effect)),
      sockets: makeSockets(),
    };
    const services = yield* Layer.buildWithScope(callbacks.callbacks, scope);
    const context = Context.make(ObjectState, state).pipe(
      Context.add(RuntimeContext, runtime),
      Context.add(Scope.Scope, scope),
      Context.merge(services)
    );
    const record = yield* Effect.provideContext(impl, context);
    return {
      record,
      context,
      fire: Effect.provideContext(callbacks.fire, context),
    };
  });

  const build = Effect.fnUntraced(function* (id: string, impl: ObjectImpl) {
    const scope = yield* Scope.fork(instancesScope);
    return yield* assemble(id, impl, scope).pipe(
      Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause)))
    );
  });

  const instance = Effect.fnUntraced(function* (id: string, cls: string) {
    const existing = instances.get(id);
    if (existing !== undefined) {
      return yield* Deferred.await(existing);
    }
    const impl = classes.get(cls);
    if (impl === undefined) {
      return yield* Effect.die(
        new Error(`Domain object class ${cls} is not declared on this host`)
      );
    }
    const deferred = Deferred.makeUnsafe<Instance>();
    instances.set(id, deferred);
    const building = yield* Effect.forkIn(
      isolated(build(id, impl)),
      instancesScope
    );
    building.addObserver((exit) => {
      if (Exit.isFailure(exit)) {
        instances.delete(id);
      }
      Deferred.doneUnsafe(deferred, exit);
    });
    return yield* Deferred.await(deferred);
  });

  const invokeMember = (
    cls: string,
    key: string,
    method: string,
    args: ReadonlyArray<unknown>
  ) =>
    Effect.gen(function* () {
      const target = yield* instance(objectName(cls, key), cls);
      const member = target.record[method];
      if (member === undefined) {
        return yield* Effect.die(
          new Error(`Domain object ${cls}/${key} has no method ${method}`)
        );
      }
      const called = typeof member === "function";
      const value = yield* Effect.provideContext(
        asInstanceEffect(called ? invoke(member, args) : member),
        target.context
      );
      return called && method !== "fetch" ? structuredClone(value) : value;
    }).pipe(Effect.orDie);

  const call = Effect.fnUntraced(function* (
    cls: string,
    key: string,
    method: string,
    args: ReadonlyArray<unknown>
  ) {
    const transaction = yield* Effect.serviceOption(sql.transactionService);
    if (Option.isSome(transaction)) {
      return yield* Effect.die(
        new Error(
          `Domain object ${cls}/${key}: ${method} was called inside a storage transaction, which holds the only SQLite connection. Call other objects after the transaction commits.`
        )
      );
    }
    return yield* isolated(invokeMember(cls, key, method, args));
  });

  const namespaceOf = (cls: string): Namespace => {
    const namespace: Namespace = {
      getByName: (key) =>
        new Proxy<Stub>(
          {},
          {
            get: (_, method) =>
              typeof method === "string"
                ? (...args: ReadonlyArray<unknown>) =>
                    call(cls, key, method, args)
                : undefined,
          }
        ),
    };
    namespaces.set(namespace, cls);
    return namespace;
  };

  const fireObject = (id: string, due: number) =>
    Effect.gen(function* () {
      const parsed = parseObjectName(id);
      if (parsed === undefined) {
        return;
      }
      const target = yield* instance(id, parsed.className);
      yield* target.fire;
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          yield* Effect.logError(
            `Domain object ${id}: alarm failed; retrying`,
            Cause.pretty(cause)
          );
          const now = yield* Clock.currentTimeMillis;
          yield* alarmOf(id).set(now + RETRY_FAILED_ALARM_MILLIS);
        })
      ),
      Effect.andThen(
        Effect.suspend(() =>
          firing.get(id)?.rearmed === true ? Effect.void : alarms.clear(id, due)
        )
      ),
      Effect.ensuring(
        Effect.andThen(
          Effect.sync(() => firing.delete(id)),
          nudge
        )
      )
    );

  const tick = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const rows = yield* alarms.soonest([...classes.keys()], [...firing.keys()]);
    for (const row of rows.filter((alarm) => alarm.due <= now && !closing)) {
      firing.set(row.object, { due: row.due, rearmed: false });
      yield* FiberSet.run(fires, fireObject(row.object, row.due));
    }
    const next = rows.find((alarm) => alarm.due > now)?.due;
    const wait =
      next === undefined
        ? Effect.never
        : Effect.sleep(Math.max(0, next - (yield* Clock.currentTimeMillis)));
    yield* Effect.race(wait, Queue.take(wake));
  });
  const scheduled = tick.pipe(
    Effect.sandbox,
    Effect.tapError((cause) =>
      Effect.logWarning(
        "Domain SQLite alarm scheduler failed; retrying",
        Cause.pretty(cause)
      )
    ),
    Effect.retry(SCHEDULER_RETRY)
  );
  yield* Effect.forkIn(
    Effect.andThen(
      ready.await,
      Effect.repeat(scheduled, { while: () => !closing })
    ),
    hostScope
  );
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      closing = true;
      yield* Effect.all([
        FiberSet.awaitEmpty(fires),
        FiberSet.awaitEmpty(extended),
      ]).pipe(Effect.timeoutOption(SHUTDOWN_GRACE));
    })
  );

  const connect = (
    namespace: Namespace,
    key: string,
    subscription: Subscription
  ): HttpEffect =>
    Effect.gen(function* () {
      const cls = namespaces.get(namespace);
      if (cls === undefined) {
        return HttpServerResponse.empty({ status: 501 });
      }
      const request = yield* HttpServerRequest.HttpServerRequest;
      const forwarded = request.modify({
        headers: Headers.set(
          request.headers,
          SUBSCRIPTION_HEADER,
          JSON.stringify({ key, subscription } satisfies Attachment)
        ),
      });
      const pending = yield* Deferred.make<LocalSocket>();
      return yield* Effect.gen(function* () {
        const response = yield* call(cls, key, "fetch", []).pipe(
          Effect.provideService(HttpServerRequest.HttpServerRequest, forwarded),
          Effect.provideService(PendingSocket, pending)
        );
        if (!HttpServerResponse.isHttpServerResponse(response)) {
          return HttpServerResponse.empty({ status: 500 });
        }
        if (response.status !== 101) {
          return response;
        }
        const socket = yield* Deferred.await(pending);
        const upgraded = yield* Effect.option(request.upgrade);
        if (Option.isNone(upgraded)) {
          return HttpServerResponse.empty({ status: 426 });
        }
        yield* pump(socket, upgraded.value);
        return HttpServerResponse.empty({ status: 101 });
      }).pipe(Effect.ensuring(detachAccepted(pending)));
    }).pipe(Effect.orDie);

  const host: Host = {
    declare: ({ modelName }, cls, impl) =>
      Effect.suspend(() => {
        classes.set(className(modelName, cls), impl);
        return Effect.as(nudge, namespaceOf(className(modelName, cls)));
      }),
    lookup: ({ modelName }, cls) => {
      const name = className(modelName, cls);
      return classes.has(name) ? namespaceOf(name) : undefined;
    },
    connect,
    background: (effect) => Effect.as(extend(effect), true),
    claimKey: Effect.succeed(claim),
  };

  return { host, started: Effect.asVoid(ready.open) };
});

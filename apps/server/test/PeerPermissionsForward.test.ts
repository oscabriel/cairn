import { once } from "node:events";
import { createServer } from "node:http";

import { BrainId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { PeerDelegationPort, RequestId } from "@cairn/domain/Ports";
import type { PeerLaunch } from "@cairn/domain/Ports";
import { NO_LIMIT_BUDGET, PermissionMode } from "@cairn/domain/Types";
import { NodeHttpServer } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import {
  Context,
  Effect,
  Exit,
  Fiber,
  Latch,
  Layer,
  Option,
  Redacted,
  Ref,
  Schema,
} from "effect";
import { HttpServer } from "effect/http";
import { Rpc, RpcGroup, RpcSerialization, RpcServer } from "effect/rpc";

import {
  PeerDelegationPortLive,
  PeerPlacements,
} from "../src/ports/PeerDelegationPortLive.ts";
import { PeerLink, PeerLinkError } from "../src/ports/PeerLink.ts";
import type { PeerTarget } from "../src/ports/PeerLink.ts";
import { freePort } from "./EndToEndKit.ts";
import { testLimit } from "./TestKit.ts";

const PEER = BrainId.make("brain-older-peer");

const CHILD = ThreadId.make("t-peer-child");

const OLDER_MODES = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
] as const;

const REPLY = Schema.Struct({
  reply: Schema.Void,
  stream: Schema.String,
  version: Schema.Finite,
  commits: Schema.Array(Schema.Unknown),
});

const replyFor = (threadId: string) => ({
  reply: undefined,
  stream: `Thread/${threadId}`,
  version: 1,
  commits: [],
});

class OlderPeer extends RpcGroup.make(
  Rpc.make("RequestLaunch", {
    payload: {
      commandId: Schema.optional(Schema.String),
      input: Schema.Struct({
        threadId: Schema.String,
        launch: Schema.Struct({
          permissions: Schema.Struct({
            mode: Schema.Literals(OLDER_MODES),
            allow: Schema.Array(Schema.String),
          }),
        }),
      }),
      consistency: Schema.optional(Schema.String),
    },
    success: REPLY,
  }),
  Rpc.make("SetPermissions", {
    payload: {
      commandId: Schema.optional(Schema.String),
      input: Schema.Struct({
        threadId: Schema.String,
        permissions: Schema.Struct({
          mode: Schema.Literals(OLDER_MODES),
          allow: Schema.Array(Schema.String),
        }),
      }),
      consistency: Schema.optional(Schema.String),
    },
    success: Schema.Struct({
      reply: Schema.Void,
      stream: Schema.String,
      version: Schema.Finite,
      commits: Schema.Array(Schema.Unknown),
    }),
  })
) {}

const olderPeer = Effect.gen(function* () {
  const taken = yield* Ref.make<ReadonlyArray<string>>([]);
  const app = yield* RpcServer.toHttpEffect(OlderPeer).pipe(
    Effect.provide(
      Layer.mergeAll(
        OlderPeer.toLayer({
          RequestLaunch: ({ input }) =>
            Ref.update(taken, (seen) => [
              ...seen,
              `launch:${input.launch.permissions.mode}`,
            ]).pipe(Effect.as(replyFor(input.threadId))),
          SetPermissions: ({ input }) =>
            Ref.update(taken, (seen) => [...seen, input.permissions.mode]).pipe(
              Effect.as({
                reply: undefined,
                stream: `Thread/${input.threadId}`,
                version: 1,
                commits: [],
              })
            ),
        }),
        RpcSerialization.layerNdjson
      )
    )
  );
  const context = yield* Layer.build(
    HttpServer.serve(app).pipe(
      Layer.provideMerge(
        NodeHttpServer.layer(() => createServer(), {
          port: 0,
          host: "127.0.0.1",
        })
      )
    )
  );
  const { address } = Context.get(context, HttpServer.HttpServer);

  return { taken, baseUrl: HttpServer.formatAddress(address) };
});

class CurrentPeer extends RpcGroup.make(
  Rpc.make("RequestLaunch", {
    payload: {
      commandId: Schema.optional(Schema.String),
      input: Schema.Struct({ threadId: Schema.String }),
      consistency: Schema.optional(Schema.String),
    },
    success: REPLY,
  }),
  Rpc.make("SetPermissions", {
    payload: {
      commandId: Schema.optional(Schema.String),
      input: Schema.Struct({
        threadId: Schema.String,
        permissions: Schema.Struct({
          mode: PermissionMode,
          allow: Schema.Array(Schema.String),
        }),
      }),
      consistency: Schema.optional(Schema.String),
    },
    success: REPLY,
  })
) {}

const slowLaunchPeer = Effect.fnUntraced(function* (lands: boolean) {
  const arrived = yield* Latch.make(false);
  const release = yield* Latch.make(false);
  const forwarded = yield* Latch.make(false);
  const order = yield* Ref.make<ReadonlyArray<string>>([]);
  const app = yield* RpcServer.toHttpEffect(CurrentPeer).pipe(
    Effect.provide(
      Layer.mergeAll(
        CurrentPeer.toLayer({
          RequestLaunch: ({ input }) =>
            Effect.gen(function* () {
              yield* arrived.open;
              yield* release.await;

              if (!lands) {
                yield* Ref.update(order, (seen) => [...seen, "refused"]);

                return yield* Effect.die("the peer refused the launch");
              }

              yield* Ref.update(order, (seen) => [...seen, "launched"]);

              return replyFor(input.threadId);
            }),
          SetPermissions: ({ input }) =>
            Effect.gen(function* () {
              yield* Ref.update(order, (seen) => [
                ...seen,
                `permissions:${input.permissions.mode}`,
              ]);
              yield* forwarded.open;

              return replyFor(input.threadId);
            }),
        }),
        RpcSerialization.layerNdjson
      )
    )
  );
  const context = yield* Layer.build(
    HttpServer.serve(app).pipe(
      Layer.provideMerge(
        NodeHttpServer.layer(() => createServer(), {
          port: 0,
          host: "127.0.0.1",
        })
      )
    )
  );
  const { address } = Context.get(context, HttpServer.HttpServer);

  return {
    arrived,
    release,
    forwarded,
    order,
    baseUrl: HttpServer.formatAddress(address),
  };
});

const failingProxy = Effect.acquireRelease(
  Effect.promise(async () => {
    const server = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.writeHead(503);
        res.end();
      });
    });

    server.listen(0, "127.0.0.1");
    await once(server, "listening");

    const address = server.address();
    const port =
      address !== null && typeof address === "object" ? address.port : 0;

    return { server, baseUrl: `http://127.0.0.1:${String(port)}` };
  }),
  ({ server }) =>
    Effect.promise(async () => {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    })
);

const launchIn = (mode: PermissionMode): PeerLaunch => ({
  brainId: PEER,
  threadId: CHILD,
  projectId: ProjectId.make("p-peer"),
  lineage: {
    parentThreadId: ThreadId.make("t-peer-parent"),
    rootThreadId: ThreadId.make("t-peer-parent"),
    relation: "subagent",
  },
  title: Option.none(),
  model: Option.none(),
  workspace: {
    _tag: "ProjectCheckout",
    branch: Option.none(),
    path: Option.none(),
  },
  permissions: { mode, allow: [] },
  budget: NO_LIMIT_BUDGET,
  initialPrompt: Option.none(),
  doneWhen: Option.none(),
  requestId: RequestId.make("req-peer-launch"),
});

const trackedPlacements = (placed: ReadonlyArray<ThreadId>) =>
  Layer.effect(
    PeerPlacements,
    Effect.gen(function* () {
      const held = yield* Ref.make<ReadonlyMap<ThreadId, BrainId>>(
        new Map(placed.map((threadId) => [threadId, PEER]))
      );

      return PeerPlacements.of({
        placementOf: (threadId) =>
          Effect.map(Ref.get(held), (current) =>
            Option.fromUndefinedOr(current.get(threadId))
          ),
        place: (threadId, brainId) =>
          Ref.update(
            held,
            (current) => new Map([...current, [threadId, brainId]])
          ),
        recordRemoteCheck: () => Effect.void,
        remoteCheck: () => Effect.succeedNone,
      });
    })
  );

const targetAt = (brainId: BrainId, baseUrl: string): PeerTarget => ({
  brainId,
  baseUrl,
  token: Redacted.make("peer-test-token"),
});

const linkTo = (
  baseUrl: string,
  firstTarget: Option.Option<Effect.Effect<PeerTarget, PeerLinkError>>
) =>
  Layer.effect(
    PeerLink,
    Effect.gen(function* () {
      const asked = yield* Ref.make(0);

      return PeerLink.of({
        target: (brainId) =>
          Ref.getAndUpdate(asked, (count) => count + 1).pipe(
            Effect.flatMap((count) =>
              count === 0 && Option.isSome(firstTarget)
                ? firstTarget.value
                : Effect.succeed(targetAt(brainId, baseUrl))
            )
          ),
        tokenFor: (secret) => Redacted.make(secret),
      });
    })
  );

const peerPortAt = (
  baseUrl: string,
  options: {
    readonly placed?: ReadonlyArray<ThreadId>;
    readonly firstTarget?: Effect.Effect<PeerTarget, PeerLinkError>;
  } = {}
) =>
  PeerDelegationPortLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        linkTo(baseUrl, Option.fromUndefinedOr(options.firstTarget)),
        trackedPlacements(options.placed ?? [])
      )
    )
  );

const forwardTo = (baseUrl: string, mode: PermissionMode) =>
  Effect.gen(function* () {
    const peers = yield* PeerDelegationPort;

    return yield* peers.setPermissions(PEER, {
      threadId: CHILD,
      permissions: { mode, allow: [] },
    });
  }).pipe(Effect.provide(peerPortAt(baseUrl, { placed: [CHILD] })));

const launchTo = (baseUrl: string, mode: PermissionMode) =>
  Effect.gen(function* () {
    const peers = yield* PeerDelegationPort;

    return yield* peers.launch(launchIn(mode));
  }).pipe(Effect.provide(peerPortAt(baseUrl)));

const readOnlyWhileLaunching = (
  baseUrl: string,
  launchMode: PermissionMode,
  options: {
    readonly placed?: ReadonlyArray<ThreadId>;
    readonly launchTarget: (
      brainId: BrainId
    ) => Effect.Effect<PeerTarget, PeerLinkError>;
  }
) =>
  Effect.gen(function* () {
    const asked = yield* Latch.make(false);
    const release = yield* Latch.make(false);

    return yield* Effect.gen(function* () {
      const peers = yield* PeerDelegationPort;
      const launching = yield* Effect.forkChild(
        Effect.exit(peers.launch(launchIn(launchMode)))
      );

      yield* asked.await;

      const forwarding = yield* Effect.forkChild(
        Effect.exit(
          peers.setPermissions(PEER, {
            threadId: CHILD,
            permissions: { mode: "read-only", allow: [] },
          })
        ),
        { startImmediately: true }
      );

      yield* release.open;

      return {
        launched: Exit.isSuccess(yield* Fiber.join(launching)),
        forwarded: yield* Fiber.join(forwarding),
      };
    }).pipe(
      Effect.provide(
        peerPortAt(baseUrl, {
          placed: options.placed ?? [],
          firstTarget: asked.open.pipe(
            Effect.andThen(release.await),
            Effect.andThen(options.launchTarget(PEER))
          ),
        })
      )
    );
  });

const notLinked = new PeerLinkError({
  message: "The peer brain has no link here.",
  reason: "not_linked",
  retryable: false,
});

describe("forwarding read only to a peer brain", () => {
  it.live(
    "gives up at once on a peer whose schema has no read only, and retries one that failed or could not be reached",
    () =>
      Effect.gen(function* () {
        const older = yield* olderPeer;
        const failing = yield* failingProxy;
        const closed = yield* freePort;

        const refusedOf = (baseUrl: string) =>
          Effect.flip(forwardTo(baseUrl, "read-only"));

        yield* forwardTo(older.baseUrl, "approval-required");

        const refused = yield* refusedOf(older.baseUrl);
        const unavailable = yield* refusedOf(failing.baseUrl);
        const unreachable = yield* refusedOf(
          `http://127.0.0.1:${String(closed)}`
        );

        expect({
          retryable: [
            refused.retryable,
            unavailable.retryable,
            unreachable.retryable,
          ],
          operation: refused.operation,
          taken: yield* Ref.get(older.taken),
        }).toStrictEqual({
          retryable: [false, true, true],
          operation: "permissions",
          taken: ["approval-required"],
        });
      }).pipe(Effect.scoped),
    testLimit(20_000)
  );
});

describe("read only and a launch on its way to a peer brain", () => {
  it.live(
    "forwards read only only once the launch has landed on that brain, so it is not refused for a thread the brain does not hold yet",
    () =>
      Effect.gen(function* () {
        const peer = yield* slowLaunchPeer(true);

        yield* Effect.gen(function* () {
          const peers = yield* PeerDelegationPort;
          const launching = yield* Effect.forkChild(
            peers.launch(launchIn("auto"))
          );

          yield* peer.arrived.await;

          const forwarding = yield* Effect.forkChild(
            peers.setPermissions(PEER, {
              threadId: CHILD,
              permissions: { mode: "read-only", allow: [] },
            })
          );

          yield* peer.forwarded.await.pipe(
            Effect.timeoutOrElse({
              duration: "300 millis",
              orElse: () => Effect.void,
            })
          );
          yield* peer.release.open;
          yield* Fiber.join(launching);
          yield* Fiber.join(forwarding);
        }).pipe(Effect.provide(peerPortAt(peer.baseUrl)));

        expect(yield* Ref.get(peer.order)).toStrictEqual([
          "launched",
          "permissions:read-only",
        ]);
      }).pipe(Effect.scoped),
    testLimit(20_000)
  );

  it.live(
    "has a launch refused by a peer whose schema has no read only, so the thread never runs wider there",
    () =>
      Effect.gen(function* () {
        const older = yield* olderPeer;

        yield* launchTo(older.baseUrl, "approval-required");

        const refused = yield* Effect.flip(
          launchTo(older.baseUrl, "read-only")
        );

        expect({
          operation: refused.operation,
          taken: yield* Ref.get(older.taken),
        }).toStrictEqual({
          operation: "launch",
          taken: ["launch:approval-required"],
        });
      }).pipe(Effect.scoped),
    testLimit(20_000)
  );

  it.live(
    "forwards read only after a launch that died on the way, as that brain may hold the thread from it",
    () =>
      Effect.gen(function* () {
        const peer = yield* slowLaunchPeer(false);

        const forwarded = yield* Effect.gen(function* () {
          const peers = yield* PeerDelegationPort;
          const launching = yield* Effect.forkChild(
            Effect.flip(peers.launch(launchIn("auto")))
          );

          yield* peer.arrived.await;

          const forwarding = yield* Effect.forkChild(
            Effect.exit(
              peers.setPermissions(PEER, {
                threadId: CHILD,
                permissions: { mode: "read-only", allow: [] },
              })
            )
          );

          yield* peer.release.open;
          yield* Fiber.join(launching);

          return yield* Fiber.join(forwarding);
        }).pipe(Effect.provide(peerPortAt(peer.baseUrl)));

        expect({
          forwarded: Exit.isSuccess(forwarded),
          order: yield* Ref.get(peer.order),
        }).toStrictEqual({
          forwarded: true,
          order: ["refused", "permissions:read-only"],
        });
      }).pipe(Effect.scoped),
    testLimit(20_000)
  );

  it.live(
    "forwards read only after a repeated launch fails before reaching that brain, when an earlier launch placed the thread there",
    () =>
      Effect.gen(function* () {
        const peer = yield* slowLaunchPeer(true);

        const outcome = yield* readOnlyWhileLaunching(peer.baseUrl, "auto", {
          placed: [CHILD],
          launchTarget: () => Effect.fail(notLinked),
        });

        expect({
          launched: outcome.launched,
          forwarded: Exit.isSuccess(outcome.forwarded),
          order: yield* Ref.get(peer.order),
        }).toStrictEqual({
          launched: false,
          forwarded: true,
          order: ["permissions:read-only"],
        });
      }).pipe(Effect.scoped),
    testLimit(20_000)
  );

  it.live(
    "forwards read only after a launch that could not be delivered, and fails when a repeated launch was refused by a brain that cannot take read only",
    () =>
      Effect.gen(function* () {
        const peer = yield* slowLaunchPeer(true);
        const failing = yield* failingProxy;
        const older = yield* olderPeer;

        const undelivered = yield* readOnlyWhileLaunching(
          peer.baseUrl,
          "auto",
          {
            launchTarget: (brainId) =>
              Effect.succeed(targetAt(brainId, failing.baseUrl)),
          }
        );
        const refused = yield* readOnlyWhileLaunching(
          older.baseUrl,
          "read-only",
          {
            placed: [CHILD],
            launchTarget: (brainId) =>
              Effect.succeed(targetAt(brainId, older.baseUrl)),
          }
        );

        expect({
          undelivered: {
            launched: undelivered.launched,
            forwarded: Exit.isSuccess(undelivered.forwarded),
          },
          order: yield* Ref.get(peer.order),
          refused: {
            launched: refused.launched,
            forwarded: Exit.isSuccess(refused.forwarded),
          },
          taken: yield* Ref.get(older.taken),
        }).toStrictEqual({
          undelivered: { launched: false, forwarded: true },
          order: ["permissions:read-only"],
          refused: { launched: false, forwarded: false },
          taken: [],
        });
      }).pipe(Effect.scoped),
    testLimit(20_000)
  );
});

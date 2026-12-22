# Cairn coding standards

Rules are numbered so reviews can cite them ("breaks S28"). Effect's own guidance in `node_modules/effect/AGENTS.md` and `node_modules/effect/ai-docs/` wins every conflict; if this document disagrees with it, fix this document. `pnpm check` (oxfmt, oxlint, tsc, vitest) is the gate. A rule marked _lint_ is enforced there, so the config is its source of truth and this document only gives the reason.

## Ground rules

- **S1.** Read the installed source before writing against an API: `node_modules/effect`, `node_modules/alchemy` and `node_modules/@alchemy.run/*`, and the package's `AGENTS.md` or `ai-docs`. Effect v4 and Alchemy beta differ from training data and from web docs.
- **S2.** Keep the lint gate strict. Fix the code, not the rule. Suppress only through the S21 protocol. Allow-list the unstable Effect modules we adopt once, in `allowedUnstableApis` in `tsconfig.base.json` (the list there is the record: `@effect/platform-node`, `effect/FileSystem`, `effect/http`, `effect/rpc`, `effect/sql`, `effect/ui` and the rest), never per line.
- **S3.** Write erasable TypeScript only: no `enum`, `namespace` or parameter properties (tsconfig `erasableSyntaxOnly`). Model a closed set with `Schema.Literals`.

## Modules and imports

- **S4.** Import Effect from its barrel, `import { Effect, Schema } from "effect"`, and its feature modules from their entrypoints at the catalog's pin: `effect/http`, `effect/http-api`, `effect/sql`, `effect/observability`, `effect/testing` (_lint_). Alchemy modules keep Alchemy's namespace form, from the packages S50 names: `import * as Alchemy from "alchemy"`, `import * as Cloudflare from "@alchemy.run/cloudflare"`.
- **S5.** Name a module file in PascalCase after its main export (`ThreadStore.ts`). Configs and scripts are kebab-case (_lint_).
- **S6.** Treat each `apps/*` as its own composition root, layered in horizontal strata (S44): `packages/*` never import apps, the web client never imports the server or the CLI, and only the CLI imports the server (`@cairn/server`, to start a brain and read its config). Move code into a package when a second consumer appears, not before. Inside a package or an app, import by relative path; across them, by the package name (`@cairn/domain/Ids`).
- **S7.** Use `Predicate` helpers (`Predicate.isString`, `Predicate.hasProperty`) instead of hand-written guards or `typeof` checks.
- **S8.** Use `DateTime` and `Clock` for time, never `Date` or `Date.now()`, so `TestClock` controls it. Draw randomness from `Random`, never `Math.random`, `crypto` or `node:crypto`'s random helpers, so a test can seed it; a secret that needs a CSPRNG keeps the platform source behind a lint disable (_lint_).
- **S9.** Order schema fields and object keys by meaning, not alphabetically: a schema's field order is its encoded order. Write arrays as `Array<A>` and `ReadonlyArray<A>`, as Effect does (_lint_). Data-first and pipe forms of combinators are both fine.

## Provenance and parsing

- **S10.** Choose handling from where a value came from:

  | Origin | Handling |
  | --- | --- |
  | Untrusted: request bodies, rows, storage, env, vendor data | Decode from `unknown` with the boundary's schema |
  | A known encoded form (a `string` the schema encodes to) | Typed decoder (`Schema.decodeEffect`) on exactly that encoded type |
  | A value our code already parsed or built | Pass it through unchanged |
  | A newly computed value with a new invariant | Owning constructor, refinement or `Schema.decodeTo` |

- **S11.** The adapter that owns an I/O boundary owns its decoding and its parse errors. Domain code and services receive parsed values, never bodies, rows or env strings. Encode only on the way out.
- **S12.** Build each codec once, privately, beside the schema's owner. Export a domain-named parser that takes the input type callers really hold. At a truly unknown boundary, call the private decoder directly instead of wrapping it in a function with an `unknown` parameter. `HttpApi` decodes its own payloads; do not decode them twice.

  ```ts
  const ProjectPath = Schema.String.check(Schema.isPattern(/^\//u)).pipe(
    Schema.brand("ProjectPath")
  );
  export type ProjectPath = typeof ProjectPath.Type;

  const decodeProjectPath = Schema.decodeEffect(ProjectPath);

  export const parseProjectPath = (input: string) => decodeProjectPath(input);
  ```

- **S13.** Use a typed decoder whenever the input already matches the schema's `Encoded` type (_lint_), and never cast an input to make a typed decoder accept it.
- **S14.** Skip tests that restate a schema's declaration. Test what we own (transformations, normalisation, round trips, past regressions) through the public boundary.

## Preserving type information

- **S15.** Keep the strongest type you have. Never widen a known value to `unknown`, `object` or a generic record to make an implementation easier. Parameters and returns state what the function really takes and gives.
- **S16.** Establish a new invariant with its owner: a constructor, a refinement or a composed schema. Brands and `satisfies` do not prove computed facts. No JSON round trips to re-parse a value we already hold.
- **S17.** Reserve `unknown` for values that genuinely cross an untrusted runtime boundary, and parse them once at the nearest adapter. Inner code never re-narrows the same raw value.
- **S18.** Before adding `unknown`, a record type or `as`: find the value's origin, find the owner's type or schema, keep that type through the call chain, and if a library types something too broadly, prefer an upstream fix or a parsed adapter over a cast.
- **S19.** No `any`, no non-null `!`, no chained assertions such as `as unknown as T` (_lint_ for `any` and `!`).
- **S20.** An assertion is allowed only at the smallest platform boundary where the runtime invariant is already established, or inside a library package's internals when it buys a better public API. Never inside an app's public signatures.
- **S21.** Every allowed assertion sits on one expression as close to the value's origin as possible, under the narrowest disable for exactly the rules that fire, with no reason after the rule list (S69). The proof that the runtime type holds is a test that fails if the invariant breaks, named for the invariant, beside the code that makes the assertion. This replaces the `// SAFETY:` and `// Verified by:` comments the rule once asked for.

  ```ts
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const handler = entries.get(kind) as Handler<K> | undefined;
  ```

## Optional values

- **S22.** Represent optional fields, parameters and results inside the app as `Option.Option<A>`, not `null`, `undefined` or `?:`.
- **S23.** Carve-outs. Wire and serialized payloads (Workflow step outputs, JSON over a socket) keep a plain encoded side through `Schema.OptionFromNullOr` or `Schema.OptionFromOptionalKey`, and `HttpApi` query fields may use `Schema.optional`. A platform value narrowed locally (`map.get(id) === undefined`) is fine inside one function; convert it to `Option` before it leaves. Documents are the exception to the first: pi-durable documents (`cairn.*`) and the `data` and `details` of transcript entries Cairn writes are plain JSON with `null` for an absent value, never an Option, because ops address the raw JSON by path on the server and in the client alike. Read such a value into an `Option` where code works on it.

  ```ts
  const StepOutput = Schema.Struct({
    summary: Schema.OptionFromNullOr(Schema.String),
  });
  ```

## Effect style

- **S24.** Write inline Effect code with `Effect.gen`. Write a reusable function as `Effect.fn("Owner.method")` when it is a useful trace boundary, and as `Effect.fnUntraced` in library internals and hot paths. The span name matches the function's name. Never write a function that only returns an `Effect.gen` (_lint_).
- **S25.** Put business logic in generators: reading services, dependent steps, branches, loops and early returns. Use `.pipe` for cross-cutting policy (error translation, retry, timeout, spans, log annotations, provision) and for one pure `Effect.map`. Rewrite chains of dependent `map`/`flatMap`/`andThen` as a generator.
- **S26.** Pass policy to `Effect.fn` as extra arguments after the body, not with `.pipe`. Pass a pipeable combinator directly; use an `(effect, ...args) => ...` transform only when it needs the call's arguments.
- **S27.** Fail with `return yield* new SomeError({...})` (_lint_).
- **S28.** Keep `try`/`catch`, `async` functions and `new Promise` out of Effect code (_lint_ for `try`/`catch`). Promises enter through `Effect.tryPromise({ try, catch })`, whose `catch` builds a typed error carrying the cause.
- **S29.** Call `Effect.provide` only at entry points (_lint_). Run a process with `NodeRuntime.runMain` or `Layer.launch`.

## Error design

- **S30.** Define every expected failure with `Schema.TaggedError` from `"effect"`. Construct it with `new`, never by writing `_tag`, and never put the global `Error` in a failure channel (_lint_). Declare errors above the code that uses them.
- **S31.** Give each error typed context, not prose to parse: the operation, safe domain ids, a classified `reason`, whether retrying is safe, the `cause` (`Schema.Defect()`) where it helps diagnosis, and a `requestId` at public boundaries.
- **S32.** Write the message for the reader who must act. Name the operation that failed and the most specific safe reason, then the way forward: fix the input, retry (only if the operation is idempotent and nothing partially committed), inspect the named resource, or report the request id. Reassure only about what the code can prove. Stay calm and direct, with no blame or jokes. Start with words someone can search the codebase for.
- **S33.** When one operation fails in several ways that callers handle differently, use Effect's reason pattern: `reason: Schema.Union([...])` of tagged errors, handled with `Effect.catchReason`, `Effect.catchReasons` or `Effect.unwrapReason`. A plain literal `reason` is enough when callers only log or display it.
- **S34.** Translate errors per tag with `Effect.catchTag` or `Effect.catchTags`, and add no catch-all. Tags you do not list stay in the channel on purpose: the service's declared error type then turns a new failure into a compile error until someone decides its translation. `Effect.mapError` is fine when the whole channel has one meaning; never branch on `_tag` by hand in a handler. A handler that only returns `Effect.void` drops the failure unseen: recover, translate or log instead, or, where the failure means success, disable the rule on that line (_lint_).
- **S35.** Public errors are `HttpApi` error schemas: discriminated variants with literal codes and per-variant details, carrying `code`, `message`, `details`, `requestId` and `retryable`. Never expose secrets, tokens, raw bodies, SQL, stack traces, private causes or vendor responses, but keep the operation and the requested id.
- **S36.** Pick the status from what the caller can do: 400 fixable input, 401 not authenticated, 404 unknown id, 409 state conflict, 415 media type, 500 internal invariant, 503 temporarily unavailable.

## Services and layers

- **S37.** Define a service as `class X extends Context.Service<X, { ...shape }>()(id)` with the shape inline, its members written as method signatures as Effect's own examples do (`query(sql: string): Effect.Effect<...>`), and refer to its type as `X["Service"]`. The id is `"cairn/<pkg>/<path>/X"`, which also applies to `Schema.Class` identifiers. Name the capability (`ThreadStore`), with no `Tag` suffix and no `I`-prefixed interface.
- **S38.** Attach layers as statics: `layerNoDeps` builds the service and leaves its requirements in `R`; `layer` provides the production dependencies; `layerTest` provides faithful fakes. Build the implementation inline in `Layer.effect`, write methods with `Effect.fn("X.method")`, and return `X.of({...})`.
- **S39.** Keep dependencies in `R`: yield them inside the layer's Effect and let the composition root provide them. Never write `makeXLayer(dependency)` factories. Plain arguments are for parsed values and options only.
- **S40.** One service per file, in this order: imports, schemas and errors, then the service class with its layers. If construction is factored out, keep it module-private; an exported `makeX` may be imported only by tests.
- **S41.** Use `Context.Reference` for a setting with a default, `Layer.unwrap` for a layer chosen from config, and `Config.Redacted` for secrets.

S30 to S41 together:

```ts
export class StartTurnError extends Schema.TaggedError<StartTurnError>()(
  "StartTurnError",
  {
    message: Schema.String,
    reason: Schema.Literals(["TurnAlreadyRunning", "HarnessUnavailable"]),
    retryable: Schema.Boolean,
    threadId: ThreadId,
  }
) {}

export class TurnStarter extends Context.Service<
  TurnStarter,
  {
    start(
      threadId: ThreadId,
      prompt: Prompt
    ): Effect.Effect<TurnId, StartTurnError>;
  }
>()("cairn/server/threads/TurnStarter") {
  static readonly layerNoDeps = Layer.effect(
    TurnStarter,
    Effect.gen(function* () {
      const harness = yield* Harness;

      const start = Effect.fn("TurnStarter.start")(
        function* (threadId: ThreadId, prompt: Prompt) {
          const running = yield* harness.activeTurn(threadId);

          if (Option.isSome(running)) {
            return yield* new StartTurnError({
              message: `Thread ${threadId} is already running turn ${running.value}. Stop it or wait for it, then send again.`,
              reason: "TurnAlreadyRunning",
              retryable: false,
              threadId,
            });
          }

          return yield* harness.startTurn(threadId, prompt);
        },
        (effect, threadId) =>
          effect.pipe(
            Effect.catchTags({
              HarnessUnavailable: () =>
                Effect.fail(
                  new StartTurnError({
                    message: `The harness did not accept a turn for thread ${threadId}. Nothing started; send again.`,
                    reason: "HarnessUnavailable",
                    retryable: true,
                    threadId,
                  })
                ),
            })
          )
      );

      return TurnStarter.of({ start });
    })
  );

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(Harness.layer));

  static readonly layerTest = this.layerNoDeps.pipe(
    Layer.provide(Harness.layerTest)
  );
}
```

## Plain TypeScript boundaries

- **S42.** Put each plain-JS library (the Agent SDK) behind exactly one Effect service. Only that service imports the library; its methods take and return Cairn schemas, and library types never escape it. Promises enter through `Effect.tryPromise`, and callbacks through `Effect.callback` or `Stream.callback`. A library that is the framework Cairn's code is written in gets a package boundary instead of one service, because wrapping its API behind a Cairn service would only re-describe it: pi-durable is imported only in `packages/harness/` and in the tests of `packages/bridge`, `packages/domain-sqlite` and `apps/server`; pi-ai at runtime only in `packages/bridge/` and `packages/harness/`, while `import type` of its content types is fine in the apps; pi-coding-agent only in `packages/harness/src/providers/HostFallback.ts` (pi's stored credentials) and `packages/harness/src/context/PiResources.ts` (pi's skills and prompt templates), and pi-ai's Anthropic OAuth provider only in `packages/harness/src/providers/AnthropicGuard.ts`. The Agent SDK and the MCP SDK are imported only in `packages/bridge/src/ClaudeSdk.ts`. node-pty is imported only in `apps/server/src/terminal/TerminalHost.ts` and twinkleplop's grammars only in `apps/web/src/features/thread/GrammarLoader.ts`, a module that loads each grammar on demand rather than a service, as the web app's other lazily loaded libraries are. Everywhere else, code sees Cairn schemas and services. `no-restricted-imports` overrides in `oxlint.config.ts` enforce every boundary (_lint_).
- **S43.** Where non-Effect code calls into Cairn (a pi-durable hook, a framework handler), build one `ManagedRuntime` per process from the app layer, run Effects through it at that edge, and dispose of it on shutdown. Never call `Effect.runPromise` from inside an Effect (_lint_). In the harness that edge is every pi-durable callback (a tool's `execute`, a task's phases, a hook, a watch listener): the layer that builds it takes one `DurableRunner` from its own context (`durableRunner` in `packages/harness/src/pi/Durable.ts`), which carries the app's loggers, log level and tracer, and every callback runs its Effects through it, passing the call's abort signal as it would to `Effect.runPromise`. A layer that owns a scope may use `FiberSet.makeRuntimePromise` instead. Outside entry points (`apps/server/src/main.ts`, `dev-main.ts`, `apps/cli/src/main.ts`), fixtures and tests, the server, the CLI, the harness and the bridge never call or pass on a bare `Effect.runPromise`, `runPromiseExit`, `runFork`, `runSync`, `runSyncExit` or `runCallback`, nor give a `*With` form or `runnerOf` an empty context (_lint_: `automation/no-bare-effect-run`).

  ```ts
  export const runtime = ManagedRuntime.make(AppLayer, {
    memoMap: Layer.makeMemoMapUnsafe(),
  });

  export default {
    fetch(request: Request): Promise<Response> {
      return runtime.runPromise(handle(request));
    },
  };
  ```

- **S44.** Each package's `src/` sits in one horizontal stratum and imports only the strata below it. The zones in `oxlint.config.ts` carry the table below on top of S42's library boundaries, so a stricter zone for one file never drops its stratum's rule (_lint_). Each row bars the package by name and by a relative path that climbs out of the `src/` into it (`../../server/src/main.ts`), and every row bars relative paths into `apps/` and `packages/`.

  | `src/` of | Never imports |
  | --- | --- |
  | `packages/domain` | Node builtins, SQLite, `@effect/platform-*`, `@effect/sql*`, host adapters from Alchemy (`InMemory` among them), Pi, the Agent SDK, any `@cairn/*` package or app |
  | `packages/domain-sqlite` | apps, `@cairn/server`, `web`, `cli`, `harness`, `bridge`, Pi, the Agent SDK |
  | `packages/harness` | apps, `@cairn/server`, `web`, `cli`, `domain-sqlite` |
  | `packages/bridge` | apps, `@cairn/server`, `web`, `cli`, `domain-sqlite`, `harness` |
  | `apps/server` | `@cairn/web`, `cli`; Pi and the Agent SDK at runtime (`import type` is fine) |
  | `apps/cli` | `@cairn/web`; Pi and the Agent SDK at runtime (`import type` is fine) |
  | `apps/web` | Node builtins, `@cairn/server`, `cli`, `domain-sqlite`, `harness`, `bridge`, Pi, the Agent SDK |
  | `packages/terminal` | Node builtins, apps, other `@cairn/*` packages, Pi, the Agent SDK |

- **S45.** `packages/domain` is the pure domain: aggregates, decisions, policies, sagas and views declared with `@alchemy.run/domain`, plus the ports (`Ports.ts`) the brain fills. It runs the same in Node, in the browser and in a test, so it reads time, randomness and storage only through Effect services and ports. Storage lives in `packages/domain-sqlite`, the agent loop in `packages/harness`, and each port's live layer in `apps/server/src/ports/`. The store drops a view's history a day after it was written, unless another view, policy or projection in the model reads that view (`unreadViewsOf` in `packages/domain-sqlite/src/ViewHistory.ts`). So a change that makes a view read another view bumps the `version` of the view it reads, and a change that adds the first `Domain.Rewrite` bumps the `version` of every view. Without the bump the library builds from a history with a hole in it and reports nothing. On an Alchemy upgrade, check that nothing new reads the `entry:` and `in:` rows of a view. It also holds the wire schemas, in `wire/` and `HandRequests.ts`: each request, answer and frame between the brain and the web app is declared there once. The harness and the server encode with that schema and the web app decodes with it, so none of them keeps a copy. A page may talk to an older brain, so a field added later decodes when it is missing.

## Infrastructure and Alchemy

- **S50.** Import Alchemy at the catalog's pin: the stack API from `alchemy`, and each provider from its own package, `@alchemy.run/cloudflare` and `@alchemy.run/docker`. `alchemy/Cloudflare` no longer resolves: since beta.85 the `alchemy` package has no Cloudflare module. Every Alchemy package moves in one change, every stack with it, because all of them share the account's one Cloudflare state store; rewrite this rule and S4 in the same change as any pin move that changes an import.
- **S51.** The one Stack is `stacks/home.ts`, what runs in Docker on the home server beside the brain. There is no root stack. Self-hosters use `packaging/` instead (a Dockerfile, a Compose file and service templates), which names no host, user or domain.
- **S52.** Anchor every path a resource takes with `import.meta.url` or `import.meta.dirname`, never a cwd-relative string (_lint_ bans `__dirname`).
- **S54.** Stages are `prod`, `live_$USER` (deploy), `dev_$USER` (`alchemy dev`) and `test_$USER` (`Test.make`). Every stage gets isolated infrastructure with the same topology. Use Alchemy's local providers where they exist; where one dependency has none, provision that whole connected subsystem per stage. Never route non-prod data through prod, and never point `alchemy dev` at `prod`.
- **S55.** Non-prod names are generated or stage-qualified, and retention follows the stage (`RemovalPolicy.retain()` for prod and permanent resources only). A resource shared across stages (an Axiom dataset, say) is a named exception: its name says it is shared, and its declaration sets its retention and local mode explicitly rather than by default.
- **S56.** Bind secrets with `Config.Redacted`. Never return them as Stack outputs or log them.

## Observability

- **S57.** Spans come from `Effect.fn("Owner.method")`; add `Effect.withSpan` and `Effect.annotateSpans` for meaningful sub-steps. Log with `Effect.log*` and `Effect.annotateLogs`, never `console`. Every pi-durable call has its span already: `durable(operation, ...)` opens `durable.<operation>`.

  Lifecycle lines. The brain writes one info line for each decision it takes about the life of a thing it runs: started, admitted or refused, held, woke or did not, settled and how, stopped, each with why. A line has an `event` name, the ids that find the thing (`conversationId`, `threadId`, `taskId`, `approvalId`, `workflowId`, `nodeId`) and the decision in a word or two; never message text, a brief, an answer or a credential. Pi-durable code knows a conversation, the user a thread: the journal maps one to the other where the brain binds them, once, in a line naming both ids, so a line need not read its thread. Write it after the commit that took the decision, from values the commit's callback copied out: a commit's callback may run again, and what it read is unreadable once it settles. In a pi-durable callback use the runner's `line`; in Effect code, `Effect.logInfo` with `Effect.annotateLogs`. Reads, polls and stream deltas get no line, and a failure keeps its own warning or error line.

- **S58.** Export spans and logs over OTLP with `effect/observability`, into Axiom. Provision the datasets (`otel:traces:v1`, `otel:logs:v1`) and the ingest token with Alchemy's Axiom provider, which is not installed yet (no Axiom resource exists): add it to the catalog with the other Alchemy packages when telemetry is built. On hosts Alchemy runs, provide `Axiom.Telemetry({ token, traces, logs })`. On the homelab server, provide `Otlp.layerFromConfig` with `OtlpSerialization.layerJson` and `FetchHttpClient.layer` at the entry point, configured through the standard `OTEL_EXPORTER_OTLP_*` variables.
- **S59.** Give every inbound request one request id: return it in a response header, attach it to spans, and carry it in public errors. Keep span attribute names in one module.
- **S60.** Traces from a running system are the primary evidence that runtime behaviour works.

## Tests

- **S61.** Write tests with `@effect/vitest`: `it.effect` for Effect code, `layer(...)` and `it.layer` to share a layer across tests, and `TestClock` for time. Use `it.live` only when real time or real services are the point.
- **S62.** Replace dependencies with Layers, never module mocks. A `layerTest` crosses the same service interface as production and behaves faithfully; it is not a partial stub.
- **S63.** Every claim needs an outside judge: a test that fails when the behaviour breaks, a trace from a deployed run, or an independent check. Watch a new test fail before trusting it pass. An assertion that recomputes the answer with the code under test proves nothing.

  ```ts
  layer(TurnStarter.layerTest)("TurnStarter", (it) => {
    it.effect("refuses a second turn while one is running", () =>
      Effect.gen(function* () {
        const starter = yield* TurnStarter;
        yield* starter.start(ThreadId.make("thr_1"), Prompt.make("hi"));

        const error = yield* Effect.flip(
          starter.start(ThreadId.make("thr_1"), Prompt.make("again"))
        );

        assert.strictEqual(error.reason, "TurnAlreadyRunning");
      })
    );
  });
  ```

- **S65.** Tests and test kits live in each package's `test/` folder, never in `src/`: `src/` holds only what ships, and a package's `tsconfig.json` includes both, except `packages/domain`, whose `tsconfig.json` covers only `src/` so the pure domain sees no Node types, while `packages/domain/test/tsconfig.json` covers its tests and `../src`. A test imports what it tests from `../src/`. A test's time limit is `testLimit(...)` from `apps/server/test/TestKit.ts`, never a raw number, so it scales by the test slack (_lint_: `automation/no-raw-test-limit`).

## Ports from other repos

- **S64.** Port functionality and intent, not lines. Read the source to understand it, then write new code to these standards and Cairn's architecture: our services, schemas, errors and names.

## Names instead of comments

- **S66.** Replaced by S69: no symbol carries JSDoc. An exported symbol's name and type state what it is and does. When one sentence would have said the sharpest fact the signature cannot, put that fact in the signature: a narrower type, a branded schema, a name that says the constraint or the side effect.
- **S67.** Replaced by S69. A typed failure shows in the error channel's type, its tag and its `reason`, never in prose beside it. An object field whose meaning goes beyond its name and type gets a better name, or a schema that states the constraint.
- **S68.** Use domain vocabulary readers will search for. Keep ticket names, phases and planning language out of names, docs and messages. When a safe change depends on an invariant the code does not show, make the code show it: a type, a refinement, an owning constructor or a test that fails when it breaks.
- **S69.** Code carries no comments, and none are added. Only functional directives remain: lint disables with their rule list and no reason, shebangs, TypeScript and bundler pragmas (`@ts-expect-error`, triple-slash references, `@vite-ignore`, `@__PURE__`) and a Dockerfile's parser directives. A comment is a claim nothing checks, so it drifts from the code it describes; names, types, schemas and tests are checked by `pnpm check` on every change. To learn what code does and why, read its names, its types and the tests that exercise it.

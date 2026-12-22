# Cairn coding standards

Rules are numbered so reviews can cite them ("breaks S28"). A missing number belonged to the Cairn on `main` and does not apply here. `pnpm check` (oxfmt, oxlint, tsc, `pi-roam plugin check` and the tests) is the gate. A rule marked _lint_ is enforced there, so the config is its source of truth and this document only gives the reason.

Two styles live here. The bridge (`plugins/claude/bridge`) and `stacks/` are Effect programs: the whole document applies, and Effect's own guidance in `node_modules/effect/AGENTS.md` and `node_modules/effect/ai-docs/` wins every conflict. The rest of `plugins/` is written the way Pi Roam's own plugins are: S70 to S77 come first, and the Effect sections (S4, S7, S8, S22 to S41, S61 and S62) do not apply.

## Ground rules

- **S1.** Read the installed source before writing against an API: `node_modules/@earendil-works/pi-roam` (its `docs/`, `plugins/` and `src/`), `node_modules/effect`, `node_modules/alchemy` and `node_modules/@alchemy.run/*`. All of them differ from training data and from web docs.
- **S2.** Keep the lint gate strict. Fix the code, not the rule. Suppress only through the S21 protocol. Allow-list an unstable Effect module once, in `allowedUnstableApis` in `tsconfig.base.json`, never per line.
- **S3.** Write erasable TypeScript only: no `enum`, `namespace` or parameter properties (tsconfig `erasableSyntaxOnly`). Model a closed set with `Schema.Literals` in Effect code and `oneOf` in a plugin contract.

## Modules and imports

- **S4.** Import Effect from its barrel, `import { Effect, Schema } from "effect"`, and its feature modules from their entrypoints: `effect/testing` and the like (_lint_). Alchemy modules keep Alchemy's namespace form, from the packages S50 names: `import * as Alchemy from "alchemy"`, `import * as Docker from "@alchemy.run/docker"`.
- **S5.** Name a bridge module in PascalCase after its main export (`ClaudeStream.ts`). Every other file is kebab-case (_lint_).
- **S6.** Plugins import each other only through a contract another plugin exports, by package name (`@cairn/plugins/goals/contract`). Inside a plugin, import by relative path. Repeat a small helper rather than share it across plugins.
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
- **S12.** Build each codec once, privately, beside the schema's owner. Export a domain-named parser that takes the input type callers really hold. At a truly unknown boundary, call the private decoder directly instead of wrapping it in a function with an `unknown` parameter.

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
- **S23.** Carve-outs. A platform value narrowed locally (`map.get(id) === undefined`) is fine inside one function; convert it to `Option` before it leaves. What the bridge stores in Pi's documents and in the `data` of transcript entries is plain JSON with `null` for an absent value, never an Option. Read such a value into an `Option` where code works on it.

## Effect style

- **S24.** Write inline Effect code with `Effect.gen`. Write a reusable function as `Effect.fn("Owner.method")` when it is a useful trace boundary, and as `Effect.fnUntraced` in library internals and hot paths. The span name matches the function's name. Never write a function that only returns an `Effect.gen` (_lint_).
- **S25.** Put business logic in generators: reading services, dependent steps, branches, loops and early returns. Use `.pipe` for cross-cutting policy (error translation, retry, timeout, spans, log annotations, provision) and for one pure `Effect.map`. Rewrite chains of dependent `map`/`flatMap`/`andThen` as a generator.
- **S26.** Pass policy to `Effect.fn` as extra arguments after the body, not with `.pipe`. Pass a pipeable combinator directly; use an `(effect, ...args) => ...` transform only when it needs the call's arguments.
- **S27.** Fail with `return yield* new SomeError({...})` (_lint_).
- **S28.** Keep `try`/`catch`, `async` functions and `new Promise` out of Effect code (_lint_ for `try`/`catch`). Promises enter through `Effect.tryPromise({ try, catch })`, whose `catch` builds a typed error carrying the cause.
- **S29.** Call `Effect.provide` only at entry points (_lint_). Run a process with `NodeRuntime.runMain` or `Layer.launch`.

## Error design

- **S30.** Define every expected failure with `Schema.TaggedError` from `"effect"`. Construct it with `new`, never by writing `_tag`, and never put the global `Error` in a failure channel (_lint_). Declare errors above the code that uses them.
- **S31.** Give each error typed context, not prose to parse: the operation, safe domain ids, a classified `reason`, whether retrying is safe, and the `cause` (`Schema.Defect()`) where it helps diagnosis.
- **S32.** Write the message for the reader who must act. Name the operation that failed and the most specific safe reason, then the way forward: fix the input, retry (only if the operation is idempotent and nothing partially committed), inspect the named resource, or report the request id. Reassure only about what the code can prove. Stay calm and direct, with no blame or jokes. Start with words someone can search the codebase for.
- **S33.** When one operation fails in several ways that callers handle differently, use Effect's reason pattern: `reason: Schema.Union([...])` of tagged errors, handled with `Effect.catchReason`, `Effect.catchReasons` or `Effect.unwrapReason`. A plain literal `reason` is enough when callers only log or display it.
- **S34.** Translate errors per tag with `Effect.catchTag` or `Effect.catchTags`, and add no catch-all. Tags you do not list stay in the channel on purpose: the service's declared error type then turns a new failure into a compile error until someone decides its translation. `Effect.mapError` is fine when the whole channel has one meaning; never branch on `_tag` by hand in a handler. A handler that only returns `Effect.void` drops the failure unseen: recover, translate or log instead, or, where the failure means success, disable the rule on that line (_lint_).
- **S35.** Never put secrets, tokens, raw bodies, SQL, stack traces, private causes or vendor responses in an error a person or an agent sees, but keep the operation and the requested id.

## Services and layers

- **S37.** Define a service as `class X extends Context.Service<X, { ...shape }>()(id)` with the shape inline, its members written as method signatures as Effect's own examples do (`query(sql: string): Effect.Effect<...>`), and refer to its type as `X["Service"]`. The id is `"cairn/bridge/X"`, which also applies to `Schema.Class` identifiers. Name the capability (`ThreadStore`), with no `Tag` suffix and no `I`-prefixed interface.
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
>()("cairn/bridge/TurnStarter") {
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

- **S42.** Put each plain-JS library behind exactly one module. The Agent SDK and the MCP SDK are imported only in `plugins/claude/bridge/ClaudeSdk.ts`, whose methods take and return Cairn schemas. pi-ai's Anthropic OAuth provider is imported nowhere, because Claude runs through the bridge. Plugins reach Pi only through `@earendil-works/pi-roam/v1` entries. `no-restricted-imports` overrides in `oxlint.config.ts` enforce every boundary (_lint_).
- **S43.** Where non-Effect code calls into the bridge, build one `ManagedRuntime` per process from its layer, run Effects through it at that edge, and dispose of it when the plugin detaches. Never call `Effect.runPromise` from inside an Effect (_lint_), nor a bare `runPromise`, `runFork` or `runSync` anywhere in the bridge (_lint_: `automation/no-bare-effect-run`).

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

## Infrastructure and Alchemy

- **S50.** Import the stack API from `alchemy`, and each provider from its own package, `@alchemy.run/cloudflare` and `@alchemy.run/docker`. Every Alchemy package moves in one change, because all of them share the account's one Cloudflare state store.
- **S51.** The one Stack is `stacks/home.ts`: Executor, in Docker on the home server.
- **S52.** Anchor every path a resource takes with `import.meta.url` or `import.meta.dirname`, never a cwd-relative string (_lint_ bans `__dirname`).
- **S56.** Bind secrets with `Config.Redacted`. Never return them as Stack outputs or log them.

## Observability

- **S57.** In the bridge, spans come from `Effect.fn("Owner.method")`, and logs from `Effect.log*` with `Effect.annotateLogs`, never `console`. Elsewhere, report a failure nobody awaits with Roam's `reportError` and a cost or a surprise with `reportWarning`. No line carries message text, an answer or a credential.

## Tests

- **S61.** Test the bridge with `@effect/vitest`: `it.effect` for Effect code, `layer(...)` and `it.layer` to share a layer across tests, and `TestClock` for time. Use `it.live` only when real time or real services are the point. Test plugins with `node:test` on Roam's harness (S76).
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

- **S65.** Tests live in a plugin's `test/` folder, never beside what ships. The bridge's are in `plugins/claude/bridge-test/`, because `test/` belongs to Roam's runner.

## Plugins

- **S70.** Build on what Roam has: its things, requests, ticks, settings rows and agent tools. Write a plugin only for what no Roam plugin covers.
- **S71.** Keep each side in its own file: `contract.ts` for what crosses between them, `server.ts`, `worker.ts` and `web.tsx` for the three facets, `messages.ts` for every word a person reads. A contract holds no server or page code.
- **S72.** Check who is asking on the server, in the method, from the context Roam passes. A tick that hides a button protects nothing.
- **S73.** Let a check that guards something fail closed. When the mode, the budget or the goal is not known yet, refuse or wait, and never let the call through.
- **S74.** Make a repeat harmless. A worker or the server can stop between any two steps, so give each outside effect a key derived from what it is for, and record it with that key.
- **S75.** Describe a JSON document or memo with a `type` alias, not an `interface`, which has no index signature.
- **S76.** Test a plugin through Roam's harness (`/v1/testing`) with a real server and worker, and a page part through `/v1/testing/page`. A menu or a sheet needs a page test: a server test cannot see it crash.
- **S77.** Take colours, spacing and controls from Roam's kit and Elanor. A CSS module is for placement only.

## Ports from other repos

- **S64.** Port functionality and intent, not lines. Read the source to understand it, then write new code to these standards and Cairn's names.

## Names instead of comments

- **S66.** Replaced by S69: no symbol carries JSDoc. An exported symbol's name and type state what it is and does. When one sentence would have said the sharpest fact the signature cannot, put that fact in the signature: a narrower type, a branded schema, a name that says the constraint or the side effect.
- **S67.** Replaced by S69. A typed failure shows in the error channel's type, its tag and its `reason`, never in prose beside it. An object field whose meaning goes beyond its name and type gets a better name, or a schema that states the constraint.
- **S68.** Use domain vocabulary readers will search for. Keep ticket names, phases and planning language out of names, docs and messages. When a safe change depends on an invariant the code does not show, make the code show it: a type, a refinement, an owning constructor or a test that fails when it breaks.
- **S69.** Code carries no comments, and none are added. Only functional directives remain: lint disables with their rule list and no reason, shebangs, TypeScript and bundler pragmas (`@ts-expect-error`, triple-slash references, `@vite-ignore`, `@__PURE__`) and a Dockerfile's parser directives. A comment is a claim nothing checks, so it drifts from the code it describes; names, types, schemas and tests are checked by `pnpm check` on every change. To learn what code does and why, read its names, its types and the tests that exercise it.

import { Context, Effect, Layer } from "effect";

export type ClaudeLogin = "loggedIn" | "loggedOut" | "unknown";

export const loginAllowsTurns = (login: ClaudeLogin): boolean =>
  login !== "loggedOut";

export class ClaudeAccount extends Context.Service<
  ClaudeAccount,
  {
    readonly login: Effect.Effect<ClaudeLogin>;
  }
>()("cairn/bridge/ClaudeAccount") {
  static readonly layer: Layer.Layer<ClaudeAccount> = Layer.succeed(
    ClaudeAccount,
    ClaudeAccount.of({ login: Effect.succeed("unknown") })
  );

  static readonly fixed = (login: ClaudeLogin): Layer.Layer<ClaudeAccount> =>
    Layer.succeed(
      ClaudeAccount,
      ClaudeAccount.of({ login: Effect.succeed(login) })
    );
}

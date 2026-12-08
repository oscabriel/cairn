import { Console, Context, Layer } from "effect";
import type { Effect } from "effect";

export class CliOutput extends Context.Service<
  CliOutput,
  {
    out(line: string): Effect.Effect<void>;
    err(line: string): Effect.Effect<void>;
  }
>()("cairn/cli/CliOutput") {
  static readonly layerConsole = Layer.succeed(
    CliOutput,
    CliOutput.of({
      out: (line) => Console.log(line),
      err: (line) => Console.error(line),
    })
  );
}

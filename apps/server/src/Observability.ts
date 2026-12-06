import { appendFileSync } from "node:fs";

import { Config, Effect, Layer, Logger, Option, References } from "effect";
import { FetchHttpClient } from "effect/http";
import { Otlp, OtlpSerialization } from "effect/observability";

export type LogFormat = "json" | "pretty";

const logLevel = Config.LogLevel("CAIRN_LOG_LEVEL").pipe(
  Config.withDefault("Info" as const)
);

const eventsLogPath = Config.option(Config.String("CAIRN_EVENTS_LOG"));

const consoleLogger = (format: LogFormat) =>
  format === "json" ? Logger.consoleJson : Logger.consolePretty();

const eventsFileLogger = (file: string) =>
  Logger.map(Logger.formatJson, (line) => {
    appendFileSync(file, `${line}\n`);
  });

const loggers = (format: LogFormat) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const level = yield* logLevel;
      const events = yield* eventsLogPath;
      const minimum = Layer.succeed(References.MinimumLogLevel, level);

      if (Option.isNone(events)) {
        return Layer.merge(
          Logger.layer([consoleLogger(format)], { mergeWithExisting: false }),
          minimum
        );
      }

      return Layer.merge(
        Logger.layer([consoleLogger(format), eventsFileLogger(events.value)], {
          mergeWithExisting: false,
        }),
        minimum
      );
    })
  );

const telemetry = Otlp.layerFromConfig({
  resource: { serviceName: "cairn-brain" },
  loggerMergeWithExisting: true,
}).pipe(
  Layer.provide(OtlpSerialization.layerJson),
  Layer.provide(FetchHttpClient.layer)
);

export const observabilityLayer = (format: LogFormat) =>
  telemetry.pipe(Layer.provideMerge(loggers(format)));

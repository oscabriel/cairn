import { existsSync, readFileSync, realpathSync } from "node:fs";
import { inspect } from "node:util";
import { parentPort, workerData } from "node:worker_threads";

import * as Prove from "@alchemy.run/domain/Prove";
import { Effect, FileSystem, Layer, Path, PlatformError, Schema } from "effect";

import { Capacity } from "../src/aggregates/Capacity.ts";
import { Device } from "../src/aggregates/Device.ts";
import { PeerBrain } from "../src/aggregates/PeerBrain.ts";
import { Project } from "../src/aggregates/Project.ts";
import { ProviderAccount } from "../src/aggregates/ProviderAccount.ts";
import { Settings } from "../src/aggregates/Settings.ts";
import { Thread } from "../src/aggregates/Thread.ts";
import { ProofJob } from "./Prover.ts";
import type {
  AggregateName,
  AggregateReport,
  CommandReport,
} from "./Prover.ts";

type Aggregate = Parameters<typeof Prove.report>[0];

const aggregates: Record<AggregateName, Aggregate> = {
  Capacity,
  Device,
  PeerBrain,
  Project,
  ProviderAccount,
  Settings,
  Thread,
};

const unreadable =
  (method: string, path: string) =>
  (cause: unknown): PlatformError.PlatformError =>
    PlatformError.systemError({
      _tag: "NotFound",
      module: "FileSystem",
      method,
      pathOrDescriptor: path,
      cause,
    });

const SourceFiles = Layer.merge(
  FileSystem.layerNoop({
    exists: (path) => Effect.sync(() => existsSync(path)),
    readFileString: (path) =>
      Effect.try({
        try: () => readFileSync(path, "utf-8"),
        catch: unreadable("readFileString", path),
      }),
    realPath: (path) =>
      Effect.try({
        try: () => realpathSync(path),
        catch: unreadable("realPath", path),
      }),
  }),
  Path.layer
);

class NoSuchCommand extends Schema.TaggedError<NoSuchCommand>()(
  "NoSuchCommand",
  { message: Schema.String }
) {}

const onlyCommand = (aggregate: Aggregate, tag: string): Aggregate => {
  const definition = {
    ...aggregate.definition,
    commands: aggregate.definition.commands.filter(
      (command) => command.tag === tag
    ),
  };

  return new Proxy(aggregate, {
    get: (target, property): unknown =>
      property === "definition" ? definition : Reflect.get(target, property),
  });
};

const verdictText = (verdict: Prove.Verdict) =>
  verdict._tag === "Unknown" ? `Unknown: ${verdict.reason}` : verdict._tag;

const brokenVerdicts = (report: Prove.Report) =>
  [
    ...report.commands.map(({ command, schema }) => ({
      command,
      rule: "state schema",
      verdict: schema,
    })),
    ...report.invariants.flatMap(({ name, commands }) =>
      commands.map(({ command, verdict }) => ({ command, rule: name, verdict }))
    ),
  ].filter(
    ({ verdict }) =>
      verdict._tag === "Violated" ||
      verdict._tag === "Misread" ||
      verdict._tag === "Unconfirmed"
  );

const commandReportOf = (report: Prove.Report): CommandReport => ({
  schemaVerdicts: Object.fromEntries(
    report.commands.map(({ command, schema }) => [command, schema._tag])
  ),
  verdicts: Object.fromEntries(
    report.invariants.map(({ name, commands }) => [
      name,
      Object.fromEntries(
        commands.map(({ command, verdict }) => [command, verdictText(verdict)])
      ),
    ])
  ),
  broken: brokenVerdicts(report).map((entry) => inspect(entry, { depth: 8 })),
});

const aggregateReportOf = (report: Prove.Report): AggregateReport => ({
  ...commandReportOf(report),
  proved: Prove.proved({ ...report, outside: [] }),
  outside: report.outside,
});

const reportOn = (name: AggregateName, aggregate: Aggregate) =>
  Prove.report(aggregate, {
    source: new URL(`../src/aggregates/${name}.ts`, import.meta.url),
    suggest: false,
  }).pipe(Effect.provide(SourceFiles));

const run = Effect.gen(function* () {
  const job = yield* Schema.decodeUnknownEffect(ProofJob)(workerData);

  const aggregate = aggregates[job.aggregate];

  if (job._tag === "WholeAggregate") {
    return aggregateReportOf(yield* reportOn(job.aggregate, aggregate));
  }

  const only = onlyCommand(aggregate, job.command);

  if (only.definition.commands.length === 0) {
    return yield* new NoSuchCommand({
      message: `${job.aggregate} has no command ${job.command}`,
    });
  }

  return commandReportOf(yield* reportOn(job.aggregate, only));
});

parentPort?.postMessage(await Effect.runPromise(run), []);

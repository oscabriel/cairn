import { inspect } from "node:util";
import { Worker } from "node:worker_threads";

import { Duration, Effect, flow, Predicate, Schema } from "effect";

import { testLimit } from "./TestKit.ts";

const AggregateName = Schema.Literals([
  "Capacity",
  "Device",
  "PeerBrain",
  "Project",
  "ProviderAccount",
  "Settings",
  "Thread",
]);

export type AggregateName = typeof AggregateName.Type;

export const ProofJob = Schema.TaggedUnion({
  WholeAggregate: { aggregate: AggregateName },
  OneCommand: { aggregate: AggregateName, command: Schema.String },
});

export type ProofJob = typeof ProofJob.Type;

export const CommandReport = Schema.Struct({
  schemaVerdicts: Schema.Record(Schema.String, Schema.String),
  verdicts: Schema.Record(
    Schema.String,
    Schema.Record(Schema.String, Schema.String)
  ),
  broken: Schema.Array(Schema.String),
});

export type CommandReport = typeof CommandReport.Type;

export const AggregateReport = Schema.Struct({
  ...CommandReport.fields,
  proved: Schema.Boolean,
  outside: Schema.Array(Schema.String),
});

export type AggregateReport = typeof AggregateReport.Type;

export class ProofStopped extends Schema.TaggedError<ProofStopped>()(
  "ProofStopped",
  {
    message: Schema.String,
    reason: Schema.Literals(["timeout", "crashed"]),
    cause: Schema.optional(Schema.Defect()),
  }
) {}

export const PROOF_LIMIT_MILLIS = testLimit(30_000);

interface ProofOptions {
  readonly limitMillis?: number;
  readonly worker?: URL;
}

const PROVER_WORKER = new URL("ProverWorker.ts", import.meta.url);

const subjectOf = (job: ProofJob) =>
  job._tag === "OneCommand"
    ? `${job.aggregate} (${job.command})`
    : job.aggregate;

const causeText = (cause: unknown) =>
  Predicate.isError(cause) ? String(cause) : inspect(cause);

const crashed = (job: ProofJob, what: string) => (cause: unknown) =>
  new ProofStopped({
    message: `The prover stopped while proving ${subjectOf(job)}: ${what}: ${causeText(cause)}`,
    reason: "crashed",
    cause,
  });

const prove = <Report>(
  job: ProofJob,
  decodeReport: (posted: unknown) => Effect.Effect<Report, Schema.SchemaError>,
  {
    limitMillis = PROOF_LIMIT_MILLIS,
    worker = PROVER_WORKER,
  }: ProofOptions = {}
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => new Worker(worker, { workerData: job })),
    (running) =>
      Effect.callback<Report, ProofStopped>((resume) => {
        running.once(
          "message",
          flow(
            decodeReport,
            Effect.mapError(crashed(job, "its report is garbled")),
            resume
          )
        );
        running.on("error", (cause) => {
          resume(Effect.fail(crashed(job, "its worker failed")(cause)));
        });
        running.once("messageerror", (cause) => {
          resume(
            Effect.fail(crashed(job, "its report could not be read")(cause))
          );
        });
        running.once("exit", (code) => {
          resume(
            Effect.fail(
              crashed(
                job,
                "its worker left no report"
              )(new Error(`exit ${code}`))
            )
          );
        });
      }),
    (running) => Effect.promise(async () => await running.terminate())
  ).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(limitMillis),
      orElse: () =>
        Effect.fail(
          new ProofStopped({
            message: `The prover was stopped after ${limitMillis} ms while still proving ${subjectOf(job)}`,
            reason: "timeout",
          })
        ),
    })
  );

const decodeAggregateReport = Schema.decodeUnknownEffect(AggregateReport);

const decodeCommandReport = Schema.decodeUnknownEffect(CommandReport);

export const proveAggregate = (
  aggregate: AggregateName,
  options?: ProofOptions
) =>
  prove({ _tag: "WholeAggregate", aggregate }, decodeAggregateReport, options);

export const proveCommand = (
  aggregate: AggregateName,
  command: string,
  options?: ProofOptions
) =>
  prove(
    { _tag: "OneCommand", aggregate, command },
    decodeCommandReport,
    options
  );

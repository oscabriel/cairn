import { Duration, Effect, FileSystem, Layer, Option, Schedule } from "effect";

export const MEMORY_SAMPLE_INTERVAL = Duration.seconds(30);

export const MEMORY_PEAK_STEP = 64 * 1024 * 1024;

export interface MemorySample {
  readonly rss: number;
  readonly heapUsed: number;
  readonly external: number;
  readonly arrayBuffers: number;
  readonly cgroup: Option.Option<number>;
  readonly cgroupPeak: Option.Option<number>;
}

const measured = (sample: MemorySample): number =>
  Option.getOrElse(
    Option.orElse(sample.cgroupPeak, () => sample.cgroup),
    () => sample.rss
  );

export const nextPeak = (
  lastLogged: Option.Option<number>,
  sample: MemorySample
): Option.Option<number> => {
  const value = measured(sample);

  return Option.match(lastLogged, {
    onNone: () => Option.some(value),
    onSome: (last) =>
      value >= last + MEMORY_PEAK_STEP ? Option.some(value) : Option.none(),
  });
};

const megabytes = (bytes: number): number => Math.round(bytes / (1024 * 1024));

const cgroupFigure = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const membership = yield* fs.readFileString("/proc/self/cgroup");

    const path = Option.fromNullishOr(
      membership
        .split("\n")
        .find((line) => line.startsWith("0::"))
        ?.slice(3)
    );

    if (Option.isNone(path)) {
      return Option.none<number>();
    }

    const text = yield* fs.readFileString(
      `/sys/fs/cgroup${path.value}/${file}`
    );

    const bytes = Number(text.trim());

    return Number.isFinite(bytes) ? Option.some(bytes) : Option.none<number>();
  }).pipe(Effect.orElseSucceed(() => Option.none<number>()));

const sample = Effect.gen(function* () {
  const usage = yield* Effect.sync(() => process.memoryUsage());
  const cgroup = yield* cgroupFigure("memory.current");
  const cgroupPeak = yield* cgroupFigure("memory.peak");

  return {
    rss: usage.rss,
    heapUsed: usage.heapUsed,
    external: usage.external,
    arrayBuffers: usage.arrayBuffers,
    cgroup,
    cgroupPeak,
  } satisfies MemorySample;
});

export const MemoryWatch = Layer.effectDiscard(
  Effect.gen(function* () {
    let lastLogged = Option.none<number>();

    const check = Effect.gen(function* () {
      const reading = yield* sample;
      const peak = nextPeak(lastLogged, reading);

      if (Option.isNone(peak)) {
        return;
      }

      lastLogged = peak;

      yield* Effect.logInfo("brain memory peak").pipe(
        Effect.annotateLogs({
          event: "brain_memory_peak",
          cgroupPeakMb: Option.getOrNull(
            Option.map(reading.cgroupPeak, megabytes)
          ),
          cgroupMb: Option.getOrNull(Option.map(reading.cgroup, megabytes)),
          rssMb: megabytes(reading.rss),
          heapUsedMb: megabytes(reading.heapUsed),
          externalMb: megabytes(reading.external),
          arrayBuffersMb: megabytes(reading.arrayBuffers),
        })
      );
    });

    yield* check.pipe(
      Effect.repeat(Schedule.spaced(MEMORY_SAMPLE_INTERVAL)),
      Effect.forkScoped
    );
  })
);

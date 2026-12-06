import { Effect, Layer, Option, Ref } from "effect";

import { PortalUnitError, PortalUnits } from "./PortalUnits.ts";
import type { UnitSpec } from "./PortalUnits.ts";

interface FakeUnit {
  readonly spec: UnitSpec;
  readonly active: boolean;
}

interface FakeUnitsState {
  readonly units: ReadonlyMap<string, FakeUnit>;
  readonly busy: ReadonlySet<number>;
  readonly answering: boolean;
  readonly starts: number;
}

export interface FakeUnits {
  readonly units: PortalUnits["Service"];
  exit(unit: string): Effect.Effect<void>;
  setAnswering(answering: boolean): Effect.Effect<void>;
  hold(port: number): Effect.Effect<void>;
  readonly running: Effect.Effect<ReadonlyArray<string>>;
  readonly starts: Effect.Effect<number>;
  specOf(unit: string): Effect.Effect<Option.Option<UnitSpec>>;
}

const without = (units: ReadonlyMap<string, FakeUnit>, unit: string) => {
  const next = new Map(units);
  next.delete(unit);

  return next;
};

const portOf = (unit: FakeUnit) => Number(unit.spec.env.PORT ?? "0");

export const makeFakeUnits = Effect.gen(function* () {
  const state = yield* Ref.make<FakeUnitsState>({
    units: new Map(),
    busy: new Set(),
    answering: true,
    starts: 0,
  });

  const start = (spec: UnitSpec) =>
    Effect.gen(function* () {
      const current = yield* Ref.get(state);

      if (current.units.get(spec.unit)?.active === true) {
        return yield* new PortalUnitError({
          message: `systemd-run refused ${spec.unit}: the unit already runs.`,
          operation: "start",
          unit: spec.unit,
          detail: `Failed to start transient service unit: Unit ${spec.unit}.service was already loaded or has a fragment file.`,
        });
      }

      return yield* Ref.set(state, {
        ...current,
        units: new Map(current.units).set(spec.unit, { spec, active: true }),
        starts: current.starts + 1,
      });
    });

  const isActive = (unit: string) =>
    Effect.map(
      Ref.get(state),
      (current) => current.units.get(unit)?.active === true
    );

  const stop = (unit: string) =>
    Ref.update(state, (current) => ({
      ...current,
      units: without(current.units, unit),
    }));

  const list = (prefix: string) =>
    Effect.map(Ref.get(state), (current) =>
      [...current.units.keys()].filter((name) => name.startsWith(prefix))
    );

  const units: PortalUnits["Service"] = {
    start,
    isActive,
    stop,
    list,
    journal: (unit) => Effect.succeed(`(fake journal of ${unit})`),
    portFree: (port) =>
      Effect.map(
        Ref.get(state),
        (current) =>
          !current.busy.has(port) &&
          ![...current.units.values()].some(
            (running) => running.active && portOf(running) === port
          )
      ),
    answers: (port) =>
      Effect.map(
        Ref.get(state),
        (current) =>
          current.answering &&
          [...current.units.values()].some(
            (running) => running.active && portOf(running) === port
          )
      ),
  };

  const fake: FakeUnits = {
    units,
    exit: stop,
    setAnswering: (answering) =>
      Ref.update(state, (current) => ({ ...current, answering })),
    hold: (port) =>
      Ref.update(state, (current) => ({
        ...current,
        busy: new Set(current.busy).add(port),
      })),
    running: Effect.map(Ref.get(state), (current) =>
      [...current.units].flatMap(([name, unit]) => (unit.active ? [name] : []))
    ),
    starts: Effect.map(Ref.get(state), (current) => current.starts),
    specOf: (unit) =>
      Effect.map(Ref.get(state), (current) =>
        Option.map(
          Option.fromUndefinedOr(current.units.get(unit)),
          (found) => found.spec
        )
      ),
  };

  return fake;
});

export const FakePortalUnitsLayer = Layer.effect(
  PortalUnits,
  Effect.map(makeFakeUnits, (fake) => fake.units)
);

import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit, Option, Scope } from "effect";

import { advertise } from "../src/ops/MdnsAdvertiser.ts";
import type { DatagramSocket, MdnsService } from "../src/ops/MdnsAdvertiser.ts";

const service: MdnsService = {
  instance: "Cairn",
  host: "cairn-test.local",
  port: 3774,
  address: Option.some("192.0.2.10"),
  txt: { brainId: "brain-test" },
};

interface FakeOptions {
  readonly membershipFails: boolean;
}

type Listener = (...args: ReadonlyArray<never>) => void;

class FakeSocket implements DatagramSocket {
  closes = 0;
  sent = 0;
  readonly membershipFails: boolean;
  readonly errorListeners: Array<Listener> = [];

  constructor(options: FakeOptions) {
    this.membershipFails = options.membershipFails;
  }

  on(event: string, listener: Listener): this {
    if (event === "error") {
      this.errorListeners.push(listener);
    }

    return this;
  }

  bind(_port: number, onBound: () => void): this {
    onBound();

    return this;
  }

  addMembership(): void {
    if (this.membershipFails) {
      throw new Error("addMembership ENODEV");
    }
  }

  setMulticastTTL(): this {
    return this;
  }

  send(): void {
    this.sent += 1;
  }

  close(onClosed: () => void): this {
    this.closes += 1;

    if (this.closes > 1) {
      throw new Error("ERR_SOCKET_DGRAM_NOT_RUNNING");
    }

    onClosed();

    return this;
  }

  fail(error: Error): void {
    for (const listener of this.errorListeners) {
      Reflect.apply(listener, this, [error]);
    }
  }
}

const advertiseOn = (socket: FakeSocket, afterOpen: () => unknown) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const handle = yield* advertise(service, () => socket).pipe(
      Scope.provide(scope)
    );

    afterOpen();

    const closedBeforeFinalizer = handle.isClosed();
    const finalized = yield* Effect.exit(Scope.close(scope, Exit.void));

    return {
      closedBeforeFinalizer,
      finalized: Exit.isSuccess(finalized),
      closes: socket.closes,
      sent: socket.sent,
    };
  });

describe("the mDNS advertiser", () => {
  it.effect(
    "logs a failed multicast join instead of throwing, and closes the socket once",
    () =>
      Effect.gen(function* () {
        const socket = new FakeSocket({ membershipFails: true });
        const outcome = yield* advertiseOn(socket, () => {
          socket.fail(new Error("late socket error"));
        });

        expect(outcome).toStrictEqual({
          closedBeforeFinalizer: true,
          finalized: true,
          closes: 1,
          sent: 0,
        });
      })
  );

  it.effect(
    "closes once when a socket error lands before the scope's finalizer",
    () =>
      Effect.gen(function* () {
        const socket = new FakeSocket({ membershipFails: false });
        const outcome = yield* advertiseOn(socket, () => {
          socket.fail(new Error("EADDRINUSE"));
          socket.fail(new Error("a second error"));
        });

        expect(outcome).toStrictEqual({
          closedBeforeFinalizer: true,
          finalized: true,
          closes: 1,
          sent: 1,
        });
      })
  );

  it.effect("closes a healthy socket once when its scope closes", () =>
    Effect.gen(function* () {
      const socket = new FakeSocket({ membershipFails: false });
      const outcome = yield* advertiseOn(socket, () => null);

      expect(outcome).toStrictEqual({
        closedBeforeFinalizer: false,
        finalized: true,
        closes: 1,
        sent: 1,
      });
    })
  );
});

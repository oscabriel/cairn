import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { assert, describe, it } from "@effect/vitest";

import { holdLock } from "./check-lock.ts";

const lockFile = () =>
  path.join(mkdtempSync(path.join(os.tmpdir(), "check-lock-")), "lock");

describe("the check lock", () => {
  it("is taken at once when nothing holds it", async () => {
    let waited = false;

    const release = await holdLock(lockFile(), () => {
      waited = true;
    });

    release();
    assert.isFalse(waited);
  });

  it("makes a second check wait until the first lets go", async () => {
    const file = lockFile();
    const order: Array<string> = [];
    const releaseFirst = await holdLock(file, () => {
      order.push("first waited");
    });
    const waiting = Promise.withResolvers<boolean>();

    const second = holdLock(file, () => {
      order.push("second waits");
      waiting.resolve(true);
    });

    await waiting.promise;
    order.push("first lets go");
    releaseFirst();

    const releaseSecond = await second;

    order.push("second holds");
    releaseSecond();

    assert.deepStrictEqual(order, [
      "second waits",
      "first lets go",
      "second holds",
    ]);
  });
});

import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

import * as Domain from "@alchemy.run/domain";
import type { HostedModel, Subscription } from "@alchemy.run/domain/Platform";
import { NodeHttpServer, NodeSocket } from "@effect/platform-node";
import { SqliteClient } from "@effect/sql-sqlite-node";
import { assert, describe, it } from "@effect/vitest";
import { Callbacks } from "alchemy/Callback";
import { callOnce, ObjectState } from "alchemy/Workers/ObjectHost";
import type { Namespace, ObjectImpl } from "alchemy/Workers/ObjectHost";
import {
  Cause,
  Clock,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Queue,
  Schema,
  Scope,
  Stream,
} from "effect";
import { FetchHttpClient, HttpClient, HttpServer } from "effect/http";
import { Reactivity } from "effect/reactivity";
import { Activity, DurableClock, DurableDeferred } from "effect/workflow";

import * as DomainSqlite from "../src/DomainSqlite.ts";
import { makeObjectHost } from "../src/SqliteObjectHost.ts";
import {
  makeAlarms,
  makeObjectStorage,
  migrate,
  prefixUpperBound,
} from "../src/SqliteObjectStorage.ts";
import type { Alarms } from "../src/SqliteObjectStorage.ts";
import { testLimit } from "./kill-gate/KillGateProcess.ts";

class AlreadyOpen extends Domain.Rejection("AlreadyOpen") {}
class NotOpen extends Domain.Rejection("NotOpen") {}
class InsufficientFunds extends Domain.Rejection("InsufficientFunds", {
  balance: Schema.Int,
}) {}

class AccountOpened extends Domain.Event("AccountOpened", {
  owner: Schema.String,
}) {}
class MoneyDeposited extends Domain.Event("MoneyDeposited", {
  amount: Schema.Int,
  balanceAfter: Schema.Int,
}) {}
class MoneyWithdrawn extends Domain.Event("MoneyWithdrawn", {
  amount: Schema.Int,
  balanceAfter: Schema.Int,
}) {}
class OfferExpired extends Domain.Event("OfferExpired", {}) {}

class OpenAccount extends Domain.Command("OpenAccount", {
  input: { accountId: Schema.String, owner: Schema.String },
  events: [AccountOpened],
  rejects: [AlreadyOpen],
}) {}
class DepositMoney extends Domain.Command("DepositMoney", {
  input: { accountId: Schema.String, amount: Schema.Int },
  events: [MoneyDeposited],
  rejects: [NotOpen],
  reply: { balance: Schema.Int },
}) {}
class WithdrawMoney extends Domain.Command("WithdrawMoney", {
  input: { accountId: Schema.String, amount: Schema.Int },
  events: [MoneyWithdrawn],
  rejects: [NotOpen, InsufficientFunds],
}) {}
class ExpireOffer extends Domain.Command("ExpireOffer", {
  input: { accountId: Schema.String },
  events: [OfferExpired],
}) {}
class TransferFunds extends Domain.Command("TransferFunds", {
  input: { from: Schema.String, to: Schema.String, amount: Schema.Int },
  events: [MoneyWithdrawn, MoneyDeposited],
  rejects: [NotOpen, InsufficientFunds],
}) {}

const AccountState = Schema.Union([
  Schema.TaggedStruct("Unopened", {}),
  Schema.TaggedStruct("Open", {
    owner: Schema.String,
    balance: Schema.Int,
    offerExpired: Schema.Boolean,
  }),
]);
type AccountState = typeof AccountState.Type;
type Open = Extract<AccountState, { readonly _tag: "Open" }>;

const openFor = (state: AccountState): Open | NotOpen =>
  state._tag === "Open" ? state : new NotOpen();

class Account extends Domain.Aggregate("Account", {
  id: Schema.String,
  state: AccountState,
  initial: { _tag: "Unopened" },
  commands: [OpenAccount, DepositMoney, WithdrawMoney, ExpireOffer],
  keyOf: (command) => command.accountId,
  decide: {
    OpenAccount: (state, command) =>
      state._tag === "Open"
        ? new AlreadyOpen()
        : [new AccountOpened({ owner: command.owner })],
    DepositMoney: (state, command) => {
      const open = openFor(state);
      if (open._tag !== "Open") {
        return open;
      }
      return [
        new MoneyDeposited({
          amount: command.amount,
          balanceAfter: open.balance + command.amount,
        }),
      ];
    },
    WithdrawMoney: (state, command) => {
      const open = openFor(state);
      if (open._tag !== "Open") {
        return open;
      }
      if (command.amount > open.balance) {
        return new InsufficientFunds({ balance: open.balance });
      }
      return [
        new MoneyWithdrawn({
          amount: command.amount,
          balanceAfter: open.balance - command.amount,
        }),
      ];
    },
    ExpireOffer: (state) =>
      state._tag === "Open" && !state.offerExpired ? [new OfferExpired()] : [],
  },
  evolve: {
    AccountOpened: (_, event) => ({
      _tag: "Open" as const,
      owner: event.owner,
      balance: 0,
      offerExpired: false,
    }),
    MoneyDeposited: (state, event) =>
      state._tag === "Open" ? { ...state, balance: event.balanceAfter } : state,
    MoneyWithdrawn: (state, event) =>
      state._tag === "Open" ? { ...state, balance: event.balanceAfter } : state,
    OfferExpired: (state) =>
      state._tag === "Open" ? { ...state, offerExpired: true } : state,
  },
  reply: {
    DepositMoney: (state) => ({
      balance: state._tag === "Open" ? state.balance : 0,
    }),
  },
}) {}

class Transfer extends Domain.Decision(TransferFunds, {
  reads: { from: Account, to: Account },
  keyOf: (command) => ({ from: command.from, to: command.to }),
  decide: ({ from, to }, command) => {
    if (from.state._tag !== "Open" || to.state._tag !== "Open") {
      return new NotOpen();
    }
    if (command.amount > from.state.balance) {
      return new InsufficientFunds({ balance: from.state.balance });
    }
    return [
      from.record(
        new MoneyWithdrawn({
          amount: command.amount,
          balanceAfter: from.state.balance - command.amount,
        })
      ),
      to.record(
        new MoneyDeposited({
          amount: command.amount,
          balanceAfter: to.state.balance + command.amount,
        })
      ),
    ];
  },
}) {}

class AccountSummary extends Domain.View("AccountSummary", {
  from: [Account],
  key: Account,
  state: Schema.Struct({
    owner: Schema.NullOr(Schema.String),
    balance: Schema.Int,
    offerExpired: Schema.Boolean,
  }),
  initial: { owner: null, balance: 0, offerExpired: false },
  evolve: {
    AccountOpened: (view, event) => ({ ...view, owner: event.owner }),
    MoneyDeposited: (view, event) => ({ ...view, balance: event.balanceAfter }),
    MoneyWithdrawn: (view, event) => ({ ...view, balance: event.balanceAfter }),
    OfferExpired: (view) => ({ ...view, offerExpired: true }),
  },
}) {}

const WELCOME_BONUS = 10;

class WelcomeOffer extends Domain.Policy("WelcomeOffer", {
  from: Account,
  on: [AccountOpened],
}) {}

const WelcomeOfferLive = WelcomeOffer.toLayer(
  Effect.gen(function* () {
    const accounts = yield* Account;
    return Effect.fn(function* ({ source }) {
      yield* accounts
        .send(
          new DepositMoney({ accountId: source.id, amount: WELCOME_BONUS }),
          {
            commandId: `welcome:${source.id}`,
          }
        )
        .pipe(Effect.orDie);
      yield* accounts.schedule(new ExpireOffer({ accountId: source.id }), {
        after: "1500 millis",
        commandId: `expire:${source.id}`,
      });
    });
  })
);

const Approval = DurableDeferred.make("approval", {
  success: Schema.Literals(["approved", "refused"]),
});

class Payout extends Domain.Saga("Payout", {
  key: Schema.String,
  input: { from: Schema.String, to: Schema.String, amount: Schema.Int },
  result: { outcome: Schema.Literals(["paid", "refused"]) },
}) {}

interface PayoutInput {
  readonly from: string;
  readonly to: string;
  readonly amount: number;
}

const PayoutLive = Payout.toLayer(
  Effect.gen(function* () {
    const accounts = yield* Account;
    return Effect.fn(function* ({ from, to, amount }: PayoutInput) {
      yield* Activity.make({
        name: "hold",
        execute: accounts
          .send(new WithdrawMoney({ accountId: from, amount }))
          .pipe(Effect.asVoid, Effect.orDie),
      });
      if ((yield* DurableDeferred.await(Approval)) === "refused") {
        yield* Activity.make({
          name: "release",
          execute: accounts
            .send(new DepositMoney({ accountId: from, amount }))
            .pipe(Effect.asVoid, Effect.orDie),
        });
        return { outcome: "refused" as const };
      }
      yield* DurableClock.sleep({
        name: "cool-off",
        duration: "1 second",
        inMemoryThreshold: 0,
      });
      yield* Activity.make({
        name: "pay",
        execute: accounts
          .send(new DepositMoney({ accountId: to, amount }))
          .pipe(Effect.asVoid, Effect.orDie),
      });
      return { outcome: "paid" as const };
    });
  })
);

class Bank extends Domain.Model("Bank", {
  aggregates: [Account],
  decisions: [Transfer],
  views: [AccountSummary],
  policies: [WelcomeOffer],
  sagas: [Payout],
}) {}

class BankApi extends Domain.Api("BankApi", {
  model: Bank,
  commands: ["DepositMoney"],
  views: ["AccountSummary"],
}) {}

class Ledger extends Domain.Model("Bank", {
  aggregates: [Account],
}) {}

const BankHandlers = Layer.mergeAll(WelcomeOfferLive, PayoutLive);

const tempPaths = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(path.join(tmpdir(), "domain-sqlite-"))),
  (directory) =>
    Effect.sync(() => {
      rmSync(directory, { recursive: true, force: true });
    })
).pipe(
  Effect.map((directory): DomainSqlite.DomainSqliteOptions => ({
    domainPath: path.join(directory, "domain.sqlite"),
    workflowsPath: path.join(directory, "workflows.sqlite"),
  }))
);

const bankOn = (options: DomainSqlite.DomainSqliteOptions) =>
  Bank.layer(BankHandlers).pipe(Layer.provide(DomainSqlite.layer(options)));

const opened = <A, E, R>(
  options: DomainSqlite.DomainSqliteOptions,
  program: Effect.Effect<A, E, R>
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const context = yield* Layer.build(bankOn(options));
      return yield* program.pipe(Effect.provideContext(context));
    })
  );

const balanceReaches = (accountId: string, balance: number) =>
  Effect.gen(function* () {
    const summaries = yield* AccountSummary;
    return yield* summaries.waitFor(
      Account.ref(accountId),
      { balance: { equals: balance } },
      { timeout: "10 seconds" }
    );
  });

const openWithBonus = (accountId: string) =>
  Effect.gen(function* () {
    const accounts = yield* Account;
    yield* accounts.send(new OpenAccount({ accountId, owner: accountId }));
    yield* balanceReaches(accountId, WELCOME_BONUS);
  });

const balanceOf = (accountId: string) =>
  Effect.gen(function* () {
    const accounts = yield* Account;
    const state = yield* accounts.get(Account.ref(accountId));
    return state._tag === "Open" ? state.balance : undefined;
  });

const inUseHolder = (exit: Exit.Exit<unknown, unknown>) => {
  assert.isTrue(Exit.isFailure(exit));
  const defect = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
  assert.instanceOf(defect, DomainSqlite.DomainSqliteInUse);
  return defect instanceof DomainSqlite.DomainSqliteInUse
    ? defect.holder
    : undefined;
};

const LOCK_SCRIPT = `
const { DatabaseSync } = require("node:sqlite");
const [file, mode] = process.argv.slice(1);
const database = new DatabaseSync(file);
try {
  if (mode === "read") {
    database.prepare("SELECT count(*) FROM sqlite_master").get();
    console.log("read");
    process.exit(0);
  }
  database.exec("PRAGMA locking_mode = EXCLUSIVE");
  database.exec("BEGIN EXCLUSIVE");
  database.exec("COMMIT");
} catch {
  console.log("busy");
  process.exit(0);
}
console.log("held");
setInterval(() => {}, 1000);
`;

const readFromAnotherProcess = (file: string) =>
  spawnSync(process.execPath, ["-e", LOCK_SCRIPT, file, "read"], {
    encoding: "utf-8",
  }).stdout.trim();

const holdInAnotherProcess = (file: string) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const holder = spawn(
        process.execPath,
        ["-e", LOCK_SCRIPT, file, "hold"],
        {
          stdio: ["ignore", "pipe", "inherit"],
        }
      );
      const line = yield* Effect.callback<string>((resume) => {
        holder.stdout.once("data", (chunk: Buffer) => {
          resume(Effect.succeed(chunk.toString("utf-8").trim()));
        });
      });
      assert.strictEqual(line, "held");
      return holder;
    }),
    (holder) =>
      Effect.sync(() => {
        holder.kill("SIGKILL");
      })
  );

const memorySql = Effect.gen(function* () {
  const sql = yield* SqliteClient.make({ filename: ":memory:" });
  yield* migrate(sql);
  return sql;
}).pipe(Effect.orDie);

const probeModel: HostedModel = {
  modelName: "Probe",
  id: {},
  sagas: [],
  legacyData: false,
};

const subscription: Subscription = {
  requestId: 1,
  mode: "watch",
  context: {},
  cursor: 0,
};

const callObject = (
  namespace: Namespace,
  key: string,
  method: string,
  ...args: ReadonlyArray<unknown>
) => {
  const member = namespace.getByName(key)[method];
  return member === undefined
    ? Effect.die(new Error(`no method ${method}`))
    : // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
      callOnce<unknown>(member(...args));
};

const ringer = (rung: Queue.Queue<number>): ObjectImpl =>
  Effect.gen(function* () {
    const callbacks = yield* Callbacks;
    const ring = yield* callbacks.make("ring", (count: number) =>
      Queue.offer(rung, count)
    );
    return {
      ring: (count: number, at: number) =>
        ring.schedule(String(count), { at, payload: count }).pipe(Effect.orDie),
    };
  });

const socketCounter: ObjectImpl = Effect.gen(function* () {
  const { sockets } = yield* ObjectState;
  if (sockets === undefined) {
    return yield* Effect.die(new Error("the host gives objects no sockets"));
  }
  return {
    fetch: Effect.map(sockets.accept(), ([response]) => response),
    open: () => Effect.map(sockets.all(), (all) => all.length),
  };
});

const nester = (namespace: () => Namespace | undefined): ObjectImpl =>
  Effect.gen(function* () {
    const { storage } = yield* ObjectState;
    return {
      ping: () => Effect.succeed("pong"),
      nested: () =>
        Effect.suspend(() => {
          const nesters = namespace();
          return nesters === undefined
            ? Effect.die(new Error("Nester is not declared yet"))
            : storage.transaction(callObject(nesters, "other", "ping"));
        }),
    };
  });

describe("SQLite object host and storage", () => {
  it.live("lists a prefix as one key range", () =>
    Effect.gen(function* () {
      assert.strictEqual(prefixUpperBound("a:"), "a;");
      assert.strictEqual(prefixUpperBound("a\u{10FFFF}"), "b");
      assert.strictEqual(prefixUpperBound("\uD7FF"), "\uE000");
      assert.isUndefined(prefixUpperBound("\u{10FFFF}"));
      const sql = yield* memorySql;
      const storage = makeObjectStorage(sql, "Probe/p-1");
      yield* makeObjectStorage(sql, "Probe/p-2").put("a:2", 99);
      yield* storage.put({
        a: 0,
        "a:": 1,
        "a:1": 2,
        "a:\u{10FFFF}": 3,
        "a;": 4,
        b: 5,
        "é:x": 6,
        "é;": 7,
        "\uD7FF1": 8,
        "\uE000": 9,
        "\u{10FFFF}": 10,
        "\u{10FFFF}x": 11,
      });
      const keys = (prefix: string, reverse = false, limit?: number) =>
        Effect.map(
          storage.list({
            prefix,
            reverse,
            ...(limit === undefined ? {} : { limit }),
          }),
          (listed) => [...listed.keys()]
        );
      assert.deepStrictEqual(yield* keys("a:"), ["a:", "a:1", "a:\u{10FFFF}"]);
      assert.deepStrictEqual(yield* keys("a:", true, 2), [
        "a:\u{10FFFF}",
        "a:1",
      ]);
      assert.deepStrictEqual(yield* keys("é:"), ["é:x"]);
      assert.deepStrictEqual(yield* keys("\uD7FF"), ["\uD7FF1"]);
      assert.deepStrictEqual(yield* keys("\u{10FFFF}"), [
        "\u{10FFFF}",
        "\u{10FFFF}x",
      ]);
    }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );

  it.live("puts more entries than one batch all or none", () =>
    Effect.gen(function* () {
      const sql = yield* memorySql;
      const storage = makeObjectStorage(sql, "Probe/bulk");
      const entries = Object.fromEntries(
        Array.from(
          { length: 300 },
          (_, index) => [`k:${String(index).padStart(3, "0")}`, index] as const
        )
      );
      const refused = yield* Effect.exit(
        storage.put({ ...entries, "k:299": 1n })
      );
      assert.isTrue(Exit.isFailure(refused));
      assert.strictEqual((yield* storage.list({ prefix: "k:" })).size, 0);
      yield* storage.put(entries);
      const stored = yield* storage.list({ prefix: "k:" });
      assert.strictEqual(stored.size, 300);
      assert.strictEqual(stored.get("k:299"), 299);
    }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );

  it.live("keeps firing alarms after the scheduler hits a database error", () =>
    Effect.gen(function* () {
      const sql = yield* memorySql;
      const alarms = makeAlarms(sql);
      let failuresLeft = 3;
      const flaky: Alarms = {
        ...alarms,
        soonest: (classes, excluded) =>
          Effect.suspend(() => {
            if (failuresLeft === 0) {
              return alarms.soonest(classes, excluded);
            }
            failuresLeft -= 1;
            return Effect.die(new Error("disk I/O error"));
          }),
      };
      const { host, started } = yield* makeObjectHost(sql, flaky);
      const rung = yield* Queue.unbounded<number>();
      const ringers = yield* host.declare(probeModel, "Ringer", ringer(rung));
      yield* started;
      yield* callObject(
        ringers,
        "r-1",
        "ring",
        1,
        (yield* Clock.currentTimeMillis) + 50
      );
      assert.strictEqual(
        yield* Queue.take(rung).pipe(Effect.timeout("10 seconds")),
        1
      );
      assert.strictEqual(failuresLeft, 0);
      yield* callObject(
        ringers,
        "r-1",
        "ring",
        2,
        (yield* Clock.currentTimeMillis) + 50
      );
      assert.strictEqual(
        yield* Queue.take(rung).pipe(Effect.timeout("10 seconds")),
        2
      );
    }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );

  it.live("detaches a live read's socket when its upgrade fails", () =>
    Effect.gen(function* () {
      const sql = yield* memorySql;
      const { host, started } = yield* makeObjectHost(sql, makeAlarms(sql));
      const counters = yield* host.declare(
        probeModel,
        "Counter",
        socketCounter
      );
      yield* started;
      assert.isDefined(host.connect);
      if (host.connect === undefined) {
        return;
      }
      yield* HttpServer.serveEffect()(
        host.connect(counters, "c-1", subscription)
      );
      const url = yield* HttpServer.addressFormattedWith(Effect.succeed);
      const response = yield* HttpClient.get(`${url}/?read=1`);
      assert.strictEqual(response.status, 426);
      assert.strictEqual(yield* callObject(counters, "c-1", "open"), 0);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          Reactivity.layer,
          NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" }),
          FetchHttpClient.layer
        )
      )
    )
  );

  it.live("fails a call that reaches a closed host instead of waiting", () =>
    Effect.gen(function* () {
      const sql = yield* memorySql;
      const hostScope = yield* Scope.make();
      const { host, started } = yield* makeObjectHost(
        sql,
        makeAlarms(sql)
      ).pipe(Scope.provide(hostScope));
      const counters = yield* host.declare(
        probeModel,
        "Counter",
        socketCounter
      );
      yield* started;
      yield* Scope.close(hostScope, Exit.void);
      const exit = yield* Effect.exit(
        callObject(counters, "late", "open").pipe(Effect.timeout("2 seconds"))
      );
      assert.isTrue(Exit.isFailure(exit));
      assert.isTrue(Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause));
    }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );

  it.live("refuses a call to another object inside a storage transaction", () =>
    Effect.gen(function* () {
      const sql = yield* memorySql;
      const { host, started } = yield* makeObjectHost(sql, makeAlarms(sql));
      const nesters = yield* host.declare(
        probeModel,
        "Nester",
        nester(() => host.lookup?.(probeModel, "Nester"))
      );
      yield* started;
      const exit = yield* Effect.exit(callObject(nesters, "n-1", "nested"));
      assert.isTrue(Exit.isFailure(exit));
      assert.include(
        Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "",
        "inside a storage transaction"
      );
      assert.strictEqual(yield* callObject(nesters, "n-1", "ping"), "pong");
    }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );
});

describe("SQLite domain host", () => {
  it.live("refuses a second open of one domain until the first closes", () =>
    Effect.gen(function* () {
      const options = yield* tempPaths;
      const elsewhere = yield* tempPaths;
      yield* opened(
        options,
        Effect.gen(function* () {
          yield* openWithBonus("o-1");
          const second = yield* Effect.exit(
            Effect.scoped(
              Layer.build(
                DomainSqlite.layer({
                  ...options,
                  workflowsPath: elsewhere.workflowsPath,
                })
              )
            )
          );
          assert.strictEqual(inUseHolder(second), "this process");
        })
      );
      yield* opened(
        options,
        Effect.gen(function* () {
          assert.strictEqual(yield* balanceOf("o-1"), WELCOME_BONUS);
        })
      );
    })
  );

  it.live(
    "holds the domain against other processes, and a killed holder frees it at once",
    () =>
      Effect.gen(function* () {
        const options = yield* tempPaths;
        yield* Effect.scoped(
          Effect.gen(function* () {
            const holder = yield* holdInAnotherProcess(options.domainPath);
            const refused = yield* Effect.exit(opened(options, Effect.void));
            assert.strictEqual(inUseHolder(refused), "another process");
            holder.kill("SIGKILL");
            yield* Effect.promise(async () => {
              await once(holder, "exit");
            });
          })
        );
        yield* opened(
          options,
          Effect.gen(function* () {
            yield* openWithBonus("x-1");
            assert.strictEqual(
              readFromAnotherProcess(options.domainPath),
              "busy"
            );
          })
        );
        assert.strictEqual(readFromAnotherProcess(options.domainPath), "read");
      }),
    testLimit(60_000)
  );

  it.live("hosts two domains in one process side by side", () =>
    Effect.gen(function* () {
      const first = yield* tempPaths;
      const second = yield* tempPaths;
      yield* opened(
        first,
        Effect.gen(function* () {
          yield* openWithBonus("t-1");
          const ledger = yield* Layer.build(
            Ledger.layer(Layer.empty).pipe(
              Layer.provide(DomainSqlite.layer(second))
            )
          );
          yield* Effect.gen(function* () {
            const accounts = yield* Account;
            yield* accounts.send(
              new OpenAccount({ accountId: "t-2", owner: "lee" })
            );
            assert.strictEqual(yield* balanceOf("t-2"), 0);
            assert.strictEqual(yield* balanceOf("t-1"), undefined);
          }).pipe(Effect.provideContext(ledger));
          assert.strictEqual(yield* balanceOf("t-1"), WELCOME_BONUS);
          assert.strictEqual(yield* balanceOf("t-2"), undefined);
        })
      );
    })
  );

  it.live(
    "commits commands, rejects, dedupes command ids and persists across reopen",
    () =>
      Effect.gen(function* () {
        const options = yield* tempPaths;
        yield* opened(
          options,
          Effect.gen(function* () {
            const accounts = yield* Account;
            yield* accounts.send(
              new OpenAccount({ accountId: "a-1", owner: "sam" })
            );
            const first = yield* accounts.send(
              new DepositMoney({ accountId: "a-1", amount: 50 }),
              { commandId: "deposit-1" }
            );
            const again = yield* accounts.send(
              new DepositMoney({ accountId: "a-1", amount: 50 }),
              { commandId: "deposit-1" }
            );
            assert.strictEqual(again.version, first.version);
            const refused = yield* Effect.flip(
              accounts.send(
                new WithdrawMoney({ accountId: "a-1", amount: 1000 })
              )
            );
            assert.strictEqual(refused._tag, "InsufficientFunds");
            const reopened = yield* Effect.flip(
              accounts.send(new OpenAccount({ accountId: "a-1", owner: "sam" }))
            );
            assert.strictEqual(reopened._tag, "AlreadyOpen");
          })
        );
        yield* opened(
          options,
          Effect.gen(function* () {
            const accounts = yield* Account;
            const summary = yield* balanceReaches("a-1", 50 + WELCOME_BONUS);
            assert.strictEqual(summary.owner, "sam");
            const state = yield* accounts.get(Account.ref("a-1"));
            assert.strictEqual(state._tag, "Open");
            const replayed = yield* accounts.send(
              new DepositMoney({ accountId: "a-1", amount: 50 }),
              { commandId: "deposit-1" }
            );
            assert.strictEqual(replayed.reply.balance, 50);
            assert.strictEqual(yield* balanceOf("a-1"), 50 + WELCOME_BONUS);
          })
        );
      })
  );

  it.live(
    "commits a decision on every aggregate it reads, or on none, across reopen",
    () =>
      Effect.gen(function* () {
        const options = yield* tempPaths;
        yield* opened(
          options,
          Effect.gen(function* () {
            const accounts = yield* Account;
            const transfers = yield* Transfer;
            yield* openWithBonus("d-1");
            yield* openWithBonus("d-2");
            yield* accounts.send(
              new DepositMoney({ accountId: "d-1", amount: 40 })
            );
            const receipt = yield* transfers.send(
              new TransferFunds({ from: "d-1", to: "d-2", amount: 30 })
            );
            assert.strictEqual(receipt.commits.length, 2);
            const tooMuch = yield* Effect.flip(
              transfers.send(
                new TransferFunds({ from: "d-1", to: "d-2", amount: 500 })
              )
            );
            assert.strictEqual(tooMuch._tag, "InsufficientFunds");
            const toNowhere = yield* Effect.flip(
              transfers.send(
                new TransferFunds({ from: "d-2", to: "ghost", amount: 5 })
              )
            );
            assert.strictEqual(toNowhere._tag, "NotOpen");
          })
        );
        yield* opened(
          options,
          Effect.gen(function* () {
            const transfers = yield* Transfer;
            assert.strictEqual(yield* balanceOf("d-1"), 20);
            assert.strictEqual(yield* balanceOf("d-2"), 40);
            assert.strictEqual(yield* balanceOf("ghost"), undefined);
            yield* transfers.send(
              new TransferFunds({ from: "d-2", to: "d-1", amount: 15 })
            );
            assert.strictEqual(yield* balanceOf("d-1"), 35);
            assert.strictEqual(yield* balanceOf("d-2"), 25);
            yield* balanceReaches("d-1", 35);
            yield* balanceReaches("d-2", 25);
          })
        );
      })
  );

  it.live(
    "delivers a policy through the outbox and fires its scheduled command after reopen",
    () =>
      Effect.gen(function* () {
        const options = yield* tempPaths;
        yield* opened(
          options,
          Effect.gen(function* () {
            const accounts = yield* Account;
            yield* accounts.send(
              new OpenAccount({ accountId: "p-1", owner: "pat" })
            );
          })
        );
        yield* opened(
          options,
          Effect.gen(function* () {
            const summary = yield* balanceReaches("p-1", WELCOME_BONUS);
            assert.isFalse(summary.offerExpired);
          })
        );
        yield* opened(
          options,
          Effect.gen(function* () {
            const summaries = yield* AccountSummary;
            const expired = yield* summaries.waitFor(
              Account.ref("p-1"),
              { offerExpired: true },
              { timeout: "10 seconds" }
            );
            assert.strictEqual(expired.balance, WELCOME_BONUS);
            const accounts = yield* Account;
            const state = yield* accounts.get(Account.ref("p-1"));
            assert.isTrue(state._tag === "Open" && state.offerExpired);
          })
        );
      })
  );

  it.live("reads a view and follows its live changes in process", () =>
    Effect.gen(function* () {
      const options = yield* tempPaths;
      yield* opened(
        options,
        Effect.gen(function* () {
          const accounts = yield* Account;
          const summaries = yield* AccountSummary;
          yield* openWithBonus("v-1");
          const watching = yield* summaries.watch(Account.ref("v-1")).pipe(
            Stream.map((state) => Option.getOrUndefined(state)?.balance),
            Stream.takeUntil((balance) => balance === WELCOME_BONUS + 7),
            Stream.runCollect,
            Effect.forkScoped
          );
          yield* accounts.send(
            new DepositMoney({ accountId: "v-1", amount: 3 })
          );
          yield* accounts.send(
            new DepositMoney({ accountId: "v-1", amount: 4 })
          );
          const seen = yield* Fiber.join(watching);
          assert.strictEqual(seen.at(-1), WELCOME_BONUS + 7);
          const read = yield* summaries.get(Account.ref("v-1"));
          assert.deepStrictEqual(
            Option.map(read, (state) => state.balance),
            Option.some(WELCOME_BONUS + 7)
          );
        })
      );
    })
  );

  it.live(
    "pushes a view's changes to a live read over HTTP and WebSocket",
    () =>
      Effect.gen(function* () {
        const options = yield* tempPaths;
        yield* opened(
          options,
          Effect.gen(function* () {
            const accounts = yield* Account;
            yield* openWithBonus("w-1");
            const api = yield* BankApi;
            yield* HttpServer.serveEffect()(api.fetch);
            const url = yield* HttpServer.addressFormattedWith(Effect.succeed);
            const client = yield* BankApi.clientWebSocket(url);
            const watching = yield* client.AccountSummary.watch("w-1").pipe(
              Stream.map((frame) => frame.state?.balance),
              Stream.takeUntil((balance) => balance === WELCOME_BONUS + 5),
              Stream.runCollect,
              Effect.forkScoped
            );
            yield* client.AccountSummary.get("w-1");
            yield* accounts.send(
              new DepositMoney({ accountId: "w-1", amount: 5 })
            );
            const seen = yield* Fiber.join(watching).pipe(
              Effect.timeout("10 seconds")
            );
            assert.strictEqual(seen[0], WELCOME_BONUS);
            assert.strictEqual(seen.at(-1), WELCOME_BONUS + 5);
          }).pipe(
            Effect.provide(
              Layer.mergeAll(
                NodeHttpServer.layer(createServer, {
                  port: 0,
                  host: "127.0.0.1",
                }),
                FetchHttpClient.layer,
                NodeSocket.layerWebSocketConstructor
              )
            )
          )
        );
      })
  );

  it.live(
    "resumes a saga's activity, deferred and durable clock across reopen",
    () =>
      Effect.gen(function* () {
        const options = yield* tempPaths;
        yield* opened(
          options,
          Effect.gen(function* () {
            const accounts = yield* Account;
            const payouts = yield* Payout;
            yield* openWithBonus("s-from");
            yield* openWithBonus("s-to");
            yield* accounts.send(
              new DepositMoney({ accountId: "s-from", amount: 100 })
            );
            yield* payouts.start("pay-1", {
              from: "s-from",
              to: "s-to",
              amount: 30,
            });
            yield* balanceReaches("s-from", WELCOME_BONUS + 70);
            const status = yield* payouts.get("pay-1").status;
            assert.strictEqual(status._tag, "Running");
          })
        );
        yield* opened(
          options,
          Effect.gen(function* () {
            const payouts = yield* Payout;
            yield* payouts.get("pay-1").signal(Approval, "approved");
            yield* Effect.sleep("300 millis");
            assert.strictEqual(yield* balanceOf("s-to"), WELCOME_BONUS);
          })
        );
        yield* opened(
          options,
          Effect.gen(function* () {
            const payouts = yield* Payout;
            const result = yield* payouts
              .get("pay-1")
              .result.pipe(Effect.timeout("20 seconds"));
            assert.deepStrictEqual(result, { outcome: "paid" });
            const accounts = yield* Account;
            yield* accounts.send(
              new WithdrawMoney({ accountId: "s-from", amount: 30 }),
              { commandId: "Bank/Payout/pay-1/hold/1" }
            );
            assert.strictEqual(yield* balanceOf("s-from"), WELCOME_BONUS + 70);
            assert.strictEqual(yield* balanceOf("s-to"), WELCOME_BONUS + 30);
          })
        );
      }),
    testLimit(60_000)
  );
});

import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

import * as Domain from "@alchemy.run/domain";
import { className } from "@alchemy.run/domain/DurableObjects";
import type { HostedModel, Subscription } from "@alchemy.run/domain/Platform";
import { NodeHttpServer, NodeSocket } from "@effect/platform-node";
import { SqliteClient } from "@effect/sql-sqlite-node";
import { assert, describe, it } from "@effect/vitest";
import { Callbacks } from "alchemy/Callback";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { callOnce, ObjectState, objectName } from "alchemy/Workers/ObjectHost";
import type { Namespace, ObjectImpl } from "alchemy/Workers/ObjectHost";
import {
  Cause,
  Clock,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Latch,
  Layer,
  Option,
  Predicate,
  Queue,
  Schema,
  Scope,
  Stream,
} from "effect";
import { FetchHttpClient, HttpClient, HttpServer } from "effect/http";
import { Reactivity } from "effect/reactivity";
import { Statement } from "effect/sql";
import { Activity, DurableClock, DurableDeferred } from "effect/workflow";

import * as DomainSqlite from "../src/DomainSqlite.ts";
import { makeObjectHost } from "../src/SqliteObjectHost.ts";
import {
  countUndrainedObjects,
  InAlarmPass,
  makeAlarms,
  makeCallbackStorage,
  makeObjectStorage,
  migrate,
  prefixUpperBound,
} from "../src/SqliteObjectStorage.ts";
import type { Alarms } from "../src/SqliteObjectStorage.ts";
import { unreadViewsOf } from "../src/ViewHistory.ts";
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

class RebuiltSummary extends Domain.View("AccountSummary", {
  ...AccountSummary.definition,
  version: 1,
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

class OwnerIndex extends Domain.View("OwnerIndex", {
  from: [Account],
  key: Account,
  state: Schema.Struct({ owner: Schema.String }),
  initial: { owner: "" },
  evolve: { AccountOpened: (_, event) => ({ owner: event.owner }) },
}) {}

class OwnerPage extends Domain.View("OwnerPage", {
  from: [OwnerIndex],
  key: Account,
  state: Schema.Struct({ opened: Schema.Int }),
  initial: { opened: 0 },
  evolve: { AccountOpened: ({ opened }) => ({ opened: opened + 1 }) },
}) {}

class RebuiltBank extends Domain.Model("Bank", {
  aggregates: [Account],
  decisions: [Transfer],
  views: [RebuiltSummary],
  policies: [WelcomeOffer],
  sagas: [Payout],
}) {}

class ChainedBank extends Domain.Model("ChainedBank", {
  aggregates: [Account],
  views: [AccountSummary, OwnerIndex, OwnerPage],
}) {}

const BankHandlers = Layer.mergeAll(WelcomeOfferLive, PayoutLive);

class OpenAudit extends Domain.Policy("OpenAudit", {
  from: Account,
  on: [MoneyDeposited],
}) {}

const OpenAuditLive = OpenAudit.toLayer(
  Effect.gen(function* () {
    const accounts = yield* Account;
    return Effect.fn(function* ({ source }) {
      yield* accounts
        .send(
          new OpenAccount({
            accountId: `audit-${source.id}`,
            owner: source.id,
          }),
          { commandId: `audit:${source.id}` }
        )
        .pipe(Effect.ignore);
    });
  })
);

class Teller extends Domain.Model("Teller", {
  aggregates: [Account],
  views: [AccountSummary],
  policies: [OpenAudit],
}) {}

const DOMAIN_OUTBOX_DRAIN_JOB = "cb:domain%3Aoutbox:drain";

const holdDomainOutboxDrainRemoval = (accountId: string) =>
  Effect.gen(function* () {
    const reached = yield* Latch.make(false);
    const resume = yield* Latch.make(false);
    let held = false;
    const transformer: Statement.Transformer = (statement) => {
      if (held) {
        return Effect.succeed(statement);
      }
      const [text, params] = statement.compile();
      const removesDrain =
        text.trimStart().startsWith("DELETE") &&
        params.includes(DOMAIN_OUTBOX_DRAIN_JOB) &&
        params.some(
          (param) =>
            Predicate.isString(param) && param.endsWith(`/${accountId}`)
        );
      if (!removesDrain) {
        return Effect.succeed(statement);
      }
      held = true;
      return reached.open.pipe(
        Effect.andThen(resume.await),
        Effect.as(statement)
      );
    };
    return { reached, resume, transformer };
  });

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

const RELAY_JOB = "drain";
const REFUSED = "refused";
const HOUR = 3_600_000;

const relayJobKey = (id: string) => `cb:relay:${id}`;
const RELAY_JOB_KEY = relayJobKey(RELAY_JOB);

type StatementMatch = (text: string, params: ReadonlyArray<unknown>) => boolean;

const startsWith = (text: string, verb: string) =>
  text.trimStart().toUpperCase().startsWith(verb);

const removesRelayJob: StatementMatch = (text, params) =>
  startsWith(text, "DELETE") &&
  text.includes("alchemy_domain_objects") &&
  params.includes(RELAY_JOB_KEY);

const writesRelayJob: StatementMatch = (text, params) =>
  (startsWith(text, "INSERT") || startsWith(text, "UPDATE")) &&
  text.includes("alchemy_domain_objects") &&
  params.includes(RELAY_JOB_KEY);

const readsJob =
  (key: string): StatementMatch =>
  (text, params) =>
    startsWith(text, "SELECT") &&
    text.includes("alchemy_domain_objects") &&
    params.includes(key);

const listsJobs: StatementMatch = (text, params) =>
  startsWith(text, "SELECT") &&
  text.includes("alchemy_domain_objects") &&
  params.includes("cb:");

interface PassPause {
  readonly reached: Latch.Latch;
  readonly resume: Latch.Latch;
}

const pausePass = <Name extends string>(
  matches: Readonly<Record<Name, StatementMatch>>
) =>
  Effect.gen(function* () {
    const pending = new Map<
      string,
      { readonly match: StatementMatch; readonly pause: PassPause }
    >();
    for (const [name, match] of Object.entries<StatementMatch>(matches)) {
      pending.set(name, {
        match,
        pause: {
          reached: yield* Latch.make(false),
          resume: yield* Latch.make(false),
        },
      });
    }
    const pauses = new Map(
      [...pending].map(([name, { pause }]) => [name, pause] as const)
    );
    let pass: Fiber.Fiber<unknown, unknown> | undefined;
    let crashed = false;
    const handlerReturned = Effect.withFiber((fiber) =>
      Effect.sync(() => {
        pass ??= fiber;
      })
    );
    const transformer: Statement.Transformer = (statement, _sql, fiber) => {
      if (crashed) {
        return Effect.never;
      }
      if (fiber !== pass) {
        return Effect.succeed(statement);
      }
      const [text, params] = statement.compile();
      for (const [name, { match, pause }] of pending) {
        if (match(text, params)) {
          pending.delete(name);
          return pause.reached.open.pipe(
            Effect.andThen(pause.resume.await),
            Effect.as(statement)
          );
        }
      }
      return Effect.succeed(statement);
    };
    const at = (name: Name) => {
      const pause = pauses.get(name);
      return pause === undefined
        ? Effect.die(new Error(`no pause named ${name}`))
        : Effect.as(pause.reached.await, pause);
    };
    const crash = Effect.suspend(() => {
      crashed = true;
      return pass === undefined ? Effect.void : Fiber.interrupt(pass);
    });
    return { at, crash, handlerReturned, transformer };
  });

const relay = (
  delivered: Queue.Queue<string>,
  handlerReturned: Effect.Effect<void>
): ObjectImpl =>
  Effect.gen(function* () {
    const state = yield* ObjectState;
    const { storage } = state;
    const callbacks = yield* Callbacks;
    const relayed = yield* callbacks.make("relay", (payload: string) =>
      Effect.gen(function* () {
        for (const [key, row] of yield* storage.list<string>({
          prefix: "row:",
        })) {
          yield* Queue.offer(delivered, row);
          yield* storage.delete(key);
        }
        if (payload !== RELAY_JOB) {
          yield* Queue.offer(delivered, payload);
        }
      }).pipe(
        Effect.andThen(
          payload === REFUSED
            ? Effect.die(new Error("the relay refuses this payload"))
            : Effect.void
        ),
        Effect.ensuring(handlerReturned)
      )
    );
    const sweeper = yield* callbacks.make("sweep", (id: string) =>
      Effect.gen(function* () {
        const scope = yield* Scope.Scope;
        const runtime = yield* RuntimeContext;
        yield* Scope.addFinalizer(
          scope,
          relayed
            .cancel(id)
            .pipe(
              Effect.provideService(RuntimeContext, runtime),
              Effect.orDie,
              Effect.andThen(Queue.offer(delivered, `swept ${id}`))
            )
        );
      })
    );
    return {
      stage: (row: string) =>
        state
          .exclusive(
            storage.transaction(
              Effect.gen(function* () {
                yield* storage.put(`row:${row}`, row);
                yield* relayed.schedule(RELAY_JOB, {
                  after: 0,
                  payload: RELAY_JOB,
                });
              })
            )
          )
          .pipe(Effect.orDie),
      schedule: (id: string, payload: string, at: number) =>
        state
          .exclusive(relayed.schedule(id, { at, payload }))
          .pipe(Effect.orDie),
      recur: (payload: string) =>
        state
          .exclusive(
            relayed.schedule(RELAY_JOB, { cron: "* * * * * *", payload })
          )
          .pipe(Effect.orDie),
      soon: (id: string, payload: string) =>
        state
          .exclusive(relayed.schedule(id, { after: 0, payload }))
          .pipe(Effect.orDie),
      cancel: (id: string) =>
        state.exclusive(relayed.cancel(id)).pipe(Effect.orDie),
      sweep: (id: string, at: number) =>
        state
          .exclusive(sweeper.schedule(id, { at, payload: id }))
          .pipe(Effect.orDie),
      status: (id: string) => relayed.getStatus(id).pipe(Effect.orDie),
      pending: () => relayed.getStatus(RELAY_JOB).pipe(Effect.orDie),
    };
  });

const RELAY_KEY = "r-1";
const relayObject = objectName(
  className(probeModel.modelName, "Relay"),
  RELAY_KEY
);

const relayHost = <Name extends string = never>(
  matches: Readonly<Record<Name, StatementMatch>>,
  watch: (alarms: Alarms) => Alarms = (alarms) => alarms
) => Effect.flatMap(memorySql, (sql) => relayHostOn(sql, matches, watch));

const relayHostOn = <Name extends string = never>(
  sql: Parameters<typeof makeAlarms>[0],
  matches: Readonly<Record<Name, StatementMatch>>,
  watch: (alarms: Alarms) => Alarms = (alarms) => alarms
) =>
  Effect.gen(function* () {
    const pauses = yield* pausePass(matches);
    const delivered = yield* Queue.unbounded<string>();
    const { host, started } = yield* makeObjectHost(
      sql,
      watch(makeAlarms(sql))
    ).pipe(
      Effect.provideService(Statement.CurrentTransformer, pauses.transformer)
    );
    const relays = yield* host.declare(
      probeModel,
      "Relay",
      relay(delivered, pauses.handlerReturned)
    );
    const call = (method: string, ...args: ReadonlyArray<unknown>) =>
      callObject(relays, RELAY_KEY, method, ...args);
    return {
      at: pauses.at,
      crash: pauses.crash,
      call,
      delivered,
      started,
    };
  });

const fileSql = (filename: string) =>
  Effect.gen(function* () {
    const sql = yield* SqliteClient.make({ filename });
    yield* migrate(sql);
    return sql;
  }).pipe(Effect.orDie);

const outsidePass = <A>(effect: Effect.Effect<A>) =>
  Effect.provideService(effect, InAlarmPass, false);

const storeTokenlessJob = (
  sql: Parameters<typeof makeAlarms>[0],
  payload: string,
  scheduledAt: number,
  extra: Readonly<Record<string, unknown>> = {}
) =>
  makeObjectStorage(sql, relayObject).put(RELAY_JOB_KEY, {
    scheduledAt,
    due: scheduledAt,
    payload,
    attempts: 0,
    ...extra,
  });

const relayAlarm = (sql: Parameters<typeof makeAlarms>[0]) =>
  makeAlarms(sql).get(relayObject, false);

const relayJobStored = (sql: Parameters<typeof makeAlarms>[0]) =>
  Effect.map(
    makeObjectStorage(sql, relayObject).get(RELAY_JOB_KEY),
    (job) => job !== undefined
  );

const crashMidPass = (
  filename: string,
  match: StatementMatch,
  whilePaused: (
    sql: Parameters<typeof makeAlarms>[0],
    call: (
      method: string,
      ...args: ReadonlyArray<unknown>
    ) => Effect.Effect<unknown>
  ) => Effect.Effect<void>
) =>
  Effect.gen(function* () {
    const lifetime = yield* Scope.make();
    const sql = yield* fileSql(filename).pipe(Scope.provide(lifetime));
    const before = yield* relayHostOn(sql, { crash: match }).pipe(
      Scope.provide(lifetime)
    );
    yield* before.started;
    const now = yield* Clock.currentTimeMillis;
    yield* before.call("schedule", RELAY_JOB, "boot", now);
    assert.strictEqual(yield* Queue.take(before.delivered), "boot");
    yield* before.at("crash");
    yield* whilePaused(sql, before.call);
    yield* before.crash;
    yield* Scope.close(lifetime, Exit.void);
    return now;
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

  it.live(
    "counts objects holding staged domain outbox, inbox or projection rows with no drain job",
    () =>
      Effect.gen(function* () {
        const sql = yield* memorySql;
        const put = (object: string, entries: Record<string, unknown>) =>
          makeObjectStorage(sql, object).put(entries);
        yield* put("Probe/outbox-stranded", {
          "outbox:000000000001": {},
          "outbox:000000000002": {},
        });
        yield* put("Probe/outbox-draining", {
          "outbox:000000000001": {},
          "cb:domain%3Aoutbox:drain": { due: 1, token: "t" },
        });
        yield* put("Probe/inbox-stranded", { "inbox:000000000001": {} });
        yield* put("Probe/inbox-draining-elsewhere", {
          "inbox:000000000001": {},
          "cb:domain%3Aoutbox:drain": { due: 1, token: "t" },
        });
        yield* put("Probe/projection-stranded", {
          meta: { key: "k", accepted: 2, processed: 1 },
        });
        yield* put("Probe/projection-draining", {
          meta: { key: "k", accepted: 2, processed: 1 },
          "cb:domain%3Aprojection:drain": { due: 1, token: "t" },
        });
        yield* put("Probe/projection-caught-up", {
          meta: { key: "k", accepted: 2, processed: 2 },
        });
        yield* put("Probe/aggregate", {
          meta: { state: {}, version: 3 },
          "outbox-seq": 4,
          "outbox-progress": 5,
        });
        assert.strictEqual(yield* countUndrainedObjects(sql), 4);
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

describe("SQLite alarm pass", () => {
  it.live(
    "keeps a job scheduled between its pass reading it and removing it",
    () =>
      Effect.gen(function* () {
        const relays = yield* relayHost({
          removal: removesRelayJob,
          listing: listsJobs,
        });
        yield* relays.started;
        yield* relays.call("stage", "a");
        assert.strictEqual(yield* Queue.take(relays.delivered), "a");
        const removal = yield* relays.at("removal");
        yield* relays.call("stage", "b");
        const staged = yield* relays.call("pending");
        assert.isDefined(staged);
        yield* removal.resume.open;
        const listing = yield* relays.at("listing");
        assert.deepStrictEqual(yield* relays.call("pending"), staged);
        yield* listing.resume.open;
        assert.strictEqual(yield* Queue.take(relays.delivered), "b");
      }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );

  it.live(
    "keeps a job scheduled while its failed run was being set to retry",
    () =>
      Effect.gen(function* () {
        const relays = yield* relayHost({
          retry: writesRelayJob,
          listing: listsJobs,
        });
        yield* relays.started;
        const now = yield* Clock.currentTimeMillis;
        yield* relays.call("schedule", RELAY_JOB, REFUSED, now - 20);
        assert.strictEqual(yield* Queue.take(relays.delivered), REFUSED);
        const retry = yield* relays.at("retry");
        yield* relays.call("schedule", RELAY_JOB, "b", now - 10);
        yield* retry.resume.open;
        const listing = yield* relays.at("listing");
        assert.deepStrictEqual(yield* relays.call("pending"), {
          scheduledAt: now - 10,
          progress: undefined,
        });
        yield* listing.resume.open;
        assert.strictEqual(yield* Queue.take(relays.delivered), "b");
      }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );

  it.live(
    "keeps a job scheduled while its recurring run was moving to the next",
    () =>
      Effect.gen(function* () {
        const relays = yield* relayHost({
          recurrence: writesRelayJob,
          listing: listsJobs,
        });
        yield* relays.started;
        yield* relays.call("recur", "tick");
        assert.strictEqual(yield* Queue.take(relays.delivered), "tick");
        const recurrence = yield* relays.at("recurrence");
        const now = yield* Clock.currentTimeMillis;
        yield* relays.call("schedule", RELAY_JOB, "once", now);
        yield* recurrence.resume.open;
        const listing = yield* relays.at("listing");
        assert.deepStrictEqual(yield* relays.call("pending"), {
          scheduledAt: now,
          progress: undefined,
        });
        yield* listing.resume.open;
        assert.strictEqual(yield* Queue.take(relays.delivered), "once");
      }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );

  it.live(
    "keeps the earlier alarm a job set while its pass was arming a later one",
    () =>
      Effect.gen(function* () {
        const settled = yield* Deferred.make<number | null>();
        let watching = false;
        const relays = yield* relayHost(
          {
            arming: (text, params) =>
              startsWith(text, "INSERT") &&
              text.includes("alchemy_object_alarms") &&
              params.includes(relayObject),
          },
          (alarms) => ({
            ...alarms,
            soonest: (classes, excluded) =>
              Effect.gen(function* () {
                if (watching && !excluded.includes(relayObject)) {
                  watching = false;
                  yield* Deferred.succeed(
                    settled,
                    yield* alarms.get(relayObject, false)
                  );
                }
                return yield* alarms.soonest(classes, excluded);
              }),
          })
        );
        yield* relays.started;
        const now = yield* Clock.currentTimeMillis;
        yield* relays.call("schedule", "later", "later", now + HOUR);
        yield* relays.call("stage", "a");
        assert.strictEqual(yield* Queue.take(relays.delivered), "a");
        const arming = yield* relays.at("arming");
        yield* relays.call("stage", "b");
        const staged = yield* relays.call("pending");
        assert.isTrue(
          Predicate.hasProperty(staged, "scheduledAt") &&
            Predicate.isNumber(staged.scheduledAt)
        );
        watching = true;
        yield* arming.resume.open;
        const due = yield* Deferred.await(settled);
        assert.isTrue(
          due !== null &&
            Predicate.hasProperty(staged, "scheduledAt") &&
            Predicate.isNumber(staged.scheduledAt) &&
            due <= staged.scheduledAt
        );
        assert.strictEqual(yield* Queue.take(relays.delivered), "b");
      }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );

  it.live(
    "keeps a job cancelled and scheduled again between its alarm pass reading it and removing it",
    () =>
      Effect.gen(function* () {
        const sql = yield* memorySql;
        const storage = makeObjectStorage(sql, relayObject);
        const jobs = makeCallbackStorage(sql, storage, relayObject);
        yield* storage.put(RELAY_JOB_KEY, { due: 1, token: "read" });
        yield* jobs.alarmPass(
          Effect.gen(function* () {
            yield* jobs.storage.get(RELAY_JOB_KEY);
            yield* outsidePass(jobs.storage.delete(RELAY_JOB_KEY));
            yield* outsidePass(
              jobs.storage.put(RELAY_JOB_KEY, { due: 2, token: "again" })
            );
            assert.isFalse(yield* jobs.storage.delete(RELAY_JOB_KEY));
          })
        );
        assert.deepStrictEqual(yield* storage.get(RELAY_JOB_KEY), {
          due: 2,
          token: "again",
        });
      }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );

  it.live(
    "moves a job its alarm pass read to its next run even when the written job carries a new token",
    () =>
      Effect.gen(function* () {
        const sql = yield* memorySql;
        const storage = makeObjectStorage(sql, relayObject);
        const jobs = makeCallbackStorage(sql, storage, relayObject);
        yield* storage.put(RELAY_JOB_KEY, { due: 1, token: "read" });
        yield* jobs.alarmPass(
          Effect.gen(function* () {
            yield* jobs.storage.get(RELAY_JOB_KEY);
            yield* jobs.storage.put(RELAY_JOB_KEY, { due: 2, token: "minted" });
          })
        );
        assert.deepStrictEqual(yield* storage.get(RELAY_JOB_KEY), {
          due: 2,
          token: "minted",
        });
      }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );

  it.live(
    "removes in an alarm pass no job read by an earlier pass or before the pass listed its jobs",
    () =>
      Effect.gen(function* () {
        const sql = yield* memorySql;
        const storage = makeObjectStorage(sql, relayObject);
        const jobs = makeCallbackStorage(sql, storage, relayObject);
        yield* storage.put(RELAY_JOB_KEY, { due: 1, token: "read" });
        yield* jobs.alarmPass(jobs.storage.get(RELAY_JOB_KEY));
        assert.isFalse(
          yield* jobs.alarmPass(jobs.storage.delete(RELAY_JOB_KEY))
        );
        yield* jobs.alarmPass(
          Effect.gen(function* () {
            yield* jobs.storage.get(RELAY_JOB_KEY);
            yield* jobs.storage.list({ prefix: "cb:" });
            assert.isFalse(yield* jobs.storage.delete(RELAY_JOB_KEY));
          })
        );
        assert.isTrue(
          yield* jobs.alarmPass(
            Effect.andThen(
              jobs.storage.get(RELAY_JOB_KEY),
              jobs.storage.delete(RELAY_JOB_KEY)
            )
          )
        );
      }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );

  it.live(
    "keeps a job cancelled and scheduled again while its pass was removing the run it read without a token",
    () =>
      Effect.gen(function* () {
        const sql = yield* memorySql;
        const now = yield* Clock.currentTimeMillis;
        yield* storeTokenlessJob(sql, "tokenless", now - 20);
        const relays = yield* relayHostOn(sql, {
          removal: removesRelayJob,
          listing: listsJobs,
        });
        yield* relays.started;
        assert.strictEqual(yield* Queue.take(relays.delivered), "tokenless");
        const removal = yield* relays.at("removal");
        yield* relays.call("cancel", RELAY_JOB);
        yield* relays.call("schedule", RELAY_JOB, "again", now - 10);
        yield* removal.resume.open;
        const listing = yield* relays.at("listing");
        assert.deepStrictEqual(yield* relays.call("pending"), {
          scheduledAt: now - 10,
          progress: undefined,
        });
        yield* listing.resume.open;
        assert.strictEqual(yield* Queue.take(relays.delivered), "again");
      }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );

  it.live(
    "keeps a job cancelled and scheduled again while its pass was setting the failed run it read without a token to retry",
    () =>
      Effect.gen(function* () {
        const sql = yield* memorySql;
        const now = yield* Clock.currentTimeMillis;
        yield* storeTokenlessJob(sql, REFUSED, now - 20);
        const relays = yield* relayHostOn(sql, {
          retry: writesRelayJob,
          listing: listsJobs,
        });
        yield* relays.started;
        assert.strictEqual(yield* Queue.take(relays.delivered), REFUSED);
        const retry = yield* relays.at("retry");
        yield* relays.call("cancel", RELAY_JOB);
        yield* relays.call("schedule", RELAY_JOB, "again", now - 10);
        yield* retry.resume.open;
        const listing = yield* relays.at("listing");
        assert.deepStrictEqual(yield* relays.call("pending"), {
          scheduledAt: now - 10,
          progress: undefined,
        });
        yield* listing.resume.open;
        assert.strictEqual(yield* Queue.take(relays.delivered), "again");
      }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );

  it.live(
    "keeps a job cancelled and scheduled again while its pass was moving the recurring run it read without a token to the next",
    () =>
      Effect.gen(function* () {
        const sql = yield* memorySql;
        const now = yield* Clock.currentTimeMillis;
        yield* storeTokenlessJob(sql, "tick", now - 20, {
          recurrence: { cron: "* * * * * *" },
        });
        const relays = yield* relayHostOn(sql, {
          recurrence: writesRelayJob,
          listing: listsJobs,
        });
        yield* relays.started;
        assert.strictEqual(yield* Queue.take(relays.delivered), "tick");
        const recurrence = yield* relays.at("recurrence");
        yield* relays.call("cancel", RELAY_JOB);
        yield* relays.call("schedule", RELAY_JOB, "once", now - 10);
        yield* recurrence.resume.open;
        const listing = yield* relays.at("listing");
        assert.deepStrictEqual(yield* relays.call("pending"), {
          scheduledAt: now - 10,
          progress: undefined,
        });
        yield* listing.resume.open;
        assert.strictEqual(yield* Queue.take(relays.delivered), "once");
      }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );

  it.live(
    "removes each due job of a pass by its own read when one is scheduled again before the pass reads it",
    () =>
      Effect.gen(function* () {
        const relays = yield* relayHost({
          read: readsJob(relayJobKey("second")),
          listing: listsJobs,
        });
        const now = yield* Clock.currentTimeMillis;
        for (const id of ["first", "second", "third"]) {
          yield* relays.call("schedule", id, id, now - 20);
        }
        yield* relays.started;
        assert.strictEqual(yield* Queue.take(relays.delivered), "first");
        assert.strictEqual(yield* Queue.take(relays.delivered), "second");
        const read = yield* relays.at("read");
        yield* relays.call("schedule", "second", "second again", now - 10);
        yield* read.resume.open;
        assert.strictEqual(yield* Queue.take(relays.delivered), "third");
        const listing = yield* relays.at("listing");
        assert.isUndefined(yield* relays.call("status", "first"));
        assert.isUndefined(yield* relays.call("status", "third"));
        assert.deepStrictEqual(yield* relays.call("status", "second"), {
          scheduledAt: now - 10,
          progress: undefined,
        });
        yield* listing.resume.open;
        assert.strictEqual(yield* Queue.take(relays.delivered), "second again");
      }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );

  it.effect(
    "keeps an alarm due at time zero that a command set while its object's pass ran",
    () =>
      Effect.gen(function* () {
        assert.strictEqual(yield* Clock.currentTimeMillis, 0);
        const settled = yield* Deferred.make<number | null>();
        const relays = yield* relayHost(
          { removal: removesRelayJob },
          (alarms) => ({
            ...alarms,
            finishFiring: (object) =>
              Effect.gen(function* () {
                yield* alarms.finishFiring(object);
                yield* Deferred.succeed(
                  settled,
                  yield* alarms.get(object, false)
                );
              }),
          })
        );
        yield* relays.started;
        yield* relays.call("stage", "a");
        assert.strictEqual(yield* Queue.take(relays.delivered), "a");
        const removal = yield* relays.at("removal");
        yield* relays.call("soon", "b", "b");
        yield* removal.resume.open;
        assert.strictEqual(yield* Deferred.await(settled), 0);
        assert.strictEqual(yield* Queue.take(relays.delivered), "b");
      }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );

  it.live(
    "cancels a job from a finalizer a handler added to its own scope",
    () =>
      Effect.gen(function* () {
        const relays = yield* relayHost({});
        yield* relays.started;
        const now = yield* Clock.currentTimeMillis;
        yield* relays.call("schedule", "later", "later", now + HOUR);
        yield* relays.call("sweep", "later", now);
        assert.strictEqual(yield* Queue.take(relays.delivered), "swept later");
        assert.isUndefined(yield* relays.call("status", "later"));
      }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );

  it.live("retries a failed run that nothing scheduled again", () =>
    Effect.gen(function* () {
      const relays = yield* relayHost({});
      yield* relays.started;
      const now = yield* Clock.currentTimeMillis;
      yield* relays.call("schedule", RELAY_JOB, REFUSED, now);
      assert.strictEqual(yield* Queue.take(relays.delivered), REFUSED);
      assert.strictEqual(yield* Queue.take(relays.delivered), REFUSED);
      assert.deepStrictEqual(yield* relays.call("pending"), {
        scheduledAt: now,
        progress: undefined,
      });
    }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );

  it.live(
    "fires at boot a job a crash cut off mid-pass even when a command first schedules a later one",
    () =>
      Effect.gen(function* () {
        const { domainPath } = yield* tempPaths;
        const now = yield* crashMidPass(
          domainPath,
          removesRelayJob,
          () => Effect.void
        );
        const sql = yield* fileSql(domainPath);
        assert.isTrue(yield* relayJobStored(sql));
        const after = yield* relayHostOn(sql, {});
        yield* after.call("schedule", "later", "later", now + HOUR);
        const due = yield* relayAlarm(sql);
        assert.isTrue(due !== null && due <= now);
        yield* after.started;
        assert.strictEqual(yield* Queue.take(after.delivered), "boot");
      }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );

  it.live(
    "fires at boot a job a crash cut off mid-pass after a command moved its alarm later",
    () =>
      Effect.gen(function* () {
        const { domainPath } = yield* tempPaths;
        const later = yield* Effect.map(
          Clock.currentTimeMillis,
          (now) => now + HOUR
        );
        const now = yield* crashMidPass(
          domainPath,
          removesRelayJob,
          (sql, call) =>
            Effect.gen(function* () {
              yield* call("schedule", "later", "later", later);
              assert.strictEqual(yield* relayAlarm(sql), later);
            })
        );
        const sql = yield* fileSql(domainPath);
        assert.isTrue(yield* relayJobStored(sql));
        const after = yield* relayHostOn(sql, {});
        const due = yield* relayAlarm(sql);
        assert.isTrue(due !== null && due <= now);
        yield* after.started;
        assert.strictEqual(yield* Queue.take(after.delivered), "boot");
      }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );

  it.live(
    "leaves no alarm at boot for an object whose pass a crash cut off after its last job",
    () =>
      Effect.gen(function* () {
        const { domainPath } = yield* tempPaths;
        yield* crashMidPass(domainPath, listsJobs, () => Effect.void);
        const sql = yield* fileSql(domainPath);
        assert.isFalse(yield* relayJobStored(sql));
        assert.isNotNull(yield* relayAlarm(sql));
        yield* relayHostOn(sql, {});
        assert.isNull(yield* relayAlarm(sql));
      }).pipe(Effect.scoped, Effect.provide(Reactivity.layer))
  );
});

const storedRows = (domainPath: string) =>
  Effect.gen(function* () {
    const sql = yield* SqliteClient.make({ filename: domainPath });
    const rows = yield* sql<{ readonly row: string; readonly n: number }>`
      SELECT substr(object, 1, instr(object, '/') - 1) || ' ' ||
        substr(key, 1, instr(key, ':') - 1) AS row, count(*) AS n
      FROM alchemy_domain_objects
      WHERE object LIKE '%/v-1' AND (key LIKE 'entry:%' OR key LIKE 'in:%' OR key LIKE 'event:%')
      GROUP BY row ORDER BY row`;
    return Object.fromEntries(rows.map(({ row, n }) => [row, n]));
  }).pipe(Effect.scoped, Effect.provide(Reactivity.layer));

describe("view history", () => {
  it("counts a view as unread only when nothing else in the model reads it", () => {
    assert.deepStrictEqual(unreadViewsOf(Bank), ["Bank.AccountSummaryView"]);
    assert.deepStrictEqual(unreadViewsOf(ChainedBank), [
      "ChainedBank.AccountSummaryView",
      "ChainedBank.OwnerPageView",
    ]);
  });

  it.live(
    "drops an unread view's history past its window, and the view still reads, follows and rebuilds",
    () =>
      Effect.gen(function* () {
        const paths = yield* tempPaths;
        yield* opened(paths, openWithBonus("v-1"));
        const before = yield* storedRows(paths.domainPath);
        const options = {
          ...paths,
          unreadViews: unreadViewsOf(Bank),
          viewHistory: 0,
        };
        yield* opened(options, Effect.sleep("200 millis"));
        const swept = yield* storedRows(paths.domainPath);
        const balances = yield* opened(
          options,
          Effect.gen(function* () {
            const accounts = yield* Account;
            const summaries = yield* AccountSummary;
            const read = yield* summaries.get(Account.ref("v-1"));
            yield* accounts.send(
              new DepositMoney({ accountId: "v-1", amount: 5 })
            );
            const followed = yield* balanceReaches("v-1", WELCOME_BONUS + 5);
            return [
              Option.getOrUndefined(read)?.balance,
              followed.balance,
              followed.owner,
            ];
          })
        );
        const rebuilt = yield* Effect.scoped(
          Effect.gen(function* () {
            const context = yield* Layer.build(
              RebuiltBank.layer(BankHandlers).pipe(
                Layer.provide(DomainSqlite.layer(options))
              )
            );
            const summaries = Context.get(context, RebuiltSummary);
            return yield* summaries.waitFor(
              Account.ref("v-1"),
              { balance: { equals: WELCOME_BONUS + 5 } },
              { timeout: "10 seconds" }
            );
          })
        );
        assert.deepStrictEqual(before, {
          "Bank.AccountAggregate event": 2,
          "Bank.AccountSummaryView entry": 2,
          "Bank.AccountSummaryView in": 2,
        });
        assert.deepStrictEqual(swept, { "Bank.AccountAggregate event": 2 });
        assert.deepStrictEqual(balances, [
          WELCOME_BONUS,
          WELCOME_BONUS + 5,
          "v-1",
        ]);
        assert.strictEqual(rebuilt.owner, "v-1");
      })
  );

  it.live("keeps view history inside its window", () =>
    Effect.gen(function* () {
      const paths = yield* tempPaths;
      yield* opened(paths, openWithBonus("v-1"));
      const before = yield* storedRows(paths.domainPath);
      yield* opened(
        { ...paths, unreadViews: unreadViewsOf(Bank) },
        Effect.sleep("200 millis")
      );
      assert.deepStrictEqual(yield* storedRows(paths.domainPath), before);
    })
  );
});

describe("SQLite domain host", () => {
  it.live(
    "delivers an event committed while its domain outbox drain was being removed to the view and the policy",
    () =>
      Effect.gen(function* () {
        const options = yield* tempPaths;
        const hold = yield* holdDomainOutboxDrainRemoval("race-1");
        const teller = Teller.layer(OpenAuditLive).pipe(
          Layer.provide(
            DomainSqlite.layer(options).pipe(
              Layer.provide(
                Layer.succeed(Statement.CurrentTransformer, hold.transformer)
              )
            )
          )
        );
        yield* Effect.gen(function* () {
          const accounts = yield* Account;
          const summaries = yield* AccountSummary;
          yield* accounts.send(
            new OpenAccount({ accountId: "race-1", owner: "rae" })
          );
          yield* hold.reached.await;
          yield* accounts.send(
            new DepositMoney({ accountId: "race-1", amount: 5 })
          );
          yield* hold.resume.open;
          yield* summaries.waitFor(
            Account.ref("race-1"),
            { balance: { equals: 5 } },
            { timeout: "10 seconds" }
          );
          yield* summaries.waitFor(
            Account.ref("audit-race-1"),
            { owner: { equals: "race-1" } },
            { timeout: "10 seconds" }
          );
        }).pipe(Effect.provide(teller), Effect.scoped);
      })
  );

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

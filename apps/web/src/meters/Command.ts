import { ThreadId } from "@cairn/protocol/Ids";
import { Budget, SpendScope } from "@cairn/protocol/Spend";
import { Effect, Layer, Option, Predicate, Schema } from "effect";
import { Command } from "effect/ui";

import { CairnConnection, withBoundary } from "../connection/Connection.ts";
import { failureMessage } from "../connection/Failure.ts";
import { Message } from "./Message.ts";
import { BudgetTarget } from "./Model.ts";

const ALL = SpendScope.members[3].make({});

export class FetchSpend extends Command.Service<FetchSpend>()(
  "cairn/meters/FetchSpend",
  { args: { epoch: Schema.Int }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ epoch }) =>
        withBoundary(
          Effect.gen(function* () {
            const client = yield* connection.get;

            return yield* client["spend.get"]({ scope: ALL });
          })
        ).pipe(
          Effect.match({
            onSuccess: (spend) => Message.ReceivedSpend({ epoch, spend }),
            onFailure: (failure) =>
              Message.FailedLoad({
                epoch,
                section: "spend",
                message: failureMessage(
                  failure,
                  "The spend could not be read."
                ),
              }),
          })
        );
    })
  );
}

export class FetchThreadBudget extends Command.Service<FetchThreadBudget>()(
  "cairn/meters/FetchThreadBudget",
  { args: { threadId: ThreadId }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ threadId }) =>
        withBoundary(
          Effect.gen(function* () {
            const client = yield* connection.get;

            return yield* client["budget.get"]({ threadId });
          })
        ).pipe(
          Effect.match({
            onSuccess: ({ budget }) =>
              Message.ReceivedThreadBudget({ threadId, budget }),
            onFailure: (failure) =>
              Message.FailedThreadBudget({
                threadId,
                message: failureMessage(
                  failure,
                  "This thread's budget could not be read."
                ),
              }),
          })
        );
    })
  );
}

export class SaveBudget extends Command.Service<SaveBudget>()(
  "cairn/meters/SaveBudget",
  { args: { target: BudgetTarget, budget: Budget }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ target, budget }) =>
        withBoundary(
          Effect.gen(function* () {
            const client = yield* connection.get;

            if (Predicate.isTagged(target, "Thread")) {
              yield* client["budget.declare"]({
                threadId: target.threadId,
                budget,
              });

              return Option.none();
            }

            return Option.some(
              yield* client["settings.update"]({
                autoSettleDays: Option.none(),
                titleModel: Option.none(),
                bridgeEnabled: Option.none(),
                bridgeGenerationCap: Option.none(),
                defaultBudget: Option.some(budget),
              })
            );
          })
        ).pipe(
          Effect.match({
            onSuccess: (settings) =>
              Message.SavedBudget({ target, budget, settings }),
            onFailure: (failure) =>
              Message.FailedSaveBudget({
                target,
                message: failureMessage(failure, "The budget was not saved."),
              }),
          })
        );
    })
  );
}

export class FetchMetersSettings extends Command.Service<FetchMetersSettings>()(
  "cairn/meters/FetchMetersSettings",
  { args: { epoch: Schema.Int }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ epoch }) =>
        withBoundary(
          Effect.gen(function* () {
            const client = yield* connection.get;

            return yield* client["settings.get"]();
          })
        ).pipe(
          Effect.match({
            onSuccess: (settings) =>
              Message.ReceivedServerSettings({ epoch, settings }),
            onFailure: (failure) =>
              Message.FailedLoad({
                epoch,
                section: "server",
                message: failureMessage(
                  failure,
                  "The settings could not be read."
                ),
              }),
          })
        );
    })
  );
}

export type MetersCommands =
  | FetchSpend
  | FetchThreadBudget
  | SaveBudget
  | FetchMetersSettings;

export const metersCommandLayers: Layer.Layer<
  MetersCommands,
  never,
  CairnConnection
> = Layer.mergeAll(
  FetchSpend.layer,
  FetchThreadBudget.layer,
  SaveBudget.layer,
  FetchMetersSettings.layer
);

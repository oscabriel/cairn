import type {
  Admission,
  Context,
  FacetHost,
  PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import {
  allow,
  ChordError,
  constant,
  deny,
  forbidden,
  until,
} from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import { LiveDoc } from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import {
  SessionHarness,
  SessionSettings,
} from "@earendil-works/pi-roam/v1/worker/harness";

import { SessionDelivery } from "./contract.ts";
import { schedulesPlugin } from "./plugin.ts";

const SERVER: Admission<Record<string, never>> = allow({});

const OTHERS: Admission<never> = deny("schedules: the server only");

const ended = () => forbidden("schedules: this session's work ended");

export const serveDelivery = (host: FacetHost<PiRoamPrincipal>): void => {
  host.serve(
    SessionDelivery,
    (_params, _principal, _admitted, self) => {
      const harness = self.registry(SessionHarness);
      const settings = self.registry(SessionSettings);

      const opened = async (context: Context): Promise<OpenHarness> => {
        const open = await until(harness, (now) => now !== undefined, context);

        if (open === undefined || open.closing) {
          throw new ChordError({
            code: "unavailable",
            message: "schedules: this session's process is stopping",
          });
        }

        return open;
      };

      return {
        prepare: async (_args, ctx) => {
          const open = await opened(ctx);
          await open.ready(ctx);
          const now = await until(settings, (each) => each !== undefined, ctx);

          if (now?.known !== true || now.ended) {
            throw ended();
          }

          const live = await open.durable.snapshot(
            LiveDoc,
            conversationId(now.main),
            ctx
          );

          return { conversation: now.main, working: live?.run !== undefined };
        },
        send: async ({ conversation, text, name, requestId }, ctx) => {
          const open = await opened(ctx);

          await open.submit(
            conversation,
            {
              text,
              requestId,
              author: { kind: "plugin", plugin: schedulesPlugin.name, name },
              whenBusy: "followUp",
            },
            ctx
          );

          return null;
        },
        wasSent: async ({ conversation, requestId }, ctx) => {
          const { durable } = await opened(ctx);

          const found = await durable.commit(
            async (tx) =>
              await tx.submissionByRequest(
                conversationId(conversation),
                requestId
              ),
            ctx
          );

          return found !== undefined;
        },
      };
    },
    {
      admit: (_params, principal) =>
        constant(principal.kind === "server" ? SERVER : OTHERS),
    }
  );
};

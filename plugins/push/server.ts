import type {
  AdmitSelf,
  PersonId,
  PiRoamPrincipal,
  SessionId,
} from "@earendil-works/pi-roam/v1";
import {
  allow,
  BACKGROUND_CONTEXT,
  constant,
  contribute,
  defineFacet,
  deny,
  epochNow,
  forbidden,
  invalid,
  reportError,
} from "@earendil-works/pi-roam/v1";
import {
  callerKey,
  Http,
  PersonsRemoved,
  ServerRuntime,
  SessionAccess,
} from "@earendil-works/pi-roam/v1/server";

import type { Notice } from "./contract.ts";
import {
  MyDevices,
  SessionNotices,
  Watching,
  WORKER_PATH,
} from "./contract.ts";
import { pushPlugin } from "./plugin.ts";
import { deliver } from "./sender.ts";
import { isKeptSignIn } from "./sign-in.ts";
import { PushStore, servePushStore } from "./store.ts";
import { isPushService, isSubscription } from "./web-push.ts";
import { WORKER_SCRIPT } from "./worker-script.ts";

const FRESH_MS = 10 * 60 * 1000;

const MAX_DEVICES = 20;

const REMEMBERED = 1000;

const admitPeople = (_params: unknown, principal: PiRoamPrincipal) =>
  constant(
    principal.kind === "person"
      ? allow({})
      : deny("push: only people have devices")
  );

const admitReaders = (
  { session }: { readonly session: SessionId },
  principal: PiRoamPrincipal,
  self: AdmitSelf
) => {
  const access = self.get(SessionAccess, {
    session,
    callerKey: callerKey(principal),
  }).answer;

  return self.derive([access], ([answer]) =>
    answer?.ticks.includes("read") === true
      ? allow({})
      : deny("push: no access to this session")
  );
};

const sendAll = async (
  host: ServerRuntime["host"],
  session: SessionId,
  notice: Notice,
  watchers: ReadonlySet<PersonId>
): Promise<void> => {
  try {
    await host.root(async (root) => {
      await deliver(session, notice, watchers, root);
    }, BACKGROUND_CONTEXT);
  } catch (error) {
    reportError("push: could not send", error);
  }
};

export default defineFacet((host) => {
  servePushStore(host);

  contribute(host, pushPlugin.id("removed-people"), (part) => {
    const store = part.get(PushStore, {});

    part.contribute(PersonsRemoved, async (persons, context) => {
      await store.forget({ persons: [...persons] }, context);
    });
  });

  contribute(host, pushPlugin.id("worker-script"), (part) => {
    const bytes = new TextEncoder().encode(WORKER_SCRIPT);

    part.contribute(Http, {
      routes: {
        [`GET ${WORKER_PATH}`]: {
          public: true,
          handler: async () => ({
            kind: "bytes",
            mime: "text/javascript; charset=utf-8",
            size: bytes.length,
            read: async (offset, length) =>
              bytes.subarray(offset, offset + length),
            headers: { "Cache-Control": "no-cache" },
          }),
        },
      },
    });
  });

  host.serve(
    MyDevices,
    (_params, principal, _admitted, object) => {
      if (principal.kind !== "person") {
        throw forbidden("push: only people have devices");
      }

      const { person, signIn } = principal;
      const store = object.get(PushStore, {});

      const mine = object.liveQuery(
        store.rows.ofPerson,
        { person },
        { first: MAX_DEVICES }
      );

      return {
        endpoints: object.derive([mine], ([{ rows }]) =>
          rows.map(({ subscription }) => subscription.endpoint)
        ),
        key: async (_args, ctx) => (await store.keys({}, ctx)).publicKey,
        add: async (subscription, ctx) => {
          if (!isPushService(subscription.endpoint)) {
            throw invalid("args", "push: not a known push service");
          }

          if (!isSubscription(subscription)) {
            throw invalid("args", "push: not a push subscription");
          }

          const isKept =
            signIn !== undefined && (await isKeptSignIn(person, signIn, ctx));

          return await store.put(
            { person, signIn: isKept ? signIn : null, subscription },
            ctx
          );
        },
        remove: async ({ endpoint }, ctx) =>
          await store.remove({ person, endpoint }, ctx),
      };
    },
    { admit: admitPeople }
  );

  host.serve(Watching, () => ({ seen: constant(true) }), {
    admit: admitReaders,
  });

  const told = new Set<string>();

  host.serve(
    SessionNotices,
    ({ session }, _principal, _admitted, object) => {
      const runtime = object.registry(ServerRuntime);

      return {
        tell: async (notice) => {
          if (notice.kind === "asks") {
            const isOld = epochNow() - notice.raisedAt > FRESH_MS;

            if (isOld || told.has(notice.request)) {
              return null;
            }

            told.add(notice.request);

            const [oldest] = told;

            if (told.size > REMEMBERED && oldest !== undefined) {
              told.delete(oldest);
            }
          }

          const watchers = new Set(
            host
              .references(Watching)
              .value.flatMap(({ params, principal }) =>
                params.session === session && principal?.kind === "person"
                  ? [principal.person]
                  : []
              )
          );

          void sendAll(runtime.value.host, session, notice, watchers);

          return null;
        },
      };
    },
    {
      admit: ({ session }, principal) =>
        constant(
          principal.kind === "worker" && principal.session === session
            ? allow({})
            : deny("push: only the session itself reports")
        ),
    }
  );
});

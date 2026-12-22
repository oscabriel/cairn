import type { FacetHost, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import {
  arr,
  eq,
  invalid,
  json,
  method,
  nul,
  obj,
  PersonId,
  queries,
  query,
  SignInId,
  str,
  union,
} from "@earendil-works/pi-roam/v1";

import { Subscription } from "./contract.ts";
import { messages } from "./messages.ts";
import { pushPlugin } from "./plugin.ts";
import { newVapidKeys } from "./web-push.ts";

const Keys = obj({ publicKey: str(), privateKey: str() });

export const Device = obj({
  person: PersonId,
  signIn: union([SignInId, nul()]),
  subscription: Subscription,
});

export const MAX_DEVICES = 20;

const ONLY = "only";

export const PushStore = pushPlugin.local("store", {
  version: 1,
  params: {},
  members: {
    rows: queries(Device, {
      ofPerson: obj({ person: PersonId }),
      all: obj({}),
    }),
    keys: method(obj({}), Keys),
    put: method(Device),
    remove: method(obj({ person: PersonId, endpoint: str() })),
    forget: method(obj({ persons: arr(PersonId) })),
  },
});

const Devices = pushPlugin.table("devices", {
  version: 1,
  columns: {
    endpoint: str(),
    person: PersonId,
    signIn: json(union([SignInId, nul()]), { version: 1 }),
    subscription: json(Subscription, { version: 1 }),
  },
  key: ["endpoint"],
  indexes: { by_person: ["person", "endpoint"] },
});

const ServerKeys = pushPlugin.table("keys", {
  version: 1,
  columns: { id: str(), keys: json(Keys, { version: 1 }) },
  key: ["id"],
});

export const servePushStore = (host: FacetHost<PiRoamPrincipal>): void => {
  host.serve(PushStore, (_params, self) => {
    const devices = self.table(Devices);
    const keys = self.table(ServerKeys);

    return {
      rows: self.queries(
        devices,
        {
          map: ({ person, signIn, subscription }) => ({
            person,
            signIn,
            subscription,
          }),
          reads: ["person", "signIn", "subscription"],
        },
        {
          ofPerson: ({ person }: { person: PersonId }) =>
            query(Devices)
              .where((row) => eq(row.person, person))
              .orderBy((row) => row.endpoint),
          all: (_args: object) => query(Devices).orderBy((row) => row.endpoint),
        }
      ),
      keys: async (_args, ctx) => {
        const fresh = await newVapidKeys();

        return await self.tx(async (tx) => {
          const kept = await tx.get(keys, { id: ONLY });

          if (kept !== undefined) {
            return kept.keys;
          }

          tx.put(keys, { id: ONLY, keys: fresh });

          return fresh;
        }, ctx);
      },
      put: async (device, ctx) =>
        self.tx(async (tx) => {
          const { person, subscription } = device;
          const { endpoint } = subscription;
          const row = await tx.get(devices, { endpoint });

          if (
            row !== undefined &&
            row.person !== person &&
            row.subscription.auth !== subscription.auth
          ) {
            throw invalid("args", "push: someone else's device", {
              message: messages.message("othersDevice"),
            });
          }

          if (row?.person !== person) {
            const mine = query(Devices).where((each) =>
              eq(each.person, person)
            );

            let count = 0;

            for await (const _ of tx.rows(devices, mine)) {
              count += 1;
            }

            if (count >= MAX_DEVICES) {
              throw invalid("args", "push: too many devices", {
                message: messages.message("tooMany"),
              });
            }
          }

          tx.put(devices, { endpoint, ...device });

          return null;
        }, ctx),
      remove: async ({ person, endpoint }, ctx) =>
        self.tx(async (tx) => {
          const row = await tx.get(devices, { endpoint });

          if (row?.person === person) {
            tx.delete(devices, { endpoint });
          }

          return null;
        }, ctx),
      forget: async ({ persons }, ctx) =>
        self.tx(async (tx) => {
          for (const person of persons) {
            tx.deleteWhere(devices, (row) => eq(row.person, person));
          }

          return null;
        }, ctx),
    };
  });
};

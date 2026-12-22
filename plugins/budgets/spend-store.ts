import type { FacetHost, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import {
  eq,
  json,
  method,
  obj,
  queries,
  query,
  SessionId,
} from "@earendil-works/pi-roam/v1";

import { SpendReport } from "./contract.ts";
import { budgetsPlugin } from "./plugin.ts";

export const SpendStore = budgetsPlugin.local("spend", {
  version: 1,
  params: {},
  members: {
    rows: queries(SpendReport, { ofSession: obj({ session: SessionId }) }),
    put: method(obj({ session: SessionId, report: SpendReport })),
    remove: method(obj({ session: SessionId })),
  },
});

const SpendRows = budgetsPlugin.table("spend", {
  version: 1,
  columns: { session: SessionId, report: json(SpendReport, { version: 1 }) },
  key: ["session"],
});

export const serveSpendStore = (host: FacetHost<PiRoamPrincipal>): void => {
  host.serve(SpendStore, (_params, self) => {
    const rows = self.table(SpendRows);

    return {
      rows: self.queries(
        rows,
        { map: ({ report }) => report, reads: ["report"] },
        {
          ofSession: ({ session }: { session: SessionId }) =>
            query(SpendRows).where((row) => eq(row.session, session)),
        }
      ),
      put: async ({ session, report }, ctx) =>
        self.tx(async (tx) => {
          tx.put(rows, { session, report });

          return null;
        }, ctx),
      remove: async ({ session }, ctx) =>
        self.tx(async (tx) => {
          tx.delete(rows, { session });

          return null;
        }, ctx),
    };
  });
};

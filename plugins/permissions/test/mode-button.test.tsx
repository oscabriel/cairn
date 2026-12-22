import assert from "node:assert/strict";
import { it } from "node:test";

import {
  BACKGROUND_CONTEXT,
  constant,
  epochNow,
} from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
  pageStandIns,
  standIn,
  standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";

import { PermissionsKind } from "../contract.ts";
import { ModeButton } from "../mode-button.tsx";
import type { PermissionMode } from "../modes.ts";
import permissionsWeb from "../web.tsx";

const place = ids.workspace("pi");

const permissions = ids.thing("p1", PermissionsKind);

it("changes the mode from inside a menu that closes on any click", async () => {
  const mode = standInValue<PermissionMode>("supervised");
  let closed = 0;

  const page = await pageStandIns(
    {
      builtIns: ["things", "transcript", "mentions", "preferences"],
      facets: [{ name: "permissions", facet: permissionsWeb }],
      tree: {
        workspace: place,
        kind: ids.kind("pi.things.pi"),
        name: "Pi",
        things: [
          {
            thing: permissions,
            kind: PermissionsKind.name,
            name: "Permissions",
            ticks: ["read", "edit"],
          },
        ],
      },
      serve: [
        standIn(PermissionsKind, ({ self }) => ({
          since: () => constant(epochNow()),
          mode: () => mode.watch(self),
          setMode: async ({ to }) => {
            mode.set(to);

            return null;
          },
        })),
      ],
    },
    BACKGROUND_CONTEXT
  );

  try {
    page.render(
      <div
        onClick={() => {
          closed += 1;
        }}
        role="presentation"
      >
        <ModeButton
          focus={() => {}}
          insert={() => {}}
          where={{ workspace: place, session: ids.session("s1") }}
        />
      </div>
    );
    await page.user.click(
      await page.screen.findByRole("button", { name: /Supervised/u })
    );
    await page.user.click(
      await page.screen.findByRole("menuitem", { name: /Read only/u })
    );
    await page.screen.findByRole("button", { name: /Read only/u });
    assert.equal(mode.value, "read-only");
    assert.equal(closed, 0);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close(BACKGROUND_CONTEXT);
  }
});

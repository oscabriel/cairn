import type {
  Ctx,
  PersonId,
  PiRoamPrincipal,
  SessionId,
  Static,
} from "@earendil-works/pi-roam/v1";
import {
  callerKeyOf,
  epochNow,
  reportWarning,
  until,
  Workspace,
} from "@earendil-works/pi-roam/v1";
import { SessionAccess } from "@earendil-works/pi-roam/v1/server";

import type { Notice } from "./contract.ts";
import { everyRow } from "./pages.ts";
import { isKeptSignIn } from "./sign-in.ts";
import type { Device } from "./store.ts";
import { PushStore } from "./store.ts";
import { pushRequest } from "./web-push.ts";

const SEND_MS = 15_000;

const GONE: ReadonlySet<number> = new Set([404, 410]);

type Root = Ctx<PiRoamPrincipal>;

type Reached = Static<typeof Device>;

const wordsOf = (notice: Notice): string => {
  if (notice.kind === "asks") {
    return "Needs your answer.";
  }

  return notice.how === "finished" ? "Finished." : "Stopped with an error.";
};

const messageFor = async (
  session: SessionId,
  notice: Notice,
  root: Root
): Promise<string> => {
  const place = await root.get(Workspace, { workspace: session });

  return JSON.stringify({
    title: place.info.value.name,
    body: wordsOf(notice),
    tag: session,
    path: `/w/${session}`,
  });
};

const maySend = async (
  session: SessionId,
  person: PersonId,
  root: Root
): Promise<boolean> => {
  const access = await root.get(SessionAccess, {
    session,
    callerKey: callerKeyOf({ kind: "person", person }),
  });

  const answer = await until(access.answer, () => true, root);

  return answer?.ticks.includes("send") === true;
};

const sendTo = async (
  device: Reached,
  message: string,
  root: Root
): Promise<void> => {
  const store = await root.get(PushStore, {});
  const { person, signIn, subscription } = device;

  const forget = async (): Promise<void> => {
    await store.remove({ person, endpoint: subscription.endpoint }, root);
  };

  if (signIn !== null && !(await isKeptSignIn(person, signIn, root))) {
    await forget();

    return;
  }

  const { url, headers, body } = await pushRequest(
    subscription,
    message,
    await store.keys({}, root),
    epochNow()
  );

  const response = await fetch(url, {
    method: "POST",
    headers,
    body,
    redirect: "error",
    signal: AbortSignal.timeout(SEND_MS),
  });

  await response.body?.cancel();

  if (GONE.has(response.status)) {
    await forget();
  } else if (!response.ok) {
    reportWarning(
      `push: ${new URL(url).host} answered ${response.status}`,
      root
    );
  }
};

export const deliver = async (
  session: SessionId,
  notice: Notice,
  watchers: ReadonlySet<PersonId>,
  root: Root
): Promise<void> => {
  const store = await root.get(PushStore, {});
  const devices = await everyRow(store.rows.all, {}, root);

  const absent = [...new Set(devices.map(({ person }) => person))].filter(
    (person) => !watchers.has(person)
  );

  const allowed = await Promise.all(
    absent.map(async (person) =>
      (await maySend(session, person, root)) ? person : undefined
    )
  );

  const reached = devices.filter(({ person }) => allowed.includes(person));

  if (reached.length === 0) {
    return;
  }

  const message = await messageFor(session, notice, root);

  const sent = await Promise.allSettled(
    reached.map(async (device) => sendTo(device, message, root))
  );

  for (const [index, outcome] of sent.entries()) {
    const device = reached[index];

    if (outcome.status === "rejected" && device !== undefined) {
      reportWarning(
        `push: could not reach ${new URL(device.subscription.endpoint).host}`,
        root
      );
    }
  }
};

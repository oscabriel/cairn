import type { RequestId, Static } from "@earendil-works/pi-roam/v1";
import {
  arr,
  bool,
  EpochMs,
  lit,
  method,
  obj,
  oneOf,
  Server,
  SessionId,
  str,
  union,
} from "@earendil-works/pi-roam/v1";

import { pushPlugin } from "./plugin.ts";

export const WORKER_FOLDER = pushPlugin.route("");

export const WORKER_PATH = pushPlugin.route("worker.js");

export const Subscription = obj({
  endpoint: str({ min: 1, max: 2000 }),
  p256dh: str({ min: 1, max: 200 }),
  auth: str({ min: 1, max: 100 }),
});

export type Subscription = Static<typeof Subscription>;

export const Notice = union([
  obj({ kind: lit("asks"), request: str<RequestId>(), raisedAt: EpochMs }),
  obj({ kind: lit("ended"), how: oneOf("finished", "failed") }),
]);

export type Notice = Static<typeof Notice>;

export const MyDevices = pushPlugin.remote("my-devices", {
  version: 1,
  params: {},
  hostAddress: () => Server(),
  admission: obj({}),
  state: { endpoints: arr(str()) },
  methods: {
    key: method(obj({}), str()),
    add: method(Subscription),
    remove: method(obj({ endpoint: str() })),
  },
});

export const Watching = pushPlugin.remote(
  "watching",
  {
    version: 1,
    params: { session: SessionId },
    hostAddress: () => Server(),
    admission: obj({}),
    state: { seen: bool() },
  },
  { linger: false }
);

export const SessionNotices = pushPlugin.remote("session-notices", {
  version: 1,
  params: { session: SessionId },
  hostAddress: () => Server(),
  admission: obj({}),
  methods: { tell: method(Notice) },
});

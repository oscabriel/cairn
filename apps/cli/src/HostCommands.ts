import { AuthDescriptor, PairedDevice } from "@cairn/server/auth/AuthGate";
import { Effect, Option, Redacted, Schema } from "effect";

import {
  hasSwitch,
  optionOf,
  parseArgs,
  positionalAt,
  requirePositional,
  UsageError,
} from "./Args.ts";
import type { ArgSpec } from "./Args.ts";
import { getJson, Health, postJson } from "./BrainClient.ts";
import type { BrainTarget } from "./BrainClient.ts";
import { CliOutput } from "./CliOutput.ts";
import { configDirOf } from "./CliPaths.ts";
import { HostName, HostsStore, trimUrl } from "./HostsStore.ts";
import type { HostEntry } from "./HostsStore.ts";
import { resolveTarget, TARGET_OPTIONS } from "./Targets.ts";

export const PAIR_URI_SCHEME = "cairn:";

export const DEFAULT_DEVICE_LABEL = "Cairn CLI";

export const PAIR_SPEC: ArgSpec = {
  command: "pair",
  options: [...TARGET_OPTIONS, "code", "label", "name"],
  switches: ["uri"],
};

export const HOSTS_SPEC: ArgSpec = {
  command: "hosts",
  options: ["config-dir"],
  switches: [],
};

export const FULL_ACCESS_DISCLOSURE =
  "full access: every thread and file, terminals, and pairing or revoking devices";

export const IssuedCode = Schema.Struct({
  code: Schema.String,
  expiresAt: Schema.Finite,
});

export const WhoAmI = Schema.Struct({
  brainId: Schema.String,
  name: Schema.String,
  actor: Schema.Struct({ _tag: Schema.String }),
});

export const hostNameOf = (brainName: string): HostName => {
  const slug = brainName
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]+/gu, "-")
    .replaceAll(/^[-._]+|[-._]+$/gu, "")
    .slice(0, 63);

  return slug.length === 0 ? "brain" : slug;
};

export const pairUriOf = (options: {
  readonly url: string;
  readonly code: string;
  readonly brainId: string;
  readonly name: string;
}): string => {
  const query = new URLSearchParams({
    url: options.url,
    code: options.code,
    brainId: options.brainId,
    name: options.name,
  });

  return `${PAIR_URI_SCHEME}//pair?${query.toString()}`;
};

const freeName = (
  hosts: ReadonlyArray<HostEntry>,
  wanted: HostName,
  brainId: string
): HostName => {
  const taken = (name: string) =>
    hosts.some((host) => host.name === name && host.brainId !== brainId);

  if (!taken(wanted)) {
    return wanted;
  }

  const suffix = Array.from({ length: hosts.length + 1 }, (_, index) =>
    String(index + 2)
  ).find((candidate) => !taken(`${wanted}-${candidate}`));

  return `${wanted}-${suffix ?? "new"}`;
};

const decodeHostName = Schema.decodeOption(HostName);

const pairUrlOf = Effect.fn("HostCommands.pairUrlOf")(function* (
  url: Option.Option<string>,
  host: Option.Option<string>
) {
  if (Option.isSome(url)) {
    return { url: trimUrl(url.value), existing: Option.none<HostEntry>() };
  }

  const store = yield* HostsStore;
  const found = yield* store.target(host);

  return { url: found.url, existing: Option.some(found) };
});

const printPairUri = Effect.fn("HostCommands.printPairUri")(function* (
  target: BrainTarget,
  code: Option.Option<string>
) {
  const output = yield* CliOutput;
  const descriptor = yield* getJson(
    target,
    "/api/auth/descriptor",
    "reading the brain's descriptor",
    AuthDescriptor
  );
  const issued = Option.isSome(code)
    ? code.value
    : (yield* postJson(
        target,
        "/api/auth/pairing-code",
        { label: "QR pairing" },
        "issuing a pairing code",
        IssuedCode
      )).code;

  yield* output.out(
    pairUriOf({
      url: descriptor.publicUrl ?? target.url,
      code: issued,
      brainId: descriptor.brainId,
      name: descriptor.name,
    })
  );
  yield* output.err(
    `whoever redeems this code gets ${FULL_ACCESS_DISCLOSURE} on ${descriptor.name}`
  );
});

const pairWithCode = Effect.fn("HostCommands.pairWithCode")(function* (
  url: string,
  code: string,
  label: string,
  name: Option.Option<string>,
  existing: Option.Option<HostEntry>
) {
  const output = yield* CliOutput;
  const store = yield* HostsStore;
  const target: BrainTarget = { url, token: Option.none() };
  const descriptor = yield* getJson(
    target,
    "/api/auth/descriptor",
    "reading the brain's descriptor",
    AuthDescriptor
  );
  const paired = yield* postJson(
    target,
    "/api/auth/pair",
    { code, label },
    "redeeming the pairing code",
    PairedDevice
  );

  if (paired.brainId !== descriptor.brainId) {
    return yield* new UsageError({
      message: `cairn pair stopped: the brain at ${url} paired as ${paired.brainId} but describes itself as ${descriptor.brainId}. Check the URL is not behind a shared proxy.`,
      command: "pair",
    });
  }

  const hosts = yield* store.hosts;
  const wanted = Option.match(name, {
    onSome: (given) => decodeHostName(given),
    onNone: () =>
      Option.orElse(
        Option.map(existing, (host) => host.name),
        () => Option.some(hostNameOf(descriptor.name))
      ),
  });

  if (Option.isNone(wanted)) {
    return yield* new UsageError({
      message:
        "cairn pair refused --name: use letters, digits, dot, dash or underscore, up to 63 characters.",
      command: "pair",
    });
  }

  const saved = yield* store.save({
    name: freeName(hosts, wanted.value, paired.brainId),
    brainId: paired.brainId,
    url,
    deviceId: Option.some(paired.deviceId),
  });

  yield* store.setToken(paired.brainId, Redacted.make(paired.token));
  yield* output.out(
    `paired with ${descriptor.name} (${paired.brainId}) as device ${paired.deviceId}`
  );
  yield* output.out(
    `this device has ${FULL_ACCESS_DISCLOSURE}; it holds a bearer token, revocable under Settings, Devices`
  );
  yield* output.out(`saved as host ${saved.name} at ${saved.url}`);

  if (saved.default) {
    yield* output.out(`default host: ${saved.name}`);
  }

  return saved;
});

export const runPair = Effect.fn("HostCommands.runPair")(function* (
  argv: ReadonlyArray<string>
) {
  const parsed = yield* parseArgs(argv, PAIR_SPEC);
  const configDir = yield* configDirOf("pair", optionOf(parsed, "config-dir"));
  const code = optionOf(parsed, "code");

  return yield* Effect.gen(function* () {
    if (hasSwitch(parsed, "uri")) {
      const resolved = yield* resolveTarget(parsed);

      return yield* printPairUri(resolved.target, code);
    }

    if (Option.isNone(code)) {
      return yield* new UsageError({
        message:
          "cairn pair needs --code <code>. Read the code from the brain's log, or ask a paired device for one.",
        command: "pair",
      });
    }

    const where = yield* pairUrlOf(
      optionOf(parsed, "url"),
      optionOf(parsed, "host")
    );

    return yield* pairWithCode(
      where.url,
      code.value,
      Option.getOrElse(optionOf(parsed, "label"), () => DEFAULT_DEVICE_LABEL),
      optionOf(parsed, "name"),
      where.existing
    );
  }).pipe(Effect.provide(HostsStore.layerFile({ configDir })));
});

const listHosts = Effect.gen(function* () {
  const output = yield* CliOutput;
  const store = yield* HostsStore;
  const hosts = yield* store.hosts;

  if (hosts.length === 0) {
    yield* output.out(
      "no brains paired yet; run cairn pair --url <url> --code <code>"
    );

    return;
  }

  for (const host of hosts) {
    const token = yield* store.token(host.brainId);

    yield* output.out(
      [
        host.default ? "*" : " ",
        host.name,
        host.url,
        host.brainId,
        Option.isSome(token) ? "paired" : "no token",
      ].join("  ")
    );
  }
});

const addHost = Effect.fn("HostCommands.addHost")(function* (
  name: string,
  url: string
) {
  const output = yield* CliOutput;
  const store = yield* HostsStore;
  const valid = decodeHostName(name);

  if (Option.isNone(valid)) {
    return yield* new UsageError({
      message:
        "cairn hosts add refused the name: use letters, digits, dot, dash or underscore, up to 63 characters.",
      command: "hosts add",
    });
  }

  const descriptor = yield* getJson(
    { url, token: Option.none() },
    "/api/auth/descriptor",
    "reading the brain's descriptor",
    AuthDescriptor
  );
  const saved = yield* store.save({
    name: valid.value,
    brainId: descriptor.brainId,
    url,
    deviceId: Option.none(),
  });

  yield* output.out(
    `added host ${saved.name} (${descriptor.brainId}) at ${saved.url}`
  );

  return saved;
});

const testHost = Effect.fn("HostCommands.testHost")(function* (
  name: Option.Option<string>
) {
  const output = yield* CliOutput;
  const store = yield* HostsStore;
  const host = yield* store.target(name);
  const token = yield* store.token(host.brainId);
  const target: BrainTarget = { url: host.url, token };
  const health = yield* getJson(
    target,
    "/health",
    "checking the brain's health",
    Health
  );
  const descriptor = yield* getJson(
    target,
    "/api/auth/descriptor",
    "reading the brain's descriptor",
    AuthDescriptor
  );

  yield* output.out(`host ${host.name} at ${host.url}`);
  yield* output.out(
    `health ${health.ok ? "ok" : "failing"}: ${descriptor.name} (${descriptor.brainId}), version ${descriptor.version}, protocol ${String(descriptor.protocolVersion)}`
  );
  yield* output.out(`auth mode ${descriptor.authMode}`);

  if (descriptor.brainId !== host.brainId) {
    return yield* new UsageError({
      message: `cairn hosts test found ${descriptor.brainId} at ${host.url}, not ${host.brainId}. Pair again with cairn pair --host ${host.name} --code <code>.`,
      command: "hosts test",
    });
  }

  if (Option.isNone(token)) {
    return yield* output.out("token none saved");
  }

  const verdict = yield* getJson(
    target,
    "/api/auth/whoami",
    "checking the device token",
    WhoAmI
  ).pipe(
    Effect.map((whoami) => `token accepted as ${whoami.actor._tag}`),
    Effect.catchTag("BrainRequestFailed", (failure) =>
      failure.reason === "unauthorized"
        ? Effect.succeed("token refused; pair again")
        : Effect.fail(failure)
    )
  );

  return yield* output.out(verdict);
});

export const runHosts = Effect.fn("HostCommands.runHosts")(function* (
  argv: ReadonlyArray<string>
) {
  const parsed = yield* parseArgs(argv, HOSTS_SPEC);
  const configDir = yield* configDirOf("hosts", optionOf(parsed, "config-dir"));
  const action = Option.getOrElse(positionalAt(parsed, 0), () => "list");
  const output = yield* CliOutput;

  return yield* Effect.gen(function* () {
    const store = yield* HostsStore;

    switch (action) {
      case "list": {
        return yield* listHosts;
      }
      case "add": {
        return yield* addHost(
          yield* requirePositional(parsed, 1, "a host name"),
          yield* requirePositional(parsed, 2, "a brain URL")
        );
      }
      case "remove": {
        const removed = yield* store.remove(
          yield* requirePositional(parsed, 1, "a host name")
        );

        return yield* output.out(`removed host ${removed.name}`);
      }
      case "use": {
        const chosen = yield* store.use(
          yield* requirePositional(parsed, 1, "a host name")
        );

        return yield* output.out(`default host: ${chosen.name}`);
      }
      case "test": {
        return yield* testHost(positionalAt(parsed, 1));
      }
      default: {
        return yield* new UsageError({
          message: `cairn hosts has no ${action} action. Use list, add, remove, use or test.`,
          command: "hosts",
        });
      }
    }
  }).pipe(Effect.provide(HostsStore.layerFile({ configDir })));
});

import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";

import { AccountId } from "@cairn/domain/Ids";
import type { ProviderSecret } from "@cairn/harness/vault/CredentialVault";
import { describe, expect, it } from "@effect/vitest";
import { DateTime, Effect, Option, Redacted, Schedule, Schema } from "effect";

import { parseArgs } from "../src/Args.ts";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE } from "../src/Cli.ts";
import { CliProcess } from "../src/CliProcess.ts";
import { CREDENTIALS_FILE, HOSTS_FILE } from "../src/HostsStore.ts";
import {
  bootBrain,
  cli,
  reachable,
  startCli,
  tempDir,
  testLimit,
} from "./TestKit.ts";

const SERVER_LIMIT = testLimit(60_000);

const QUICK_LIMIT = testLimit(15_000);

const FORBIDDEN_WORDS: ReadonlyArray<string> = [
  ["gneiss", "run"].join("."),
  ["osca", "briel"].join(""),
  ["bee", "link"].join(""),
];

const OPENAI_KEY = "sk-cli-test-0123456789abcdefghijklmnop";

const ENV_KEY = "sk-cli-env-9876543210zyxwvutsrqponmlk";

const EXECUTOR_TOKEN = "executor-cli-test-token-0123456789abcdef";

const EXECUTOR_REFRESH_TOKEN = "executor-cli-test-refresh-0123456789abcdef";

const EXECUTOR_EXPIRES_AT = 4_102_444_800_000;

const PUBLIC_URL = "https://brain.example.test";

const closedPort = Effect.callback<number>((resume) => {
  const probe = createServer();

  probe.once("error", (cause) => {
    resume(Effect.die(cause));
  });
  probe.listen(0, "127.0.0.1", () => {
    const address = probe.address();
    const port =
      address !== null && typeof address === "object" ? address.port : 0;

    probe.close(() => {
      resume(Effect.succeed(port));
    });
  });
});

const BrainFileShape = Schema.fromJsonString(
  Schema.Struct({
    brainId: Schema.String,
    port: Schema.optionalKey(Schema.Int),
  })
);

const CredentialsShape = Schema.fromJsonString(
  Schema.Struct({ tokens: Schema.Record(Schema.String, Schema.String) })
);

const readJson = <S extends Schema.Codec<unknown, string>>(
  schema: S,
  file: string
) => Schema.decodeEffect(schema)(readFileSync(file, "utf-8"));

const modeOf = (file: string): string =>
  statSync(file).mode.toString(8).slice(-3);

const lineAfter = (lines: ReadonlyArray<string>, prefix: string): string =>
  (lines.find((line) => line.startsWith(prefix)) ?? "").slice(prefix.length);

const accountOf = (line: string) =>
  AccountId.make(
    lineAfter([line], "connected openai as account ").split(" ")[0] ?? ""
  );

const keyOf = (secret: Option.Option<ProviderSecret>): string =>
  Option.match(secret, {
    onNone: () => "",
    onSome: (found) =>
      found._tag === "ApiKey" ? Redacted.value(found.key) : "",
  });

describe("cairn init", () => {
  it.effect(
    "initialises a fresh data directory, then updates its settings in place",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-cli-init-");
        const dataDir = path.join(dir, "data");
        const first = yield* cli([
          "init",
          "--data-dir",
          dataDir,
          "--name",
          "Test brain",
        ]);
        const brainFile = yield* readJson(
          BrainFileShape,
          path.join(dataDir, "brain.json")
        );
        const second = yield* cli([
          "init",
          "--data-dir",
          dataDir,
          "--port",
          "4100",
        ]);
        const updated = yield* readJson(
          BrainFileShape,
          path.join(dataDir, "brain.json")
        );

        expect({
          code: first.code,
          headline: first.out[0],
          brainId: lineAfter(first.out, "brainId: "),
          config: lineAfter(first.out, "config: "),
          vaultKey: existsSync(path.join(dataDir, "vault.key")),
          vaultKeyMode: modeOf(path.join(dataDir, "vault.key")),
          dataDirMode: modeOf(dataDir),
          secondCode: second.code,
          secondHeadline: second.out[0],
          sameBrain: updated.brainId,
          port: updated.port,
        }).toStrictEqual({
          code: EXIT_OK,
          headline: "initialised a new brain",
          brainId: brainFile.brainId,
          config: path.join(dataDir, "brain.json"),
          vaultKey: true,
          vaultKeyMode: "600",
          dataDirMode: "700",
          secondCode: EXIT_OK,
          secondHeadline: "brain already initialised; settings updated",
          sameBrain: brainFile.brainId,
          port: 4100,
        });
      }).pipe(Effect.scoped),
    QUICK_LIMIT
  );

  it.effect(
    "refuses local auth on a non-loopback bind before writing anything",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-cli-init-refused-");
        const dataDir = path.join(dir, "data");
        const refused = yield* cli([
          "init",
          "--data-dir",
          dataDir,
          "--auth-mode",
          "local",
          "--host",
          "0.0.0.0",
        ]);
        const badMode = yield* cli([
          "init",
          "--data-dir",
          dataDir,
          "--auth-mode",
          "open",
        ]);

        expect({
          code: refused.code,
          reason: refused.err.some((line) =>
            line.includes("refused local auth")
          ),
          written: existsSync(path.join(dataDir, "brain.json")),
          badMode: badMode.code,
        }).toStrictEqual({
          code: EXIT_FAILED,
          reason: true,
          written: false,
          badMode: EXIT_USAGE,
        });
      }).pipe(Effect.scoped),
    QUICK_LIMIT
  );
});

describe("cairn up", () => {
  it.live(
    "runs a brain until interrupted",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-cli-up-");
        const dataDir = path.join(dir, "data");
        const started = yield* startCli([
          "up",
          "--data-dir",
          dataDir,
          "--host",
          "127.0.0.1",
          "--port",
          "0",
          "--auth-mode",
          "token",
          "--no-bridge",
        ]);
        const listening = yield* started.read.pipe(
          Effect.map((captured) =>
            Option.fromUndefinedOr(
              captured.out.find((line) => line.includes('"listening"'))
            )
          ),
          Effect.repeat({
            schedule: Schedule.spaced("50 millis"),
            until: Option.isSome,
          }),
          Effect.flatMap((line) => Effect.fromOption(line)),
          Effect.timeout(testLimit(30_000))
        );
        const event = yield* Schema.decodeEffect(
          Schema.fromJsonString(
            Schema.Struct({
              event: Schema.String,
              brainId: Schema.String,
              baseUrl: Schema.String,
              authMode: Schema.String,
            })
          )
        )(listening);
        const healthy = yield* reachable(`${event.baseUrl}/health`);

        yield* started.stop;

        const after = yield* reachable(`${event.baseUrl}/health`);

        expect({
          event: event.event,
          authMode: event.authMode,
          brainFile: existsSync(path.join(dataDir, "brain.json")),
          healthy,
          after,
        }).toStrictEqual({
          event: "listening",
          authMode: "token",
          brainFile: true,
          healthy: true,
          after: false,
        });
      }).pipe(Effect.scoped),
    SERVER_LIMIT
  );
});

describe("cairn pair, hosts and auth", () => {
  it.live(
    "pairs with a live brain, manages hosts and connects a provider without printing secrets",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-cli-pair-");
        const server = yield* bootBrain(path.join(dir, "data"));
        const configDir = path.join(dir, "config");
        const env = { HOME: dir, CAIRN_TEST_OPENAI_KEY: ENV_KEY };
        const inConfig = (argv: ReadonlyArray<string>) =>
          cli([...argv, "--config-dir", configDir], env);
        const issued = yield* server.authGate.issuePairingCode();

        const wrongCode = yield* inConfig([
          "pair",
          "--url",
          server.baseUrl,
          "--code",
          "000000",
        ]);
        const paired = yield* inConfig([
          "pair",
          "--url",
          `${server.baseUrl}/`,
          "--code",
          issued.code,
          "--label",
          "Test laptop",
          "--name",
          "home",
        ]);
        const reused = yield* inConfig([
          "pair",
          "--url",
          server.baseUrl,
          "--code",
          issued.code,
        ]);
        const credentials = yield* readJson(
          CredentialsShape,
          path.join(configDir, CREDENTIALS_FILE)
        );
        const token = credentials.tokens[server.brainId] ?? "";
        const hostsText = readFileSync(
          path.join(configDir, HOSTS_FILE),
          "utf-8"
        );

        const added = yield* inConfig([
          "hosts",
          "add",
          "spare",
          server.baseUrl,
        ]);
        const listed = yield* inConfig(["hosts", "list"]);
        const tested = yield* inConfig(["hosts", "test"]);
        const switched = yield* inConfig(["hosts", "use", "spare"]);
        const relisted = yield* inConfig(["hosts"]);
        const unknownHost = yield* inConfig(["hosts", "use", "nowhere"]);

        const uri = yield* inConfig(["pair", "--uri", "--host", "home"]);
        const link = new URL(uri.out[0] ?? "cairn://pair");
        const viaUri = yield* inConfig([
          "pair",
          "--url",
          link.searchParams.get("url") ?? "",
          "--code",
          link.searchParams.get("code") ?? "",
          "--name",
          "phone",
        ]);

        const providers = yield* inConfig(["auth", "providers"]);
        const login = yield* inConfig([
          "auth",
          "login",
          "openai",
          "--key",
          OPENAI_KEY,
          "--label",
          "Work OpenAI",
        ]);
        const envLogin = yield* inConfig([
          "auth",
          "login",
          "openai",
          "--key-env",
          "CAIRN_TEST_OPENAI_KEY",
        ]);
        const missingEnv = yield* inConfig([
          "auth",
          "login",
          "openai",
          "--key-env",
          "CAIRN_TEST_ABSENT_KEY",
        ]);
        const unknownProvider = yield* inConfig([
          "auth",
          "login",
          "nobody",
          "--key",
          OPENAI_KEY,
        ]);
        const status = yield* inConfig(["auth", "status", "--host", "home"]);
        const anonymous = yield* cli(
          ["auth", "status", "--url", server.baseUrl],
          env
        );

        const stored = yield* server.vault.provider(
          accountOf(login.out[0] ?? "")
        );
        const storedEnv = yield* server.vault.provider(
          accountOf(envLogin.out[0] ?? "")
        );
        const removedSpare = yield* inConfig(["hosts", "remove", "spare"]);
        const removedPhone = yield* inConfig(["hosts", "remove", "phone"]);
        const tokenKept = yield* readJson(
          CredentialsShape,
          path.join(configDir, CREDENTIALS_FILE)
        );
        const removedHome = yield* inConfig(["hosts", "remove", "home"]);
        const tokenGone = yield* readJson(
          CredentialsShape,
          path.join(configDir, CREDENTIALS_FILE)
        );
        const empty = yield* inConfig(["hosts", "list"]);

        const everything = [
          wrongCode,
          paired,
          reused,
          added,
          listed,
          tested,
          switched,
          relisted,
          unknownHost,
          uri,
          viaUri,
          providers,
          login,
          envLogin,
          missingEnv,
          unknownProvider,
          status,
          anonymous,
          removedSpare,
          removedPhone,
          removedHome,
          empty,
        ]
          .map((invocation) => invocation.text)
          .join("\n");
        const secret = token.split(".").at(-1) ?? "";

        expect({
          wrongCode: wrongCode.code,
          wrongCodeReason: wrongCode.err.some((line) =>
            line.includes("invalid_code")
          ),
          paired: paired.code,
          pairedLines: paired.out,
          reused: reused.code,
          credentialsMode: modeOf(path.join(configDir, CREDENTIALS_FILE)),
          configDirMode: modeOf(configDir),
          tokenSaved: token.startsWith("d."),
          tokenInHosts: hostsText.includes(token),
          added: added.out,
          listed: listed.out,
          tested: tested.out.slice(-2),
          switched: switched.out,
          relisted: relisted.out.map((line) => line.slice(0, 9)),
          unknownHost: unknownHost.code,
          uriScheme: link.protocol,
          uriBrain: link.searchParams.get("brainId"),
          uriUrl: link.searchParams.get("url"),
          viaUri: viaUri.code,
          providers: providers.out.some((line) => line.startsWith("openai  ")),
          login: login.code,
          envLogin: envLogin.code,
          storedKey: keyOf(stored) === OPENAI_KEY,
          storedEnvKey: keyOf(storedEnv) === ENV_KEY,
          missingEnv: missingEnv.code,
          unknownProvider: unknownProvider.code,
          status: status.code,
          statusProviders: status.out.filter((line) =>
            line.includes("openai  Work OpenAI  connected")
          ).length,
          statusPrefix: status.out.some((line) => line.includes("key sk-cli")),
          executor: status.out.at(-1),
          anonymous: anonymous.code,
          removed: [removedSpare.out, removedPhone.out, removedHome.out],
          tokenKept: server.brainId in tokenKept.tokens,
          tokenGone: server.brainId in tokenGone.tokens,
          empty: empty.out,
          keyPrinted: everything.includes(OPENAI_KEY),
          envKeyPrinted: everything.includes(ENV_KEY),
          secretLength: secret.length >= 32,
          tokenPrinted: everything.includes(secret),
        }).toStrictEqual({
          wrongCode: EXIT_FAILED,
          wrongCodeReason: true,
          paired: EXIT_OK,
          pairedLines: [
            expect.stringMatching(
              new RegExp(
                `^paired with Cairn \\(${server.brainId}\\) as device dev-[0-9a-f]+$`,
                "u"
              )
            ),
            "this device has full access: every thread and file, terminals, and pairing or revoking devices; it holds a bearer token, revocable under Settings, Devices",
            `saved as host home at ${server.baseUrl}`,
            "default host: home",
          ],
          reused: EXIT_FAILED,
          credentialsMode: "600",
          configDirMode: "700",
          tokenSaved: true,
          tokenInHosts: false,
          added: [`added host spare (${server.brainId}) at ${server.baseUrl}`],
          listed: [
            `*  home  ${server.baseUrl}  ${server.brainId}  paired`,
            `   spare  ${server.baseUrl}  ${server.brainId}  paired`,
          ],
          tested: ["auth mode token", "token accepted as Device"],
          switched: ["default host: spare"],
          relisted: ["   home  ", "*  spare "],
          unknownHost: EXIT_FAILED,
          uriScheme: "cairn:",
          uriBrain: server.brainId,
          uriUrl: server.baseUrl,
          viaUri: EXIT_OK,
          providers: true,
          login: EXIT_OK,
          envLogin: EXIT_OK,
          storedKey: true,
          storedEnvKey: true,
          missingEnv: EXIT_USAGE,
          unknownProvider: EXIT_USAGE,
          status: EXIT_OK,
          statusProviders: 1,
          statusPrefix: true,
          executor: "executor disabled",
          anonymous: EXIT_FAILED,
          removed: [
            ["removed host spare"],
            ["removed host phone"],
            ["removed host home"],
          ],
          tokenKept: true,
          tokenGone: false,
          empty: [
            "no brains paired yet; run cairn pair --url <url> --code <code>",
          ],
          keyPrinted: false,
          envKeyPrinted: false,
          secretLength: true,
          tokenPrinted: false,
        });
      }).pipe(Effect.scoped),
    SERVER_LIMIT
  );

  it.live(
    "links Executor with --token, a positional token or --token-env, refuses two at once and tells a refused sign-in from an unreachable brain",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-cli-executor-");
        const server = yield* bootBrain(path.join(dir, "data"), {
          publicUrl: Option.some(PUBLIC_URL),
        });
        const closed = yield* closedPort;
        const configDir = path.join(dir, "config");
        const env = {
          HOME: dir,
          CAIRN_TEST_EXECUTOR_TOKEN: EXECUTOR_TOKEN,
          CAIRN_TEST_EXECUTOR_REFRESH: EXECUTOR_REFRESH_TOKEN,
        };
        const inConfig = (argv: ReadonlyArray<string>) =>
          cli([...argv, "--config-dir", configDir], env);
        const issued = yield* server.authGate.issuePairingCode();
        const executorUrl = `http://127.0.0.1:${String(closed)}`;

        yield* inConfig([
          "pair",
          "--url",
          server.baseUrl,
          "--code",
          issued.code,
          "--name",
          "home",
        ]);

        const uri = yield* inConfig(["pair", "--uri"]);

        expect(
          new URL(uri.out[0] ?? "cairn://pair").searchParams.get("url")
        ).toBe(PUBLIC_URL);

        const byFlag = yield* inConfig([
          "auth",
          "executor",
          executorUrl,
          "--token",
          EXECUTOR_TOKEN,
        ]);
        const byPositional = yield* inConfig([
          "auth",
          "executor",
          executorUrl,
          EXECUTOR_TOKEN,
        ]);
        const byEnv = yield* inConfig([
          "auth",
          "executor",
          executorUrl,
          "--token-env",
          "CAIRN_TEST_EXECUTOR_TOKEN",
        ]);
        const both = yield* inConfig([
          "auth",
          "executor",
          executorUrl,
          "--token",
          EXECUTOR_TOKEN,
          "--token-env",
          "CAIRN_TEST_EXECUTOR_TOKEN",
        ]);
        const neither = yield* inConfig(["auth", "executor", executorUrl]);
        const grant = yield* server.vault.executorGrant;
        const scoped = yield* inConfig([
          "auth",
          "executor",
          executorUrl,
          "--token-env",
          "CAIRN_TEST_EXECUTOR_TOKEN",
          "--refresh-token-env",
          "CAIRN_TEST_EXECUTOR_REFRESH",
          "--expires-at",
          String(EXECUTOR_EXPIRES_AT),
          "--connection",
          "conn-one",
          "--client-id",
          "client-one",
        ]);
        const scopedGrant = yield* server.vault.executorGrant;
        const badExpiry = yield* inConfig([
          "auth",
          "executor",
          executorUrl,
          "--token-env",
          "CAIRN_TEST_EXECUTOR_TOKEN",
          "--expires-at",
          "soon",
        ]);
        const anonymous = yield* cli(
          ["auth", "status", "--url", server.baseUrl],
          env
        );
        const unreachable = yield* cli(
          ["auth", "status", "--url", `http://127.0.0.1:${String(closed)}`],
          env
        );
        const printed = [byFlag, byPositional, byEnv, both, neither, scoped]
          .map((invocation) => invocation.text)
          .join("\n");

        expect({
          linked: [byFlag, byPositional, byEnv].map((invocation) => [
            invocation.code,
            invocation.out.at(-1),
          ]),
          both: both.code,
          neither: neither.code,
          grant: Option.map(grant, (found) => [
            found.baseUrl,
            Redacted.value(found.accessToken) === EXECUTOR_TOKEN,
          ]),
          scoped: scoped.code,
          scopedGrant: Option.map(scopedGrant, (found) => ({
            refreshed: Option.map(found.refreshToken, Redacted.value),
            expiresAt: Option.map(found.expiresAt, DateTime.toEpochMillis),
            connection: found.connection,
            clientId: found.clientId,
          })),
          badExpiry: badExpiry.code,
          tokenPrinted:
            printed.includes(EXECUTOR_TOKEN) ||
            printed.includes(EXECUTOR_REFRESH_TOKEN),
          anonymous: [
            anonymous.code,
            anonymous.err.some((line) => line.includes("answered 401")),
          ],
          unreachable: [
            unreachable.code,
            unreachable.err.some((line) =>
              line.includes("could not be reached")
            ),
          ],
        }).toStrictEqual({
          linked: [
            [EXIT_OK, "executor unreachable"],
            [EXIT_OK, "executor unreachable"],
            [EXIT_OK, "executor unreachable"],
          ],
          both: EXIT_USAGE,
          neither: EXIT_USAGE,
          grant: Option.some([executorUrl, true]),
          scoped: EXIT_OK,
          scopedGrant: Option.some({
            refreshed: Option.some(EXECUTOR_REFRESH_TOKEN),
            expiresAt: Option.some(EXECUTOR_EXPIRES_AT),
            connection: Option.some("conn-one"),
            clientId: "client-one",
          }),
          badExpiry: EXIT_USAGE,
          tokenPrinted: false,
          anonymous: [EXIT_FAILED, true],
          unreachable: [EXIT_FAILED, true],
        });
      }).pipe(Effect.scoped),
    SERVER_LIMIT
  );
});

describe("cairn server install", () => {
  const facts = {
    nodePath: "/opt/node/bin/node",
    entrypoint: "/opt/cairn/apps/cli/src/main.ts",
    platform: "linux",
  };
  const install = (argv: ReadonlyArray<string>) =>
    cli(["server", "install", ...argv]).pipe(
      Effect.provideService(CliProcess, facts)
    );

  it.effect(
    "renders a systemd user unit and a launchd plist with no personal names",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-cli-install-");
        const systemd = yield* install([
          "--target",
          "systemd",
          "--data-dir",
          "/srv/cairn data",
          "--env-file",
          "/etc/cairn/cairn.env",
        ]);
        const launchd = yield* install([
          "--target",
          "launchd",
          "--data-dir",
          "/srv/cairn",
        ]);
        const unitFile = path.join(dir, "units", "cairn.service");
        const written = yield* install([
          "--data-dir",
          "/srv/cairn",
          "--out",
          unitFile,
        ]);
        const unit = systemd.out.join("\n");
        const plist = launchd.out.join("\n");
        const everything = [unit, plist, readFileSync(unitFile, "utf-8")]
          .join("\n")
          .toLowerCase();

        expect({
          codes: [systemd.code, launchd.code, written.code],
          execStart: unit
            .split("\n")
            .find((line) => line.startsWith("ExecStart=")),
          environment: unit
            .split("\n")
            .filter((line) => line.startsWith("Environment")),
          wantedBy: unit.includes("WantedBy=default.target"),
          label: plist.includes("<string>run.cairn.brain</string>"),
          programArguments: plist.includes(
            "<string>/opt/cairn/apps/cli/src/main.ts</string>\n    <string>up</string>\n    <string>--data-dir</string>\n    <string>/srv/cairn</string>"
          ),
          logs: plist.includes("<string>/srv/cairn/logs/brain.log</string>"),
          written: written.out[0],
          defaultTargetIsSystemd: readFileSync(unitFile, "utf-8").startsWith(
            "[Unit]"
          ),
          personal: FORBIDDEN_WORDS.filter((word) => everything.includes(word)),
          home: everything.includes("/home/") || everything.includes("/users/"),
        }).toStrictEqual({
          codes: [EXIT_OK, EXIT_OK, EXIT_OK],
          execStart:
            'ExecStart=/opt/node/bin/node /opt/cairn/apps/cli/src/main.ts up --data-dir "/srv/cairn data"',
          environment: [
            'Environment="CAIRN_DATA_DIR=/srv/cairn data"',
            "EnvironmentFile=-/etc/cairn/cairn.env",
          ],
          wantedBy: true,
          label: true,
          programArguments: true,
          logs: true,
          written: `wrote ${unitFile}`,
          defaultTargetIsSystemd: true,
          personal: [],
          home: false,
        });
      }).pipe(Effect.scoped),
    QUICK_LIMIT
  );

  it.effect(
    "makes the log directory when it writes a launchd plist",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-cli-launchd-");
        const dataDir = path.join(dir, "data");
        const customLogs = path.join(dir, "elsewhere", "logs");
        const defaultPlist = path.join(dir, "agents", "default.plist");
        const customPlist = path.join(dir, "agents", "custom.plist");
        const printed = yield* install([
          "--target",
          "launchd",
          "--data-dir",
          path.join(dir, "printed"),
        ]);
        const byDefault = yield* install([
          "--target",
          "launchd",
          "--data-dir",
          dataDir,
          "--out",
          defaultPlist,
        ]);
        const custom = yield* install([
          "--target",
          "launchd",
          "--data-dir",
          dataDir,
          "--log-dir",
          customLogs,
          "--out",
          customPlist,
        ]);

        expect({
          codes: [printed.code, byDefault.code, custom.code],
          printedMadeNothing: existsSync(path.join(dir, "printed")),
          defaultLogs: statSync(path.join(dataDir, "logs")).isDirectory(),
          customLogs: statSync(customLogs).isDirectory(),
          customPlistNamesLogs: readFileSync(customPlist, "utf-8").includes(
            `<string>${customLogs}/brain.log</string>`
          ),
        }).toStrictEqual({
          codes: [EXIT_OK, EXIT_OK, EXIT_OK],
          printedMadeNothing: false,
          defaultLogs: true,
          customLogs: true,
          customPlistNamesLogs: true,
        });
      }).pipe(Effect.scoped),
    QUICK_LIMIT
  );

  it.effect("refuses an unknown target", () =>
    Effect.gen(function* () {
      const refused = yield* install(["--target", "upstart"]);

      expect(refused.code).toBe(EXIT_USAGE);
    })
  );
});

describe("the CLI's argument parser", () => {
  it.effect("reads options, switches and positionals", () =>
    Effect.gen(function* () {
      const parsed = yield* parseArgs(
        ["add", "--url=http://127.0.0.1:1", "--probe", "--", "--name"],
        { command: "test", options: ["url"], switches: ["probe"] }
      );
      const unknown = yield* parseArgs(["--nope"], {
        command: "test",
        options: [],
        switches: [],
      }).pipe(Effect.flip);
      const missing = yield* parseArgs(["--url"], {
        command: "test",
        options: ["url"],
        switches: [],
      }).pipe(Effect.flip);

      expect({
        positionals: parsed.positionals,
        url: parsed.options.get("url"),
        probe: parsed.switches.has("probe"),
        unknown: unknown.message,
        missing: missing.message,
      }).toStrictEqual({
        positionals: ["add", "--name"],
        url: "http://127.0.0.1:1",
        probe: true,
        unknown:
          "cairn test does not take --nope. Run cairn test --help for its options.",
        missing: "cairn test needs a value after --url.",
      });
    })
  );

  it.effect("prints usage for help and refuses unknown commands", () =>
    Effect.gen(function* () {
      const help = yield* cli(["help"]);
      const unknown = yield* cli(["launch"]);

      expect({
        help: help.code,
        first: help.out[0],
        unknown: unknown.code,
      }).toStrictEqual({
        help: EXIT_OK,
        first: "Usage: cairn <command> [options]",
        unknown: EXIT_USAGE,
      });
    })
  );
});

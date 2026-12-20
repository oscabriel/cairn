import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import readline from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

interface Message {
  readonly id?: number;
  readonly method?: string;
  readonly params?: {
    readonly threadId?: string;
    readonly approvalPolicy?: string;
    readonly config?: object;
    readonly input?: ReadonlyArray<{ readonly text: string }>;
  };
  readonly result?: {
    readonly decision?: string;
    readonly permissions?: object;
  };
}

interface Edit {
  readonly path: string;
  readonly type: string;
  readonly to?: string;
  readonly text?: string;
  readonly padding?: number;
}

interface Patch {
  readonly edits: ReadonlyArray<Edit>;
  readonly afterwards?: ReadonlyArray<Edit>;
  readonly untold?: boolean;
}

const patchOf = (text: string): Patch =>
  // oxlint-disable-next-line typescript/no-unsafe-return
  JSON.parse(text);

const messageOf = (line: string): Message =>
  // oxlint-disable-next-line typescript/no-unsafe-return
  JSON.parse(line);

const log = (line: object): void => {
  fs.appendFileSync(
    process.env.STUB_CODEX_LOG ?? "/dev/null",
    `${JSON.stringify({ pid: process.pid, ...line })}\n`
  );
};

const say = (message: object): void => {
  process.stdout.write(`${JSON.stringify(message)}\n`);
};

if (process.argv.includes("mcp")) {
  say([{ name: "stub_server" }]);
  process.exit(0);
}

log({ event: "launched", args: process.argv.slice(2) });

const userConfig = (): unknown => {
  const file = path.join(process.env.CODEX_HOME ?? "", "stub-config.json");

  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf-8")) : {};
};

const answers = new Map<number, (decision: string) => void>();

let asked = 1000;

let items = 0;

let session = "";

let interrupted = false;

const notify = (method: string, params: object): void => {
  say({ method, params: { threadId: session, turnId: "turn", ...params } });
};

const ask = async (method: string, params: object): Promise<string> => {
  const { promise, resolve } = Promise.withResolvers<string>();

  asked += 1;
  answers.set(asked, resolve);
  say({
    id: asked,
    method,
    params: { threadId: session, turnId: "turn", ...params },
  });

  return await promise;
};

const nextItem = (): string => {
  items += 1;

  return `item-${String(process.pid)}-${String(items)}`;
};

const runCommand = async (command: string, free: boolean): Promise<void> => {
  const id = nextItem();
  const item = {
    type: "commandExecution",
    id,
    command,
    cwd: process.cwd(),
    status: "inProgress",
  };

  notify("item/started", { item });

  const decision = free
    ? "accept"
    : await ask("item/commandExecution/requestApproval", {
        itemId: id,
        kind: "command",
        command,
        cwd: process.cwd(),
        reason: "stub asks",
      });

  if (decision !== "accept") {
    log({ event: "declined", command, decision });
    notify("item/completed", {
      item: { ...item, status: "declined", exitCode: null },
    });

    return;
  }

  log({ event: "ran", command });

  const child = spawn("/bin/sh", ["-c", command], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";

  child.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf-8");
  });
  await once(child, "close");
  notify("item/completed", {
    item: {
      ...item,
      status: child.exitCode === 0 ? "completed" : "failed",
      exitCode: child.exitCode,
      aggregatedOutput: output,
    },
  });
};

const rawPath = (file: string): string =>
  path.isAbsolute(file) || file.startsWith("./")
    ? file
    : `${process.cwd()}/${file}`;

const wireOf = (edits: ReadonlyArray<Edit>) =>
  edits.map(({ path: file, type, to, text = "", padding = 0 }) => ({
    path: rawPath(file),
    kind:
      type === "update"
        ? { type, move_path: to === undefined ? null : rawPath(to) }
        : { type },
    diff: `${"x".repeat(padding)}${text}${to === undefined ? "" : `\n\nMoved to: ${rawPath(to)}`}`,
  }));

const apply = ({ path: file, type, to, text = "" }: Edit): void => {
  if (type === "delete") {
    fs.rmSync(rawPath(file));

    return;
  }

  const target = rawPath(to ?? file);

  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);

  if (to !== undefined) {
    fs.rmSync(rawPath(file));
  }
};

const patchUntold = (edits: ReadonlyArray<Edit>): void => {
  const item = { type: "fileChange", id: nextItem() };

  notify("item/started", {
    item: { ...item, changes: [], status: "inProgress" },
  });

  for (const one of edits) {
    apply(one);
  }

  notify("item/completed", {
    item: { ...item, changes: wireOf(edits), status: "completed" },
  });
};

const patchFiles = async ({ edits, afterwards }: Patch): Promise<void> => {
  const id = nextItem();
  const item = {
    type: "fileChange",
    id,
    changes: wireOf(edits),
    status: "inProgress",
  };

  notify("item/started", { item });

  const answered = ask("item/fileChange/requestApproval", {
    itemId: id,
    reason: null,
    grantRoot: null,
  });

  if (afterwards !== undefined) {
    notify("item/fileChange/patchUpdated", {
      itemId: id,
      changes: wireOf(afterwards),
    });
  }

  const decision = await answered;

  log({
    event: "edit",
    decision,
    text: edits.map((one) => one.path).join(","),
  });

  if (decision === "accept") {
    for (const one of afterwards ?? edits) {
      apply(one);
    }
  }

  notify("item/completed", {
    item: { ...item, status: decision === "accept" ? "completed" : "declined" },
  });
};

const editFile = async (file: string, content: string): Promise<void> => {
  const id = nextItem();
  const item = {
    type: "fileChange",
    id,
    changes: [
      {
        path: path.resolve(file),
        kind: { type: "add" },
        diff: `${content}\n`,
      },
    ],
    status: "inProgress",
  };

  notify("item/started", { item });

  const decision = await ask("item/fileChange/requestApproval", {
    itemId: id,
    reason: null,
    grantRoot: null,
  });

  if (decision === "accept") {
    fs.writeFileSync(file, `${content}\n`);
  }

  notify("item/completed", {
    item: { ...item, status: decision === "accept" ? "completed" : "declined" },
  });
};

const act = async (line: string): Promise<string | null> => {
  const [, verb = "", rest = ""] =
    /^stub (?<verb>\w+) ?(?<rest>.*)$/u.exec(line) ?? [];

  switch (verb) {
    case "say": {
      notify("item/completed", {
        item: { type: "agentMessage", id: nextItem(), text: rest },
      });

      return null;
    }
    case "run": {
      await runCommand(rest, false);

      return null;
    }
    case "free": {
      await runCommand(rest, true);

      return null;
    }
    case "edit": {
      const [file = "", ...content] = rest.split(" ");

      await editFile(file, content.join(" "));

      return null;
    }
    case "patch": {
      const wanted = patchOf(rest);

      if (wanted.untold === true) {
        patchUntold(wanted.edits);
      } else {
        await patchFiles(wanted);
      }

      return null;
    }
    case "wait": {
      await delay(Number(rest));

      return null;
    }
    case "leave": {
      const left = spawn("/bin/sh", ["-c", `exec sleep ${rest}`], {
        detached: true,
        stdio: "ignore",
      });

      left.unref();
      log({ event: "left", child: left.pid });

      return null;
    }
    case "permissions": {
      await ask("item/permissions/requestApproval", {
        itemId: nextItem(),
        permissions: { network: { enabled: true } },
      });

      return null;
    }
    case "die": {
      return process.exit(7);
    }
    case "fail": {
      return rest;
    }
    default: {
      return null;
    }
  }
};

const turn = async (text: string): Promise<void> => {
  interrupted = false;

  for (const line of text.split("\n")) {
    // oxlint-disable-next-line eslint/no-await-in-loop
    const failure = interrupted ? null : await act(line.trim());

    if (failure !== null) {
      notify("turn/completed", {
        turn: {
          id: "turn",
          status: "failed",
          error: {
            message: failure,
            codexErrorInfo: failure.includes("limit")
              ? "usageLimitExceeded"
              : "other",
          },
        },
      });

      return;
    }
  }

  notify("thread/tokenUsage/updated", {
    tokenUsage: {
      total: {
        inputTokens: 100,
        cachedInputTokens: 40,
        outputTokens: 10,
        totalTokens: 110,
      },
    },
  });

  if (!interrupted) {
    notify("turn/completed", {
      turn: { id: "turn", status: "completed", error: null },
    });
  }
};

const takeAnswer = (id: number, result: Message["result"]): void => {
  if (result?.permissions !== undefined) {
    log({ event: "permitted", config: result });
  }

  answers.get(id)?.(result?.decision ?? "refused");
};

readline
  .createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, method, params, result } = messageOf(line);

    if (method === undefined) {
      takeAnswer(id ?? 0, result);

      return;
    }

    if (method.startsWith("thread/")) {
      session =
        params?.threadId ?? `session-${String(process.pid)}-${String(items)}`;
      log({
        event: method,
        session,
        policy: params?.approvalPolicy,
        config: params?.config,
      });
      say({ id, result: { thread: { id: session }, model: "stub-model" } });
    } else if (method === "config/read") {
      say({ id, result: { config: userConfig() } });
    } else if (method === "turn/start") {
      const text = params?.input?.[0]?.text ?? "";

      log({ event: "turn", session, text, policy: params?.approvalPolicy });
      say({ id, result: { turn: { id: "turn" } } });
      void turn(text);
    } else if (method === "turn/interrupt") {
      interrupted = true;
      log({ event: "interrupted", session });
      say({ id, result: {} });

      for (const resolve of answers.values()) {
        resolve("interrupted");
      }

      setImmediate(() => {
        notify("turn/completed", {
          turn: { id: "turn", status: "interrupted", error: null },
        });
      });
    } else if (id !== undefined) {
      say({ id, result: {} });
    }
  })
  .on("close", () => {
    process.exit(0);
  });

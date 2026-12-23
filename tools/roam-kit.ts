import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type {
  Ctx,
  FolderPath,
  PiRoamPrincipal,
  RequestId,
  SessionId,
  ThingId,
  ThingKind,
  WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
  BACKGROUND_CONTEXT,
  epochNow,
  idOf,
  RequestInbox,
  sessionOf,
  ThingsList,
  until,
  uuidv7,
  withTicks,
  Workspace,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import {
  AgentConversation,
  AgentKind,
  SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import type {
  PagePerson,
  TestServer,
} from "@earendil-works/pi-roam/v1/testing";
import {
  ids,
  owner as machineOwner,
  TEST_MODEL_PROVIDER,
  testModelProvider,
  testServer,
  within,
} from "@earendil-works/pi-roam/v1/testing";
import type {
  ConversationView,
  EntryRecord,
} from "@earendil-works/pi-roam/v1/web";

export const context = BACKGROUND_CONTEXT;

const IDLE_STOPS_MS = 3000;

const SOON_MS = 20_000;

export const appears = async (
  what: string,
  isThere: () => boolean
): Promise<void> => {
  const late = epochNow() + SOON_MS;

  while (!isThere()) {
    if (epochNow() > late) {
      throw new Error(`${what} did not come in time`);
    }

    await delay(50);
  }
};

const messageText = (entry: EntryRecord, role: string): string | undefined => {
  const message = entry.model?.[0];

  if (message === undefined || message.role !== role) {
    return undefined;
  }

  return typeof message.content === "string"
    ? message.content
    : message.content
        .map((part) => (part.type === "text" ? part.text : ""))
        .join("");
};

export const answersIn = (view: ConversationView): ReadonlyArray<string> =>
  view.entries.flatMap((entry) => {
    const text =
      entry.kind === "pi.assistant"
        ? messageText(entry, "assistant")
        : undefined;

    return text === undefined || text === "" ? [] : [text];
  });

export const toolResultsIn = (view: ConversationView): ReadonlyArray<string> =>
  view.entries.flatMap((entry) => {
    const text =
      entry.kind === "pi.tool-result"
        ? messageText(entry, "toolResult")
        : undefined;

    return text === undefined ? [] : [text];
  });

const agentOf = async (session: SessionId, ctx: Ctx<PiRoamPrincipal>) => {
  const rows = await ctx.get(ThingsList, {
    workspace: session,
    kind: AgentKind.name,
    from: "",
  });

  const [row] = (
    await until(
      rows.list,
      (list) => list.rows.length > 0,
      within("the agent's row", ctx)
    )
  ).rows;

  const thing = row === undefined ? undefined : idOf(AgentKind, row);

  if (thing === undefined) {
    throw new Error("the session has no agent");
  }

  return await ctx.get(AgentKind.contract, { workspace: session, thing });
};

const mainOf = async (session: SessionId, ctx: Ctx<PiRoamPrincipal>) => {
  const agent = await agentOf(session, ctx);

  const conversation = await until(
    agent.main,
    (key) => key !== null,
    within("the main conversation", ctx)
  );

  if (conversation === null) {
    throw new Error("the session has no main conversation");
  }

  return await ctx.get(AgentConversation, { session, conversation });
};

export class TestPi {
  readonly folder: FolderPath;
  readonly owner: PagePerson;
  readonly home: WorkspaceId;
  server: TestServer;

  private constructor(
    server: TestServer,
    folder: FolderPath,
    owner: PagePerson,
    home: WorkspaceId
  ) {
    this.server = server;
    this.folder = folder;
    this.owner = owner;
    this.home = home;
  }

  static async open(plugins: ReadonlyArray<string>): Promise<TestPi> {
    const folder = ids.folder(
      await mkdtemp(path.join(tmpdir(), "cairn-roam-"))
    );

    const server = await testServer(
      { plugins: [...plugins, TEST_MODEL_PROVIDER] },
      context
    );

    const owner = await machineOwner(server, context);

    const home = await server.host.root(async (ctx) => {
      const things = await ctx.get(Things, {});

      const made = await makeWorkspace(
        things,
        Project,
        {
          workspace: await things.pi({}, ctx),
          name: "Home",
          input: { folder },
          by: { kind: "person", person: owner.person },
        },
        ctx
      );

      return made.workspace;
    }, context);

    return new TestPi(server, folder, owner, home);
  }

  async close(): Promise<void> {
    await this.server.close(context);
    await rm(this.folder, { recursive: true, force: true });
  }

  async idles(): Promise<void> {
    await delay(this.server.idleMs + IDLE_STOPS_MS);
  }

  async restart(): Promise<void> {
    this.server = await this.server.restart(context);
  }

  async asServer<T>(
    run: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>
  ): Promise<T> {
    return await this.server.host.root(run, context);
  }

  async asOwner<T>(run: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
    const client = await this.server.client(this.owner, context);

    return await client.root(run, context);
  }

  async asAgents<T>(
    session: SessionId,
    run: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>
  ): Promise<T> {
    return await this.server.host.root(run, context, {
      principal: { kind: "worker", session },
    });
  }

  async scripted(script: ReadonlyArray<string>): Promise<ModelChoice> {
    const provider = await testModelProvider(
      this.server,
      { workspace: this.home, by: this.owner, script: [...script] },
      context
    );

    return { provider, model: ids.model("faux-1"), thinking: "off" };
  }

  async session(model: ModelChoice): Promise<SessionId> {
    return await this.asServer(async (ctx) => {
      const things = await ctx.get(Things, {});

      const made = await makeWorkspace(
        things,
        SessionWorkspace,
        {
          workspace: this.home,
          name: "Errands",
          input: { model },
          by: { kind: "person", person: this.owner.person },
        },
        ctx
      );

      return sessionOf(made.workspace);
    });
  }

  async thingIn(workspace: WorkspaceId, kind: ThingKind): Promise<ThingId> {
    return await this.asOwner(async (ctx) => {
      const { list } = await ctx.get(ThingsList, {
        workspace,
        kind: kind.name,
        from: "",
      });

      const { rows } = await until(
        list,
        (now) => now.rows.some((each) => each.from === null),
        within(`a ${kind.name} of its own`, ctx)
      );

      const row = rows.find((each) => each.from === null);
      const thing = row === undefined ? undefined : idOf(kind, row);

      if (thing === undefined) {
        throw new Error(`no ${kind.name} here`);
      }

      return thing;
    });
  }

  async moveTo(session: SessionId, name: string): Promise<void> {
    const folder = ids.folder(path.join(this.folder, name));
    await mkdir(folder);

    await this.asOwner(async (ctx) => {
      const agent = withTicks(await agentOf(session, ctx), "configure");

      if (agent === undefined) {
        throw new Error("the owner may not move the session");
      }

      const location = await until(
        agent.location,
        (now) => now !== null,
        within("where it runs", ctx)
      );

      if (location === null) {
        throw new Error("the session runs nowhere");
      }

      await agent.moveLocation({ location: { ...location, folder } }, ctx);
    });
  }

  async archived(session: SessionId, archived: boolean): Promise<void> {
    await this.asOwner(async (ctx) => {
      const move = withTicks(
        await ctx.get(Workspace, { workspace: this.home }),
        "move"
      );

      if (move === undefined) {
        throw new Error("the owner may not archive");
      }

      await move.archiveWorkspace({ workspace: session, archived }, ctx);
    });
  }

  async subagentStarts(session: SessionId, name: string): Promise<void> {
    await this.asOwner(async (ctx) => {
      const agent = withTicks(await agentOf(session, ctx), "read");

      if (agent === undefined) {
        throw new Error("the owner may not read");
      }

      await until(
        agent.conversations,
        ({ rows }) => rows.some((each) => each.name.startsWith(name)),
        within(`the subagent ${name}`, ctx)
      );
    });
  }

  async send(session: SessionId, text: string): Promise<void> {
    await this.asOwner(async (ctx) => {
      const send = withTicks(await mainOf(session, ctx), "send");

      if (send === undefined) {
        throw new Error("the owner may not send");
      }

      await send.submit(
        { parts: [text], whenBusy: "steer", requestId: uuidv7() },
        ctx
      );
    });
  }

  async viewWhen(
    session: SessionId,
    what: string,
    ready: (view: ConversationView) => boolean
  ): Promise<ConversationView> {
    return await this.asOwner(async (ctx) => {
      const read = withTicks(await mainOf(session, ctx), "read");

      if (read === undefined) {
        throw new Error("the owner may not read");
      }

      const view = await until(
        read.view,
        (now) => now !== null && ready(now as ConversationView),
        within(what, ctx)
      );

      return view as ConversationView;
    });
  }

  async ask(
    session: SessionId,
    text: string,
    answer = "Done."
  ): Promise<ConversationView> {
    await this.send(session, text);

    return await this.answered(session, answer);
  }

  async answered(
    session: SessionId,
    answer = "Done."
  ): Promise<ConversationView> {
    return await this.viewWhen(session, `the answer ${answer}`, (view) =>
      answersIn(view).includes(answer)
    );
  }

  async asked(kind: string): Promise<RequestId> {
    return await this.asOwner(async (ctx) => {
      const inbox = await ctx.get(RequestInbox, {});
      const watching = await inbox.revision.watch(ctx);

      try {
        for (;;) {
          const revision = inbox.revision.value;
          const page = await inbox.actionablePage({ limit: 10 }, ctx);
          const found = page.rows.find((row) => row.type === kind);

          if (found !== undefined) {
            return found.request;
          }

          await until(
            inbox.revision,
            (now) => now !== revision,
            within(`a ${kind} request`, ctx)
          );
        }
      } finally {
        await watching.stop();
      }
    });
  }

  async waiting(): Promise<number> {
    return await this.asOwner(async (ctx) => {
      const inbox = await ctx.get(RequestInbox, {});

      return await inbox.count({}, ctx);
    });
  }
}

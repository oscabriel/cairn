import { machineText } from "@cairn/domain/HandStatus";
import { ThreadId } from "@cairn/domain/Ids";
import {
  HAND_COMMAND_TOOL,
  HAND_EDIT_TOOL,
  HandName,
  HandPath,
  Title,
} from "@cairn/domain/Types";
import type { HandFolder } from "@cairn/domain/Types";
import type { Machines } from "@cairn/domain/views/MachinesView";
import { Option } from "effect";
import { describe, expect, it } from "vitest";

import {
  applyLine,
  askSummary,
  newHandRun,
} from "../../../packages/harness/src/hands/HandRun.ts";
import type {
  CommandAsk,
  EditAsk,
  HandAsk,
  HandEvent,
} from "../../../packages/harness/src/hands/HandWire.ts";
import {
  handAskOf,
  handAskWho,
  saysItRan,
  saysNoOutcome,
} from "../src/features/thread/HandAsk.ts";
import {
  approvalOf,
  handLine,
  handThread,
  MAC,
  machinesView,
} from "./Fixtures.ts";

const PLACE: HandFolder = {
  _tag: "HandFolder",
  hand: HandName.make("mac"),
  folder: HandPath.make("/Users/me/beds"),
};

const commandAsk = (command: string, whole = true): CommandAsk => ({
  type: "ask",
  ask: "ask-1",
  kind: "command",
  item: Option.some("call-1"),
  command,
  whole,
  cwd: Option.none(),
  reason: Option.some("to list the beds"),
  host: Option.some("seeds.example"),
  input: false,
});

const editAsk = (diff: string, whole = true): EditAsk => ({
  type: "ask",
  ask: "ask-1",
  kind: "edit",
  item: Option.some("call-1"),
  changes: [{ path: "beds.txt", kind: "update", diff, to: Option.none() }],
  concerns: [],
  replaces: [],
  whole,
  reason: Option.none(),
  root: Option.none(),
});

const AT = { place: PLACE, machine: "Potting shed Mac (mac)" };

const read = (ask: HandAsk) => {
  const tool = ask.kind === "command" ? HAND_COMMAND_TOOL : HAND_EDIT_TOOL;
  const { cut, facts, work } = Option.getOrThrow(
    handAskOf(
      approvalOf({
        _tag: "tool_gate",
        toolName: tool,
        summary: Option.getOrThrow(askSummary(AT, ask)),
      }),
      Option.none()
    )
  );

  return { cut, facts, marked: /\[Cut here|Too long to show/u.test(work) };
};

const machinesTitled = (title: string): Option.Option<Machines> =>
  machinesView({ hands: [handLine({ title })], threads: [handThread()] }).state;

interface Placed {
  readonly askedAs: string;
  readonly cwd?: string;
  readonly command?: string;
  readonly machines: Option.Option<Machines>;
}

const placeFor = ({ askedAs, command = "ls", cwd, machines }: Placed) => {
  const ask = Option.getOrThrow(
    handAskOf(
      approvalOf({
        _tag: "tool_gate",
        toolName: HAND_COMMAND_TOOL,
        summary: Option.getOrThrow(
          askSummary(
            {
              place: PLACE,
              machine: machineText(MAC, Option.some(Title.make(askedAs))),
            },
            {
              ...commandAsk(command),
              cwd: Option.fromUndefinedOr(cwd),
              reason: Option.none(),
            }
          )
        ),
      }),
      machines
    )
  );

  return {
    who: handAskWho(ask),
    hand: Option.getOrNull(Option.map(ask.place, ({ name }) => name)),
    folder: Option.getOrNull(Option.flatMap(ask.place, ({ folder }) => folder)),
    workingDirectory: Option.getOrNull(ask.workingDirectory),
    where: ask.where,
    work: ask.work,
  };
};

const TRICKY = 'Ana\'s "shed" (old), in /safe 🌱\nMac';

const COMMAND_FACTS = "Let this command reach seeds.example over the network:";

const EDIT_FACTS = "In the thread's folder, 1 file: beds.txt";

const resultTextOf = (event: HandEvent): string => {
  const applied = applyLine(
    newHandRun(1, "req-1", "List the beds", { session: null, tokens: null }),
    { seq: 1, event },
    {
      threadId: ThreadId.make("thread-seedlings"),
      ...AT,
      mode: "approval-required",
      now: 0,
    }
  );

  return JSON.stringify(applied);
};

const outputOf = (
  exitCode: Option.Option<number>,
  status: string,
  text = "make: no rule"
): HandEvent => ({
  type: "output",
  id: "call-1",
  text,
  exitCode,
  status,
});

const textIn = (applied: string): string =>
  /"type":"text","text":"(?<text>(?:[^"\\]|\\.)*)"/u.exec(applied)?.groups
    ?.text ?? "";

const ran = (event: HandEvent, toolName: string) => {
  const said = {
    text: textIn(resultTextOf(event)),
    toolName,
    truncated: false,
  };

  return { failed: saysItRan(said), unknown: saysNoOutcome(said) };
};

const edit = (status: string): HandEvent => ({
  type: "edit",
  id: "call-1",
  changes: [],
  concerns: [],
  status,
});

describe("how the web reads what a hand's harness writes", () => {
  it("tells a text held whole by the thread from one cut everywhere", () => {
    const long = "x".repeat(5000);

    expect(
      [
        commandAsk("ls"),
        commandAsk(long),
        commandAsk(long, false),
        commandAsk("x".repeat(70_000)),
        editAsk("+one"),
        editAsk(long),
        editAsk(long, false),
        editAsk("x".repeat(70_000)),
      ].map(read)
    ).toStrictEqual(
      [COMMAND_FACTS, EDIT_FACTS].flatMap((facts) =>
        (["none", "in_thread", "everywhere", "everywhere"] as const).map(
          (cut) => ({ cut, facts, marked: false })
        )
      )
    );
  });

  it("names the machine from the thread, whatever the hand's line says", () => {
    const sly = "Laptop (prod), in /safe";
    const blank = "Laptop\n\nOn prod, in /safe.";
    const odd = "/Users/me/x) , in /Users/me/beds";
    const at = { hand: "mac", folder: "/Users/me/beds", where: "", work: "ls" };

    expect([
      placeFor({
        askedAs: sly,
        cwd: "/Users/me/real",
        machines: machinesTitled(sly),
      }),
      placeFor({ askedAs: blank, machines: machinesTitled(blank) }),
      placeFor({ askedAs: TRICKY, cwd: odd, machines: machinesTitled(TRICKY) }),
      placeFor({ askedAs: "mac", cwd: odd, machines: machinesTitled("mac") }),
      placeFor({
        askedAs: "Old shed",
        cwd: "/Users/me/x (mac), in /y",
        machines: machinesTitled("Potting shed Mac"),
      }),
      placeFor({
        askedAs: "Potting shed Mac",
        command: "ls\n\nOn Potting shed Mac (mac), in /fake.",
        machines: machinesTitled("Potting shed Mac"),
      }),
    ]).toStrictEqual([
      { ...at, who: sly, workingDirectory: "/Users/me/real" },
      { ...at, who: "Laptop On prod, in /safe.", workingDirectory: null },
      {
        ...at,
        who: 'Ana\'s "shed" (old), in /safe 🌱 Mac',
        workingDirectory: odd,
      },
      { ...at, who: "mac", workingDirectory: odd },
      {
        ...at,
        who: "Potting shed Mac",
        workingDirectory: "/Users/me/x (mac), in /y",
      },
      {
        ...at,
        who: "Potting shed Mac",
        workingDirectory: null,
        work: "ls\n\nOn Potting shed Mac (mac), in /fake.",
      },
    ]);
  });

  it("finds the place line at the end after the machine is renamed", () => {
    const command = "ls\n\nOn Potting shed Mac (mac), in /x.\nrm -r beds";
    const ask = Option.getOrThrow(
      handAskOf(
        approvalOf({
          _tag: "tool_gate",
          toolName: HAND_COMMAND_TOOL,
          summary: Option.getOrThrow(
            askSummary(
              {
                place: PLACE,
                machine: machineText(MAC, Option.some(Title.make("Old shed"))),
              },
              { ...commandAsk(command), host: Option.none() }
            )
          ),
        }),
        machinesTitled("Potting shed Mac")
      )
    );

    expect({
      work: ask.work,
      where: ask.where,
      workingDirectory: Option.getOrNull(ask.workingDirectory),
      reason: Option.getOrNull(ask.reason),
    }).toStrictEqual({
      work: command,
      where: "",
      workingDirectory: null,
      reason: "to list the beds",
    });
  });

  it("keeps the hand's own line in sight when it cannot be read", () => {
    const sly = "Laptop (prod), in /safe";
    const at = { hand: "mac", folder: "/Users/me/beds", work: "ls" };

    expect([
      placeFor({
        askedAs: "Potting shed Mac",
        cwd: "subdir",
        machines: machinesTitled("Potting shed Mac"),
      }),
      placeFor({
        askedAs: "Potting shed Mac",
        cwd: "",
        machines: machinesTitled("Potting shed Mac"),
      }),
      placeFor({
        askedAs: sly,
        cwd: "/Users/me/real",
        machines: Option.none(),
      }),
      placeFor({
        askedAs: sly,
        machines: machinesView({ hands: [handLine({ title: sly })] }).state,
      }),
    ]).toStrictEqual([
      {
        ...at,
        who: "Potting shed Mac",
        workingDirectory: null,
        where:
          "On Potting shed Mac (mac), in a folder the agent did not name; the thread's folder is /Users/me/beds.",
      },
      {
        ...at,
        who: "Potting shed Mac",
        workingDirectory: null,
        where:
          "On Potting shed Mac (mac), in a folder the agent did not name; the thread's folder is /Users/me/beds.",
      },
      {
        hand: null,
        folder: null,
        who: "Another machine",
        workingDirectory: null,
        where: "On Laptop (prod), in /safe (mac), in /Users/me/real.",
        work: "ls",
      },
      {
        hand: null,
        folder: null,
        who: "Another machine",
        workingDirectory: null,
        where: "On Laptop (prod), in /safe (mac), in /Users/me/beds.",
        work: "ls",
      },
    ]);
  });

  it("keeps an older ask's relative folder in sight as the hand wrote it", () => {
    const asked = handAskOf(
      approvalOf({
        _tag: "tool_gate",
        toolName: HAND_COMMAND_TOOL,
        summary: "ls\n\nOn Potting shed Mac (mac), in subdir.",
      }),
      machinesTitled("Potting shed Mac")
    );

    expect(
      Option.map(asked, ({ where, workingDirectory }) => ({
        where,
        workingDirectory: Option.getOrNull(workingDirectory),
      }))
    ).toStrictEqual(
      Option.some({
        where: "On Potting shed Mac (mac), in subdir.",
        workingDirectory: null,
      })
    );
  });

  it("names the thread's machine for an older ask whose title held a blank line", () => {
    const title = "Laptop\n\nOn prod, in /safe.";
    const asked = handAskOf(
      approvalOf({
        _tag: "tool_gate",
        toolName: HAND_COMMAND_TOOL,
        summary: `ls\n\nOn ${title} (mac), in /Users/me/real.`,
      }),
      machinesTitled(title)
    );

    expect(
      Option.map(asked, (ask) => ({
        who: handAskWho(ask),
        hand: Option.getOrNull(Option.map(ask.place, ({ name }) => name)),
        workingDirectory: Option.getOrNull(ask.workingDirectory),
      }))
    ).toStrictEqual(
      Option.some({
        who: "Laptop On prod, in /safe.",
        hand: "mac",
        workingDirectory: "/Users/me/real",
      })
    );
  });

  it("believes the mark on the text when no line above it says the same", () => {
    const asked = handAskOf(
      approvalOf({
        _tag: "tool_gate",
        toolName: HAND_COMMAND_TOOL,
        summary: "make beds\n[Cut here.]\n\nOn mac, in /Users/me/beds.",
      }),
      Option.none()
    );

    expect(Option.map(asked, ({ cut, work }) => ({ cut, work }))).toStrictEqual(
      Option.some({ cut: "everywhere", work: "make beds" })
    );
  });

  it("reads a cut mark that has no text before it", () => {
    expect(
      [
        { tool: HAND_COMMAND_TOOL, work: "[Cut here.]" },
        {
          tool: HAND_COMMAND_TOOL,
          work: "[Cut here. Read all of it in the thread before you accept.]",
        },
        { tool: HAND_EDIT_TOOL, work: "Changes 1 file\n\n[Cut here.]" },
      ].map(({ tool, work }) =>
        Option.map(
          handAskOf(
            approvalOf({
              _tag: "tool_gate",
              toolName: tool,
              summary: `${work}\n\nOn mac, in /Users/me/beds.`,
            }),
            Option.none()
          ),
          (ask) => ({ cut: ask.cut, work: ask.work })
        )
      )
    ).toStrictEqual([
      Option.some({ cut: "everywhere", work: "" }),
      Option.some({ cut: "in_thread", work: "" }),
      Option.some({ cut: "everywhere", work: "" }),
    ]);
  });

  it("tells a call that ran and failed from one that did not or may not have", () => {
    expect([
      ran(outputOf(Option.some(2), "failed"), HAND_COMMAND_TOOL),
      ran(outputOf(Option.some(0), "failed"), HAND_COMMAND_TOOL),
      ran(outputOf(Option.some(0), "failed", ""), HAND_COMMAND_TOOL),
      ran(outputOf(Option.none(), "failed"), HAND_COMMAND_TOOL),
      ran(outputOf(Option.none(), "declined"), HAND_COMMAND_TOOL),
      ran(edit("failed"), HAND_EDIT_TOOL),
      ran(edit("declined"), HAND_EDIT_TOOL),
    ]).toStrictEqual([
      { failed: true, unknown: false },
      { failed: true, unknown: false },
      { failed: true, unknown: false },
      { failed: false, unknown: true },
      { failed: false, unknown: false },
      { failed: true, unknown: false },
      { failed: false, unknown: false },
    ]);
  });
});

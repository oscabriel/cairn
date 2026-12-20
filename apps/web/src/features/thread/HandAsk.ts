import type { RequestedApproval } from "@cairn/domain/aggregates/Approval";
import { machineText } from "@cairn/domain/HandStatus";
import type { ThreadId } from "@cairn/domain/Ids";
import { HAND_COMMAND_TOOL, HAND_EDIT_TOOL } from "@cairn/domain/Types";
import type { Machines } from "@cairn/domain/views/MachinesView";
import { Option } from "effect";

import { placesOfThreads } from "../machines/MachinePlace.ts";
import type { MachinePlace } from "../machines/MachinePlace.ts";
import { stringArg } from "./ToolPresentation.ts";
import type { ParsedEntry } from "./TranscriptParse.ts";

export type HandCut = "none" | "in_thread" | "everywhere";

export interface HandAsk {
  readonly tool: string;
  readonly place: Option.Option<MachinePlace>;
  readonly facts: string;
  readonly work: string;
  readonly cut: HandCut;
  readonly where: string;
  readonly workingDirectory: Option.Option<string>;
  readonly reason: Option.Option<string>;
}

const REASON_LEAD = "The agent's reason: ";

const CUT_MARKS: ReadonlyArray<readonly [string, HandCut]> = [
  ["[Cut here. Read all of it in the thread before you accept.]", "in_thread"],
  ["[Cut here.]", "everywhere"],
];

const NOT_WHOLE = /^Too long to show whole, here or in the thread\.?$/u;

const COMMAND_LEADS: ReadonlyArray<RegExp> = [
  /^Too long to show whole, here or in the thread\.\n/u,
  /^Let this command reach [^\n]+ over the network:\n/u,
  /^Type into a running command:\n/u,
];

const splitLeads = (
  text: string
): { readonly facts: string; readonly work: string } => {
  let facts = "";
  let work = text;

  for (const lead of COMMAND_LEADS) {
    const found = lead.exec(work)?.[0];

    if (found !== undefined) {
      facts += found;
      work = work.slice(found.length);
    }
  }

  return { facts: facts.trimEnd(), work };
};

interface PlaceSplit {
  readonly before: string;
  readonly line: string;
  readonly folder: Option.Option<string>;
  readonly said: string;
}

const placeAt = (summary: string, start: number, lead: string): PlaceSplit => {
  const rest = summary.slice(start);
  const lineEnd = rest.indexOf("\n", lead.length);
  const line = lineEnd === -1 ? rest : rest.slice(0, lineEnd);
  const folder = line.slice(lead.length);

  return {
    before: summary.slice(0, Math.max(0, start - 2)),
    line,
    folder:
      folder.startsWith("/") && folder.endsWith(".")
        ? Option.some(folder.slice(0, -1))
        : Option.none(),
    said: lineEnd === -1 ? "" : rest.slice(lineEnd + 1),
  };
};

const unplaced = (summary: string): PlaceSplit => {
  const tailAt = summary.lastIndexOf("\n\n");
  const tail = tailAt === -1 ? summary : summary.slice(tailAt + 2);
  const [line = "", ...rest] = tail.split("\n");

  return {
    before: tailAt === -1 ? "" : summary.slice(0, tailAt),
    line,
    folder: Option.none(),
    said: rest.join("\n"),
  };
};

const knownLeadOf = (
  summary: string,
  { name, title }: MachinePlace
): Option.Option<PlaceSplit> => {
  const lead = `On ${machineText(name, Option.some(title))}, in `;
  const tailAt = summary.lastIndexOf("\n\n");
  const at = tailAt === -1 ? 0 : tailAt + 2;

  return summary.slice(at).startsWith(lead)
    ? Option.some(placeAt(summary, at, lead))
    : Option.none();
};

const lastLeadOf = (
  summary: string,
  { name }: MachinePlace
): Option.Option<PlaceSplit> => {
  const tailAt = summary.lastIndexOf("\n\n");
  const at = tailAt === -1 ? 0 : tailAt + 2;
  const [line = ""] = summary.slice(at).split("\n");
  const bare = `On ${name}, in `;
  const named = line.indexOf(` (${name}), in `);

  if (line.startsWith(bare)) {
    return Option.some(placeAt(summary, at, bare));
  }

  return line.startsWith("On ") && named !== -1
    ? Option.some(
        placeAt(summary, at, line.slice(0, named + ` (${name}), in `.length))
      )
    : Option.none();
};

const splitPlace = (
  summary: string,
  place: Option.Option<MachinePlace>
): PlaceSplit =>
  Option.getOrElse(
    Option.flatMap(place, (known) =>
      Option.orElse(knownLeadOf(summary, known), () =>
        lastLeadOf(summary, known)
      )
    ),
    () => unplaced(summary)
  );

const splitWork = (
  tool: string,
  before: string
): { readonly facts: string; readonly work: string } => {
  if (tool !== HAND_EDIT_TOOL) {
    return splitLeads(before);
  }

  const factsEnd = before.indexOf("\n\n");

  return factsEnd === -1
    ? { facts: before, work: "" }
    : { facts: before.slice(0, factsEnd), work: before.slice(factsEnd + 2) };
};

const withoutCutMark = (
  text: string
): { readonly work: string; readonly cut: HandCut } => {
  const marked = CUT_MARKS.find(
    ([mark]) => text === mark || text.endsWith(`\n${mark}`)
  );

  return marked === undefined
    ? { work: text, cut: "none" }
    : {
        work: text.slice(0, Math.max(0, text.length - marked[0].length - 1)),
        cut: marked[1],
      };
};

const placeOfThread = (
  machines: Option.Option<Machines>,
  threadId: ThreadId
): Option.Option<MachinePlace> =>
  Option.fromUndefinedOr(placesOfThreads(machines).get(threadId));

const elsewhere = (
  place: MachinePlace,
  folder: Option.Option<string>
): Option.Option<string> =>
  Option.filter(folder, (said) => !Option.contains(place.folder, said));

export const handAskOf = (
  approval: RequestedApproval,
  machines: Option.Option<Machines>
): Option.Option<HandAsk> => {
  const { payload } = approval;

  if (payload._tag !== "tool_gate" || !isHandTool(payload.toolName)) {
    return Option.none();
  }

  const place = placeOfThread(machines, approval.threadId);
  const { before, folder, line, said } = splitPlace(payload.summary, place);
  const split = splitWork(payload.toolName, before);
  const { cut, work } = withoutCutMark(split.work);
  const facts = split.facts.split("\n");
  const saidNotWhole = facts.some((fact) => NOT_WHOLE.test(fact));

  return Option.some({
    tool: payload.toolName,
    place,
    facts: facts.filter((fact) => !NOT_WHOLE.test(fact)).join("\n"),
    work,
    cut: saidNotWhole ? "everywhere" : cut,
    where: Option.isSome(place) && Option.isSome(folder) ? "" : line,
    workingDirectory: Option.flatMap(place, (known) =>
      elsewhere(known, folder)
    ),
    reason:
      said === ""
        ? Option.none()
        : Option.some(
            said.startsWith(REASON_LEAD) ? said.slice(REASON_LEAD.length) : said
          ),
  });
};

export const isHandAsk = (approval: RequestedApproval): boolean =>
  Option.isSome(handAskOf(approval, Option.none()));

const WANTS: Readonly<Record<string, string>> = {
  [HAND_COMMAND_TOOL]: "wants to run a command",
  [HAND_EDIT_TOOL]: "wants to change files",
};

export const handAskWho = ({ place }: HandAsk): string =>
  Option.match(place, {
    onNone: () => "Another machine",
    onSome: ({ title }) => title,
  });

export const handAskWants = ({ tool }: HandAsk): string =>
  WANTS[tool] ?? "asks for approval";

export const handAskTitle = (ask: HandAsk): string =>
  `${handAskWho(ask)} ${handAskWants(ask)}`;

const WORK_ARG: Readonly<Record<string, string>> = {
  [HAND_COMMAND_TOOL]: "command",
  [HAND_EDIT_TOOL]: "diff",
};

export const isHandTool = (tool: string): boolean =>
  WORK_ARG[tool] !== undefined;

const EDIT_RAN = "The edit did not complete";

const COMMAND_UNFINISHED =
  /(?:\[ended with no exit code\]|, so it did not run\.|^The run ended before this did\.)\s*$/u;

export const saysItRan = ({
  text,
  toolName,
  truncated,
}: Pick<
  Extract<ParsedEntry, { readonly _tag: "ToolResult" }>,
  "text" | "toolName" | "truncated"
>): boolean => {
  if (truncated) {
    return true;
  }

  return toolName === HAND_COMMAND_TOOL
    ? !COMMAND_UNFINISHED.test(text)
    : toolName === HAND_EDIT_TOOL && text.startsWith(EDIT_RAN);
};

interface GatedCall {
  readonly callId: string;
  readonly tool: string;
  readonly work: string;
  readonly truncated: boolean;
}

const NO_EXIT_CODE = /\[ended with no exit code\]\s*$/u;

export const saysNoOutcome = ({
  text,
  toolName,
}: Pick<
  Extract<ParsedEntry, { readonly _tag: "ToolResult" }>,
  "text" | "toolName"
>): boolean => toolName === HAND_COMMAND_TOOL && NO_EXIT_CODE.test(text);

const gatedCallsOf = (
  entries: ReadonlyArray<ParsedEntry>
): ReadonlyArray<GatedCall> =>
  entries.flatMap((entry) =>
    entry._tag === "Assistant"
      ? entry.parts.flatMap((part) =>
          part._tag === "ToolCall" && WORK_ARG[part.name] !== undefined
            ? Option.toArray(
                Option.map(
                  stringArg(part.args, WORK_ARG[part.name] ?? ""),
                  (work) => ({
                    callId: part.callId,
                    tool: part.name,
                    work,
                    truncated: entry.truncated,
                  })
                )
              )
            : []
        )
      : []
  );

export interface HeldWork {
  readonly text: string;
  readonly whole: boolean;
}

export const heldWorkOf = (
  ask: HandAsk,
  entries: ReadonlyArray<ParsedEntry>
): Option.Option<HeldWork> => {
  if (ask.work === "") {
    return Option.none();
  }

  const settled = new Set(
    entries.flatMap((entry) =>
      entry._tag === "ToolResult" ? [entry.callId] : []
    )
  );
  const [held, ...others] = gatedCallsOf(entries).filter(
    ({ callId, tool, work }) =>
      tool === ask.tool && !settled.has(callId) && work.startsWith(ask.work)
  );

  return held === undefined || others.some(({ work }) => work !== held.work)
    ? Option.none()
    : Option.some({
        text: held.work,
        whole: ask.cut === "in_thread" && !held.truncated,
      });
};

const closedUnanswered = ({ status }: RequestedApproval): boolean =>
  status === "cancelled" || status === "expired";

export const unansweredCallsOf = (
  entries: ReadonlyArray<ParsedEntry>,
  approvals: ReadonlyArray<RequestedApproval>
): ReadonlySet<string> => {
  const asks = approvals.flatMap((approval) =>
    Option.toArray(
      Option.map(handAskOf(approval, Option.none()), (ask) => ({
        ask,
        approval,
      }))
    )
  );

  if (!asks.some(({ approval }) => closedUnanswered(approval))) {
    return new Set();
  }

  const calls = gatedCallsOf(entries);

  return new Set(
    calls.flatMap((call) => {
      const alike = calls.filter(
        ({ tool, work }) => tool === call.tool && work === call.work
      );
      const asked = asks.filter(
        ({ ask }) =>
          ask.cut === "none" && ask.tool === call.tool && ask.work === call.work
      );
      const paired = asked[alike.indexOf(call)];

      return alike.length === asked.length &&
        paired !== undefined &&
        closedUnanswered(paired.approval)
        ? [call.callId]
        : [];
    })
  );
};

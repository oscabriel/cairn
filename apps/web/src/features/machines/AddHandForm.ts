import { DiscoverHandRequest, HandDiscovery } from "@cairn/domain/HandRequests";
import { HandStatus } from "@cairn/domain/HandStatus";
import { BrainId } from "@cairn/domain/Ids";
import { HandName } from "@cairn/domain/Types";
import { Option, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING,
  TOUCH_INPUT_TEXT,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { fieldDefaults, TextField } from "../../kit/Field.ts";
import {
  DiscoverHand,
  ProbeHand,
  RegisterHand,
} from "../../queries/HandCalls.ts";
import {
  decodeHandName,
  decodeHandTitle,
  EMPTY_HAND_DRAFT,
  HAND_FIELD_EXAMPLE,
  HAND_FIELD_HINT,
  HAND_FIELD_HOLDS,
  HAND_FIELD_LABEL,
  handConfigOfDraft,
  HandDraft,
  HandField,
  handFieldProblem,
} from "./HandFields.ts";
import {
  CODE_TEXT,
  handFailureText,
  press,
  problemLine,
  refusalCodeOf,
  statusRow,
  TOUCH_CONTROLS,
} from "./MachineParts.ts";
import {
  agentStatus,
  HOST_REACH,
  reachStatus,
  runtimeStatus,
  statusAdvice,
  systemText,
} from "./MachineStatus.ts";

export const AddHandMessage = UiSchema.TaggedEnum({
  UpdatedField: { field: HandField, text: Schema.String },
  ClickedFind: {},
  Found: { discovery: HandDiscovery },
  FindFailed: { reason: Schema.String },
  ToggledAdvanced: { open: Schema.Boolean },
  ClickedCheck: {},
  Checked: { status: HandStatus, draft: HandDraft },
  CheckFailed: { reason: Schema.String },
  ClickedAdd: {},
  Added: { name: HandName },
  AddFailed: {
    field: Schema.Option(HandField),
    reason: Schema.String,
    draft: HandDraft,
  },
  ClickedCancel: {},
});

export type AddHandMessage = typeof AddHandMessage.Type;

export const AddHandEvents = UiSchema.TaggedEnum({
  Added: { name: HandName },
  Cancelled: {},
});

export const AddHandProps = Schema.Struct({
  brainId: BrainId,
  taken: Schema.Array(HandName),
});

const Step = Schema.Literals(["add", "check", "find"]);

type Step = typeof Step.Type;

export const AddHandModel = Schema.Struct({
  draft: HandDraft,
  found: Schema.Option(HandDiscovery),
  advanced: Schema.Boolean,
  checked: Schema.Option(HandStatus),
  refusals: Schema.Record(Schema.String, Schema.String),
  error: Schema.Option(Schema.String),
  running: Schema.Option(Step),
});

export type AddHandModel = typeof AddHandModel.Type;

const AddHandDef = Html.component({
  name: "AddHandForm",
  props: AddHandProps,
  model: AddHandModel,
  message: AddHandMessage,
  events: AddHandEvents,
});

const REFUSED_FIELD: Readonly<Record<string, HandField>> = {
  hand_exists: "name",
  hand_name_taken: "name",
  hand_removed: "name",
  hand_unreachable: "host",
  hand_untrusted: "host",
  hand_unknown: "host",
};

const CONNECTION_FIELDS: ReadonlyArray<HandField> = [
  "host",
  "runtime",
  "agent",
  "home",
];

const sameConnection = (left: HandDraft, right: HandDraft): boolean =>
  CONNECTION_FIELDS.every(
    (field) => left[field].trim() === right[field].trim()
  );

const RefusedInput = Html.ref("AddHandForm.refusedInput", "input");

const Outcome = Html.ref("AddHandForm.outcome", "div");

const showOutcome = HtmlCommand.scrollIntoView(Outcome, () => Component.noop, {
  block: "nearest",
});

const decodeDiscoverRequest = Schema.decodeOption(DiscoverHandRequest);

const PROGRAMS = ["runtime", "agent"] as const;

type Program = (typeof PROGRAMS)[number];

const FOUND_KEY = { runtime: "runtimes", agent: "agents" } as const;

const PROGRAM_NAME: Readonly<Record<Program, string>> = {
  runtime: "Runtime",
  agent: "Codex",
};

const MISSING_TEXT: Readonly<Record<Program, string>> = {
  runtime:
    "No Node or Bun that can run Cairn's program was found there. Enter its path under Advanced.",
  agent: "Codex was not found there. Enter its path under Advanced.",
};

export const foundOf = (model: AddHandModel): Option.Option<HandDiscovery> =>
  Option.filter(model.found, ({ host }) => host === model.draft.host.trim());

export const needsPaths = (discovery: HandDiscovery): boolean =>
  discovery.reach === "reachable" &&
  (Option.isSome(discovery.detail) ||
    PROGRAMS.some((program) => discovery[FOUND_KEY[program]].length === 0));

const filledWith = (
  draft: HandDraft,
  before: Option.Option<HandDiscovery>,
  found: HandDiscovery,
  program: Program
): string => {
  const typed = draft[program];
  const suggested = Option.exists(before, (earlier) =>
    earlier[FOUND_KEY[program]].includes(typed)
  );

  return found[FOUND_KEY[program]][0] ?? (suggested ? "" : typed);
};

export const draftWith = (
  draft: HandDraft,
  before: Option.Option<HandDiscovery>,
  found: HandDiscovery
): HandDraft =>
  found.reach === "reachable"
    ? {
        ...draft,
        runtime: filledWith(draft, before, found, "runtime"),
        agent: filledWith(draft, before, found, "agent"),
      }
    : draft;

const isReached = ({ checked }: AddHandModel): boolean =>
  Option.exists(checked, ({ reach }) => reach === "reachable");

const withoutRefusals = (
  refusals: AddHandModel["refusals"],
  fields: ReadonlyArray<string>
): AddHandModel["refusals"] =>
  Object.fromEntries(
    Object.entries(refusals).filter(([field]) => !fields.includes(field))
  );

export const registrationOf = (
  model: AddHandModel,
  taken: ReadonlySet<string>
) =>
  Option.isSome(handFieldProblem("name", model.draft.name, taken)) ||
  Object.keys(model.refusals).length > 0
    ? Option.none()
    : Option.filter(
        Option.all({
          name: decodeHandName(model.draft.name.trim()),
          title: decodeHandTitle(model.draft.title.trim()),
          config: handConfigOfDraft(model.draft),
        }),
        () => isReached(model)
      );

const handleFind = AddHandDef.update("ClickedFind", ($) => {
  if (Option.isSome($.model.running)) {
    return $.model;
  }

  return Option.match(
    decodeDiscoverRequest({ host: $.model.draft.host.trim() }),
    {
      onNone: () =>
        $.evolve({ error: Option.some("Enter the SSH host first.") }),
      onSome: (request) =>
        $.evolve({
          error: Option.none(),
          checked: Option.none(),
          refusals: (refusals) => withoutRefusals(refusals, CONNECTION_FIELDS),
          running: Option.some("find"),
        }).run(
          DiscoverHand.make({ brainId: $.props.brainId, request }).pipe(
            Command.match({
              onSuccess: (discovery) => AddHandMessage.Found({ discovery }),
              onFailure: (failure) =>
                AddHandMessage.FindFailed({ reason: handFailureText(failure) }),
            })
          )
        ),
    }
  );
});

const handleFound = AddHandDef.update("Found", ($, { discovery }) =>
  discovery.host === $.model.draft.host.trim()
    ? $.evolve({
        running: Option.none(),
        found: Option.some(discovery),
        draft: (draft) => draftWith(draft, $.model.found, discovery),
        advanced: (open) => open || needsPaths(discovery),
      })
    : $.evolve({ running: Option.none() })
);

const handleCheck = AddHandDef.update("ClickedCheck", ($) => {
  const { draft, running } = $.model;

  if (Option.isSome(running)) {
    return $.model;
  }

  return Option.match(handConfigOfDraft(draft), {
    onNone: () =>
      $.evolve({
        error: Option.some(
          "Find the programs on this machine first, or enter their paths under Advanced."
        ),
      }),
    onSome: (request) =>
      $.evolve({
        error: Option.none(),
        checked: Option.none(),
        refusals: (refusals) => withoutRefusals(refusals, CONNECTION_FIELDS),
        running: Option.some("check"),
      }).run(
        ProbeHand.make({ brainId: $.props.brainId, request }).pipe(
          Command.match({
            onSuccess: ({ status }) =>
              AddHandMessage.Checked({ status, draft }),
            onFailure: (failure) =>
              AddHandMessage.CheckFailed({ reason: handFailureText(failure) }),
          })
        )
      ),
  });
});

const handleChecked = AddHandDef.update("Checked", ($, { status, draft }) => {
  const next = $.evolve({ running: Option.none() });

  return sameConnection(draft, $.model.draft)
    ? next
        .evolve({
          checked: Option.some(status),
          found: (found) =>
            status.reach === "reachable" ? found : Option.none(),
        })
        .run(showOutcome)
    : next;
});

const handleUpdated = AddHandDef.update(
  "UpdatedField",
  ($, { field, text }) => {
    const draft = { ...$.model.draft, [field]: text };

    return $.evolve({
      draft,
      checked: (checked) =>
        sameConnection(draft, $.model.draft) ? checked : Option.none(),
      refusals: (refusals) => withoutRefusals(refusals, [field]),
      error: Option.none(),
    });
  }
);

const handleAddFailed = AddHandDef.update(
  "AddFailed",
  ($, { field, reason, draft }) => {
    const next = $.evolve({ running: Option.none() });

    if (Option.isNone(field)) {
      return next.evolve({ error: Option.some(reason) }).run(showOutcome);
    }

    const refused = field.value;

    return draft[refused].trim() === $.model.draft[refused].trim()
      ? next
          .evolve({
            checked: (checked) =>
              CONNECTION_FIELDS.includes(refused) ? Option.none() : checked,
            found: (found) => (refused === "host" ? Option.none() : found),
            refusals: { [refused]: reason },
          })
          .run(HtmlCommand.focus(RefusedInput, () => Component.noop))
      : next;
  }
);

const handleAdd = AddHandDef.update("ClickedAdd", ($) => {
  if (Option.isSome($.model.running)) {
    return $.model;
  }

  return Option.match(registrationOf($.model, new Set($.props.taken)), {
    onNone: () => $.model,
    onSome: ({ name, title, config }) =>
      $.evolve({
        error: Option.none(),
        running: Option.some("add"),
      }).run(
        RegisterHand.make({
          brainId: $.props.brainId,
          request: { name, title, ...config },
        }).pipe(
          Command.match({
            onSuccess: () => AddHandMessage.Added({ name }),
            onFailure: (failure) =>
              AddHandMessage.AddFailed({
                field: Option.fromUndefinedOr(
                  REFUSED_FIELD[refusalCodeOf(failure)]
                ),
                reason: handFailureText(failure),
                draft: $.model.draft,
              }),
          })
        )
      ),
  });
});

const STEP_MESSAGE: Readonly<Record<Step, AddHandMessage>> = {
  add: AddHandMessage.ClickedAdd(),
  check: AddHandMessage.ClickedCheck(),
  find: AddHandMessage.ClickedFind(),
};

const nextStepOf = (model: AddHandModel): Step => {
  if (isReached(model)) {
    return "add";
  }

  return Option.isSome(handConfigOfDraft(model.draft)) ? "check" : "find";
};

const handField = (
  h: Html.H<AddHandMessage>,
  model: AddHandModel,
  taken: ReadonlySet<string>,
  field: HandField
) =>
  TextField(h, {
    ...fieldDefaults(
      `add-hand-${field}`,
      HAND_FIELD_LABEL[field],
      model.draft[field],
      (text) => AddHandMessage.UpdatedField({ field, text })
    ),
    holds: HAND_FIELD_HOLDS[field],
    enter: Option.some("go"),
    placeholder: Option.some(HAND_FIELD_EXAMPLE[field]),
    hint: Option.some(HAND_FIELD_HINT[field]),
    error: Option.orElse(
      handFieldProblem(field, model.draft[field], taken),
      () => Option.fromUndefinedOr(model.refusals[field])
    ),
    keepsOutOfPasswordManagers: true,
    inputRef:
      model.refusals[field] === undefined
        ? Option.none()
        : Option.some(RefusedInput),
  });

const programPicker = (
  h: Html.H<AddHandMessage>,
  program: Program,
  paths: ReadonlyArray<string>,
  picked: string
) =>
  h.select
    .attrs({
      "aria-label": `${PROGRAM_NAME[program]} to use`,
      name: `found-${program}`,
    })
    .class(
      classNames(
        "h-8 w-full min-w-0 rounded-(--radius-small) bg-select-2 px-2 font-(family-name:--font-code) text-ink-1 hover:bg-select-3 pointer-coarse:min-h-(--hit-target)",
        FOCUS_RING,
        FEEDBACK_MOTION,
        TOUCH_INPUT_TEXT
      ),
      TYPE.small
    )
    .value(picked)
    .on("change", ({ value }) =>
      AddHandMessage.UpdatedField({ field: program, text: value })
    )
    .children(
      !paths.includes(picked) &&
        h.option
          .key("typed")
          .attr("value", picked)
          .selected(true)
          .children(picked === "" ? "Choose one" : picked),
      paths.map((path) =>
        h.option
          .key(path)
          .attr("value", path)
          .selected(path === picked)
          .children(path)
      )
    );

const foundProgram = (
  h: Html.H<AddHandMessage>,
  program: Program,
  paths: ReadonlyArray<string>,
  picked: string
) => {
  const [first] = paths;

  if (first === undefined) {
    return statusRow(
      h,
      `found-${program}`,
      PROGRAM_NAME[program],
      { tone: "waiting", mark: "warning", word: "Not found" },
      Option.some(MISSING_TEXT[program])
    );
  }

  return h.div
    .attr("data-slot", `found-${program}`)
    .class(
      "flex min-w-0 flex-wrap items-start gap-x-(--space-2) gap-y-(--space-1)",
      TYPE.small
    )
    .children(
      h.dt
        .class("flex min-h-6 w-20 shrink-0 items-center text-ink-3")
        .children(PROGRAM_NAME[program]),
      h.dd
        .class("flex min-h-6 min-w-0 flex-1 basis-52 items-center text-ink-2")
        .children(
          paths.length === 1
            ? h.span
                .class("min-w-0", CODE_TEXT)
                .children(picked === "" ? first : picked)
            : programPicker(h, program, paths, picked)
        )
    );
};

const foundResult = (
  h: Html.H<AddHandMessage>,
  discovery: HandDiscovery,
  draft: HandDraft
) =>
  h.div
    .attrs({ role: "status", "data-slot": "hand-found" })
    .class(
      "flex min-w-0 flex-col gap-(--space-2) rounded-(--radius-medium) bg-select-1 p-(--space-3)"
    )
    .children(
      h.dl
        .class("flex flex-col gap-(--space-2)")
        .children(
          statusRow(
            h,
            "found-reach",
            "SSH",
            HOST_REACH[discovery.reach],
            discovery.reach === "reachable"
              ? systemText(discovery)
              : discovery.detail
          ),
          discovery.reach === "reachable" &&
            PROGRAMS.map((program) =>
              foundProgram(
                h,
                program,
                discovery[FOUND_KEY[program]],
                draft[program]
              )
            )
        ),
      discovery.reach === "reachable" &&
        Option.isSome(discovery.detail) &&
        h.p
          .attr("data-slot", "found-cut")
          .class("text-ink-2 [overflow-wrap:anywhere]", TYPE.small)
          .children(`${discovery.detail.value} Check the paths under Advanced.`)
    );

const checkResult = (h: Html.H<AddHandMessage>, status: HandStatus) =>
  h.div
    .attrs({ role: "status", "data-slot": "hand-check-result" })
    .class(
      "flex min-w-0 flex-col gap-(--space-2) rounded-(--radius-medium) bg-select-1 p-(--space-3)"
    )
    .children(
      h.dl.class("flex flex-col gap-(--space-2)").children(
        statusRow(
          h,
          "check-reach",
          "SSH",
          reachStatus(status),
          Option.orElse(status.detail, () => systemText(status))
        ),
        status.reach === "reachable" &&
          statusRow(
            h,
            "check-runtime",
            "Runtime",
            runtimeStatus(status.runtime)
          ),
        status.reach === "reachable" &&
          statusRow(h, "check-agent", "Codex", agentStatus(status.agent))
      ),
      statusAdvice(status).map((text) =>
        h.p.key(text).class("text-ink-2", TYPE.small).children(text)
      )
    );

export const AddHandFormNoDeps = AddHandDef.make({
  init: () => ({
    draft: EMPTY_HAND_DRAFT,
    found: Option.none(),
    advanced: false,
    checked: Option.none(),
    refusals: {},
    error: Option.none(),
    running: Option.none(),
  }),
  update: {
    UpdatedField: handleUpdated,
    ClickedFind: handleFind,
    Found: handleFound,
    FindFailed: ($, { reason }) =>
      $.evolve({ running: Option.none(), error: Option.some(reason) }).run(
        showOutcome
      ),
    ToggledAdvanced: ($, { open }) => $.evolve({ advanced: open }),
    ClickedCheck: handleCheck,
    Checked: handleChecked,
    CheckFailed: ($, { reason }) =>
      $.evolve({ running: Option.none(), error: Option.some(reason) }).run(
        showOutcome
      ),
    ClickedAdd: handleAdd,
    Added: ($, { name }) =>
      $.evolve({ running: Option.none() }).emit(AddHandEvents.Added({ name })),
    AddFailed: handleAddFailed,
    ClickedCancel: ($) => $.emit(AddHandEvents.Cancelled()),
  },
  view: (h, model) => {
    const taken = new Set<string>(h.props.taken);
    const registration = registrationOf(model, taken);
    const found = foundOf(model);
    const step = nextStepOf(model);
    const runs = (each: Step) => Option.contains(model.running, each);
    const waits = (each: Step) => Option.isSome(model.running) && !runs(each);

    return h.form
      .attr("data-slot", "add-hand")
      .class("flex min-w-0 flex-col gap-(--space-3)", TOUCH_CONTROLS)
      .on("submit", STEP_MESSAGE[step], { preventDefault: true })
      .children(
        h.p
          .class("text-ink-2", TYPE.small)
          .children(
            "The brain reaches this machine over the SSH you already have, and runs work there with the Codex that is signed in on it."
          ),
        handField(h, model, taken, "title"),
        handField(h, model, taken, "name"),
        handField(h, model, taken, "host"),
        h.div.children(
          press(
            h,
            runs("find") ? "Looking on this machine" : "Find on this machine",
            AddHandMessage.ClickedFind(),
            {
              variant: step === "find" ? "primary" : "secondary",
              busy: runs("find"),
              disabled:
                waits("find") ||
                Option.isNone(
                  decodeDiscoverRequest({ host: model.draft.host.trim() })
                ),
            }
          )
        ),
        Option.isSome(found) && foundResult(h, found.value, model.draft),
        h.details
          .attr("data-slot", "add-hand-advanced")
          .open(model.advanced)
          .on("toggle", ({ open }) => AddHandMessage.ToggledAdvanced({ open }))
          .class("flex flex-col")
          .children(
            h.summary
              .class(
                classNames(
                  "flex cursor-pointer items-center rounded-(--radius-small) text-ink-2",
                  FOCUS_RING
                ),
                TYPE.ui,
                WEIGHT_MEDIUM
              )
              .children("Advanced"),
            h.div
              .class("flex flex-col gap-(--space-3) pt-(--space-2)")
              .children(
                handField(h, model, taken, "runtime"),
                handField(h, model, taken, "agent"),
                handField(h, model, taken, "home")
              )
          ),
        (Option.isSome(model.checked) || Option.isSome(model.error)) &&
          h.div
            .ref(Outcome)
            .class("flex min-w-0 scroll-m-4 flex-col gap-(--space-3)")
            .children(
              Option.isSome(model.checked) &&
                checkResult(h, model.checked.value),
              problemLine(h, "add-hand-error", model.error)
            ),
        h.input.attrs({ type: "submit", hidden: "", tabindex: "-1" }),
        h.div
          .class("flex flex-wrap items-center justify-end gap-(--space-2)")
          .children(
            press(h, "Cancel", AddHandMessage.ClickedCancel(), {
              variant: "ghost",
            }),
            press(
              h,
              runs("check") ? "Checking connection" : "Check connection",
              AddHandMessage.ClickedCheck(),
              {
                variant: step === "check" ? "primary" : "secondary",
                busy: runs("check"),
                disabled:
                  waits("check") ||
                  Option.isNone(handConfigOfDraft(model.draft)),
              }
            ),
            press(
              h,
              runs("add") ? "Adding machine" : "Add machine",
              AddHandMessage.ClickedAdd(),
              {
                variant: step === "add" ? "primary" : "secondary",
                busy: runs("add"),
                disabled: waits("add") || Option.isNone(registration),
              }
            )
          )
      );
  },
});

import path from "node:path";

import {
  ChangedFilePath,
  checkpointRefOf,
  CheckpointTurn,
  CommitId,
} from "@cairn/domain/aggregates/Checkpoint";
import type { ChangedFile } from "@cairn/domain/aggregates/Checkpoint";
import type { ThreadId } from "@cairn/domain/Ids";
import { NonNegativeInt } from "@cairn/domain/Types";
import type { ChangedFiles } from "@cairn/domain/views/ChangedFilesView";
import { Duration, Effect, Option, Schema } from "effect";

import {
  checkpointGitEnvironment,
  parseNumstat,
  snapshotFolder,
} from "../ports/CheckpointPortLive.ts";
import { failureLine, firstLine, runGit, runGitCapped } from "../ports/Git.ts";

export const PATCH_BYTE_LIMIT = 256 * 1024;

export const CHANGES_TIMEOUT = Duration.seconds(30);

export const PATH_LIMIT = 4096;

export const TreeId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u)
).pipe(Schema.brand("TreeId"));

export type TreeId = typeof TreeId.Type;

export const DiffEnd = Schema.Union([
  Schema.TaggedStruct("Checkpoint", { turn: CheckpointTurn }),
  Schema.TaggedStruct("WorkingTree", { tree: TreeId }),
]);

export type DiffEnd = typeof DiffEnd.Type;

export const DiffRange = Schema.Struct({ from: CheckpointTurn, to: DiffEnd });

export type DiffRange = typeof DiffRange.Type;

export const ChangeKind = Schema.Literals(["text", "binary", "generated"]);

export type ChangeKind = typeof ChangeKind.Type;

export const ChangedEntry = Schema.Struct({
  path: ChangedFilePath,
  kind: ChangeKind,
  added: Schema.OptionFromNullOr(NonNegativeInt),
  removed: Schema.OptionFromNullOr(NonNegativeInt),
});

export type ChangedEntry = typeof ChangedEntry.Type;

export const CheckpointMark = Schema.Struct({
  turn: CheckpointTurn,
  at: Schema.DateTimeUtcFromString,
  captured: Schema.Boolean,
  files: NonNegativeInt,
});

export type CheckpointMark = typeof CheckpointMark.Type;

export const ChangesSummary = Schema.Struct({
  checkpoints: Schema.Array(CheckpointMark),
  range: Schema.OptionFromNullOr(DiffRange),
  files: Schema.Array(ChangedEntry),
  omittedFiles: NonNegativeInt,
});

export type ChangesSummary = typeof ChangesSummary.Type;

export const FilePatch = Schema.Struct({
  path: ChangedFilePath,
  kind: ChangeKind,
  patch: Schema.String,
  truncated: Schema.Boolean,
});

export type FilePatch = typeof FilePatch.Type;

export const ChangesRefusal = Schema.Literals([
  "bad_request",
  "outside_folder",
  "not_a_repository",
  "no_checkpoint",
  "workspace_ignored",
  "git_failed",
  "unavailable",
]);

export type ChangesRefusal = typeof ChangesRefusal.Type;

export class ChangesRefused extends Schema.TaggedError<ChangesRefused>()(
  "ChangesRefused",
  {
    reason: ChangesRefusal,
    message: Schema.String,
  }
) {}

export type DiffFrom =
  | { readonly _tag: "Base" }
  | { readonly _tag: "Latest" }
  | { readonly _tag: "Before" }
  | { readonly _tag: "Turn"; readonly turn: CheckpointTurn };

export type DiffTo =
  | { readonly _tag: "Latest" }
  | { readonly _tag: "Turn"; readonly turn: CheckpointTurn }
  | { readonly _tag: "WorkingTree" }
  | { readonly _tag: "Tree"; readonly tree: TreeId };

export interface ChangesRequest {
  readonly from: DiffFrom;
  readonly to: DiffTo;
  readonly ignoreWhitespace: boolean;
}

const decodeTurn = Schema.decodeUnknownOption(
  Schema.FiniteFromString.pipe(Schema.decodeTo(CheckpointTurn))
);

const decodeTree = Schema.decodeUnknownOption(TreeId);

const decodeCommit = Schema.decodeOption(CommitId);

const TREE_PREFIX = "tree:";

export const parseDiffFrom = (
  raw: Option.Option<string>
): Option.Option<DiffFrom> =>
  Option.match(raw, {
    onNone: () => Option.some<DiffFrom>({ _tag: "Before" }),
    onSome: (value) => {
      if (value === "base") {
        return Option.some<DiffFrom>({ _tag: "Base" });
      }

      if (value === "latest") {
        return Option.some<DiffFrom>({ _tag: "Latest" });
      }

      return Option.map(decodeTurn(value), (turn): DiffFrom => ({
        _tag: "Turn",
        turn,
      }));
    },
  });

export const parseDiffTo = (
  raw: Option.Option<string>
): Option.Option<DiffTo> =>
  Option.match(raw, {
    onNone: () => Option.some<DiffTo>({ _tag: "Latest" }),
    onSome: (value) => {
      if (value === "latest") {
        return Option.some<DiffTo>({ _tag: "Latest" });
      }

      if (value === "worktree") {
        return Option.some<DiffTo>({ _tag: "WorkingTree" });
      }

      if (value.startsWith(TREE_PREFIX)) {
        return Option.map(
          decodeTree(value.slice(TREE_PREFIX.length)),
          (tree): DiffTo => ({ _tag: "Tree", tree })
        );
      }

      return Option.map(decodeTurn(value), (turn): DiffTo => ({
        _tag: "Turn",
        turn,
      }));
    },
  });

const GENERATED =
  /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|composer\.lock|Gemfile\.lock|go\.sum|flake\.lock)$|\.min\.(?:js|css)$|\.map$/u;

export const changeKindOf = (file: ChangedFile): ChangeKind => {
  if (Option.isNone(file.added) || Option.isNone(file.removed)) {
    return "binary";
  }

  return GENERATED.test(file.path) ? "generated" : "text";
};

export const folderRelative = (
  root: string,
  requested: string
): Option.Option<string> => {
  if (
    requested === "" ||
    requested.includes("\0") ||
    requested.length > PATH_LIMIT
  ) {
    return Option.none();
  }

  const absolute = path.resolve(root, requested);
  const relative = path.relative(root, absolute);

  return relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
    ? Option.none()
    : Option.some(relative.split(path.sep).join("/"));
};

const refused = (reason: ChangesRefusal, message: string) =>
  new ChangesRefused({ reason, message });

const gitRefused = (operation: string, detail: string) =>
  refused(
    "git_failed",
    `git ${operation} failed in the thread's folder: ${detail}. Nothing was changed; try again.`
  );

export const DIFF_FLAGS: ReadonlyArray<string> = [
  "--no-color",
  "--no-renames",
  "--no-ext-diff",
  "--no-textconv",
  "--relative",
];

export const gitIn = Effect.fnUntraced(
  function* (cwd: string, args: ReadonlyArray<string>) {
    return yield* runGit(cwd, args, yield* checkpointGitEnvironment({}));
  },
  (effect, _cwd, args) =>
    effect.pipe(
      Effect.catchTag("PlatformError", (cause) =>
        Effect.fail(gitRefused(args[0] ?? "git", cause.message))
      )
    )
);

const isRepository = Effect.fnUntraced(function* (cwd: string) {
  const result = yield* gitIn(cwd, ["rev-parse", "--is-inside-work-tree"]);

  return result.exitCode === 0 && firstLine(result.stdout) === "true";
});

const commitOfTurn = Effect.fnUntraced(function* (
  cwd: string,
  threadId: ThreadId,
  turn: CheckpointTurn
) {
  const result = yield* gitIn(cwd, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${checkpointRefOf(threadId, turn)}^{commit}`,
  ]);
  const commit =
    result.exitCode === 0
      ? decodeCommit(firstLine(result.stdout))
      : Option.none<CommitId>();

  if (Option.isNone(commit)) {
    return yield* refused(
      "no_checkpoint",
      `Run ${String(turn)} of this thread has no checkpoint in its folder. Pick another run.`
    );
  }

  return commit.value;
});

const isTree = Effect.fnUntraced(function* (cwd: string, tree: TreeId) {
  const result = yield* gitIn(cwd, ["cat-file", "-t", tree]);

  return result.exitCode === 0 && firstLine(result.stdout) === "tree";
});

const capturedTurns = (
  view: Option.Option<ChangedFiles>
): ReadonlyArray<CheckpointTurn> =>
  Option.match(view, {
    onNone: () => [],
    onSome: ({ turns }) =>
      turns
        .filter((line) => line.capture._tag === "Captured")
        .map((line) => line.turn),
  });

export const marksOf = (
  view: Option.Option<ChangedFiles>
): ReadonlyArray<CheckpointMark> =>
  Option.match(view, {
    onNone: () => [],
    onSome: ({ turns }) =>
      turns.map((line) => ({
        turn: line.turn,
        at: line.at,
        captured: line.capture._tag === "Captured",
        files:
          line.capture._tag === "Captured"
            ? line.capture.files.length + line.capture.omittedFiles
            : 0,
      })),
  });

const noCheckpoint = () =>
  refused(
    "no_checkpoint",
    "This thread has no checkpoint yet. Its first is captured when it launches in a git folder."
  );

const latestOf = (
  view: Option.Option<ChangedFiles>
): Effect.Effect<CheckpointTurn, ChangesRefused> =>
  Effect.fromOption(Option.fromUndefinedOr(capturedTurns(view).at(-1))).pipe(
    Effect.mapError(noCheckpoint)
  );

const resolveFrom = (
  view: Option.Option<ChangedFiles>,
  from: DiffFrom,
  to: Option.Option<CheckpointTurn>
): Effect.Effect<CheckpointTurn, ChangesRefused> => {
  if (from._tag === "Turn") {
    return Effect.succeed(from.turn);
  }

  if (from._tag === "Latest") {
    return latestOf(view);
  }

  if (from._tag === "Base") {
    return Option.match(
      Option.flatMap(view, (shown) => shown.baseline),
      {
        onNone: () => Effect.fail(noCheckpoint()),
        onSome: (baseline) => Effect.succeed(baseline.turn),
      }
    );
  }

  const before = Option.fromUndefinedOr(
    capturedTurns(view).findLast((turn) =>
      Option.match(to, { onNone: () => true, onSome: (end) => turn < end })
    )
  );

  return Option.match(
    Option.orElse(before, () => to),
    {
      onNone: () => latestOf(view),
      onSome: Effect.succeed,
    }
  );
};

interface ResolvedRange {
  readonly range: DiffRange;
  readonly from: CommitId;
  readonly to: string;
}

const resolveTo = Effect.fnUntraced(function* (
  cwd: string,
  view: Option.Option<ChangedFiles>,
  to: DiffTo
) {
  if (to._tag === "Turn") {
    return Option.some(to.turn);
  }

  if (to._tag === "Latest") {
    return Option.some(yield* latestOf(view));
  }

  if (to._tag === "Tree" && !(yield* isTree(cwd, to.tree))) {
    return yield* refused(
      "bad_request",
      "That working-tree snapshot is not in this folder. Load the uncommitted changes again."
    );
  }

  return Option.none<CheckpointTurn>();
});

const workingTreeOf = Effect.fnUntraced(
  function* (cwd: string) {
    const tree = yield* snapshotFolder(cwd);

    if (Option.isNone(tree)) {
      return yield* refused(
        "workspace_ignored",
        "This folder is ignored by git, so its uncommitted changes cannot be listed."
      );
    }

    return TreeId.make(tree.value);
  },
  (effect) =>
    effect.pipe(
      Effect.catchTag("CheckpointGitFailed", (failure) =>
        Effect.fail(gitRefused(failure.operation, failure.detail))
      )
    )
);

const resolveRange = Effect.fnUntraced(function* (
  cwd: string,
  threadId: ThreadId,
  view: Option.Option<ChangedFiles>,
  request: ChangesRequest
) {
  const toTurn = yield* resolveTo(cwd, view, request.to);
  const fromTurn = yield* resolveFrom(view, request.from, toTurn);
  const from = yield* commitOfTurn(cwd, threadId, fromTurn);

  if (Option.isSome(toTurn)) {
    return {
      range: {
        from: fromTurn,
        to: { _tag: "Checkpoint", turn: toTurn.value },
      },
      from,
      to: yield* commitOfTurn(cwd, threadId, toTurn.value),
    } satisfies ResolvedRange;
  }

  const tree =
    request.to._tag === "Tree" ? request.to.tree : yield* workingTreeOf(cwd);

  return {
    range: { from: fromTurn, to: { _tag: "WorkingTree", tree } },
    from,
    to: tree,
  } satisfies ResolvedRange;
});

const diffArgs = (
  request: ChangesRequest,
  resolved: ResolvedRange
): ReadonlyArray<string> => [
  ...DIFF_FLAGS,
  ...(request.ignoreWhitespace ? ["--ignore-all-space"] : []),
  resolved.from,
  resolved.to,
];

export const requireRepository = (cwd: string) =>
  Effect.filterOrFail(
    isRepository(cwd),
    (found) => found,
    () =>
      refused(
        "not_a_repository",
        "This thread's folder is not in a git repository, so it has no checkpoints to compare."
      )
  );

const timedOut = (operation: string) => () =>
  refused(
    "git_failed",
    `Reading the ${operation} ran past ${Duration.format(CHANGES_TIMEOUT)} and was stopped. Try a narrower range.`
  );

export const changesSummary = Effect.fn("CheckpointDiff.changesSummary")(
  function* (
    cwd: string,
    threadId: ThreadId,
    view: Option.Option<ChangedFiles>,
    request: ChangesRequest
  ) {
    yield* requireRepository(cwd);

    const checkpoints = marksOf(view);

    if (capturedTurns(view).length === 0) {
      return {
        checkpoints,
        range: Option.none(),
        files: [],
        omittedFiles: 0,
      } satisfies ChangesSummary;
    }

    const resolved = yield* resolveRange(cwd, threadId, view, request);
    const result = yield* gitIn(cwd, [
      "diff",
      "--numstat",
      "-z",
      ...diffArgs(request, resolved),
      "--",
      ".",
    ]);

    if (result.exitCode !== 0) {
      return yield* gitRefused("diff", failureLine(result));
    }

    const listed = parseNumstat(result.stdout);

    return {
      checkpoints,
      range: Option.some(resolved.range),
      files: listed.files.map((file) => ({
        path: file.path,
        kind: changeKindOf(file),
        added: file.added,
        removed: file.removed,
      })),
      omittedFiles: listed.omittedFiles,
    } satisfies ChangesSummary;
  },
  Effect.timeoutOrElse({
    duration: CHANGES_TIMEOUT,
    orElse: () => Effect.fail(timedOut("changed files")()),
  })
);

export const trimToLine = (patch: string): string => {
  const end = patch.lastIndexOf("\n");

  return end === -1 ? "" : patch.slice(0, end + 1);
};

export const filePatch = Effect.fn("CheckpointDiff.filePatch")(
  function* (
    cwd: string,
    threadId: ThreadId,
    view: Option.Option<ChangedFiles>,
    request: ChangesRequest,
    requested: string
  ) {
    const relative = folderRelative(cwd, requested);

    if (Option.isNone(relative)) {
      return yield* refused(
        "outside_folder",
        "This path is outside the thread's folder, so its changes are not shown."
      );
    }

    yield* requireRepository(cwd);

    const resolved = yield* resolveRange(cwd, threadId, view, request);
    const pathspec = [`:(literal)${relative.value}`];
    const listed = yield* gitIn(cwd, [
      "diff",
      "--numstat",
      "-z",
      ...diffArgs(request, resolved),
      "--",
      ...pathspec,
    ]);

    if (listed.exitCode !== 0) {
      return yield* gitRefused("diff", failureLine(listed));
    }

    const file = Option.fromUndefinedOr(parseNumstat(listed.stdout).files[0]);
    const kind = Option.match(file, {
      onNone: (): ChangeKind => "text",
      onSome: changeKindOf,
    });

    if (Option.isNone(file) || kind === "binary") {
      return {
        path: relative.value,
        kind,
        patch: "",
        truncated: false,
      } satisfies FilePatch;
    }

    const patch = yield* runGitCapped(
      cwd,
      ["diff", ...diffArgs(request, resolved), "--", ...pathspec],
      yield* checkpointGitEnvironment({}),
      PATCH_BYTE_LIMIT
    ).pipe(
      Effect.catchTag("PlatformError", (cause) =>
        Effect.fail(gitRefused("diff", cause.message))
      )
    );

    if (Option.exists(patch.exitCode, (code) => code !== 0)) {
      return yield* gitRefused(
        "diff",
        failureLine({ exitCode: 1, stdout: "", stderr: patch.stderr })
      );
    }

    return {
      path: relative.value,
      kind,
      patch: patch.truncated ? trimToLine(patch.stdout) : patch.stdout,
      truncated: patch.truncated,
    } satisfies FilePatch;
  },
  Effect.timeoutOrElse({
    duration: CHANGES_TIMEOUT,
    orElse: () => Effect.fail(timedOut("file's changes")()),
  })
);

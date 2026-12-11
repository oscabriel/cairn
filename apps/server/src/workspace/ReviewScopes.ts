import { CommitId } from "@cairn/domain/aggregates/Checkpoint";
import { NonNegativeInt } from "@cairn/domain/Types";
import { DateTime, Duration, Effect, Option, Schema } from "effect";

import {
  checkpointGitEnvironment,
  parseNumstat,
} from "../ports/CheckpointPortLive.ts";
import { failureLine, firstLine, runGitCapped } from "../ports/Git.ts";
import {
  CHANGES_TIMEOUT,
  ChangedEntry,
  ChangesRefused,
  changeKindOf,
  DIFF_FLAGS,
  folderRelative,
  gitIn,
  PATCH_BYTE_LIMIT,
  requireRepository,
  trimToLine,
} from "./CheckpointDiff.ts";
import type { ChangeKind, FilePatch } from "./CheckpointDiff.ts";

export const REVIEW_COMMIT_LIMIT = 100;

export const SUBJECT_LIMIT = 200;

export const COMMIT_LIST_BYTE_LIMIT = 256 * 1024;

export const ReviewUnavailableReason = Schema.Literals([
  "no_commit",
  "detached",
  "no_base",
  "on_base",
  "unrelated",
]);

export type ReviewUnavailableReason = typeof ReviewUnavailableReason.Type;

export const ReviewUnavailable = Schema.TaggedStruct("Unavailable", {
  reason: ReviewUnavailableReason,
  branch: Schema.OptionFromNullOr(Schema.String),
  base: Schema.OptionFromNullOr(Schema.String),
});

export type ReviewUnavailable = typeof ReviewUnavailable.Type;

export const ReviewSource = Schema.Union([
  Schema.TaggedStruct("Branch", {
    branch: Schema.String,
    base: Schema.String,
    from: CommitId,
    to: CommitId,
  }),
  Schema.TaggedStruct("Commit", {
    sha: CommitId,
    subject: Schema.String,
    parent: Schema.OptionFromNullOr(CommitId),
  }),
]);

export type ReviewSource = typeof ReviewSource.Type;

export const ReviewSummary = Schema.Union([
  Schema.TaggedStruct("Shown", {
    source: ReviewSource,
    files: Schema.Array(ChangedEntry),
    omittedFiles: NonNegativeInt,
  }),
  ReviewUnavailable,
]);

export type ReviewSummary = typeof ReviewSummary.Type;

export const ReviewCommit = Schema.Struct({
  sha: CommitId,
  subject: Schema.String,
  at: Schema.DateTimeUtcFromString,
});

export type ReviewCommit = typeof ReviewCommit.Type;

export const CommitList = Schema.Union([
  Schema.TaggedStruct("Listed", {
    commits: Schema.Array(ReviewCommit),
    truncated: Schema.Boolean,
  }),
  ReviewUnavailable,
]);

export type CommitList = typeof CommitList.Type;

export interface BranchPins {
  readonly from: CommitId;
  readonly to: CommitId;
}

export type ReviewScope =
  | { readonly _tag: "Commits" }
  | { readonly _tag: "Branch"; readonly pins: Option.Option<BranchPins> }
  | { readonly _tag: "Commit"; readonly sha: CommitId };

const decodeCommit = Schema.decodeOption(CommitId);

export const parseReviewScope = (
  scope: string,
  param: (name: string) => Option.Option<string>
): Option.Option<ReviewScope> => {
  if (scope === "commits") {
    return Option.some({ _tag: "Commits" });
  }

  if (scope === "commit") {
    return Option.map(
      Option.flatMap(param("sha"), decodeCommit),
      (sha): ReviewScope => ({ _tag: "Commit", sha })
    );
  }

  if (scope !== "branch") {
    return Option.none();
  }

  const from = param("from");
  const to = param("to");

  if (Option.isNone(from) && Option.isNone(to)) {
    return Option.some({ _tag: "Branch", pins: Option.none() });
  }

  return Option.map(
    Option.all({
      from: Option.flatMap(from, decodeCommit),
      to: Option.flatMap(to, decodeCommit),
    }),
    (pins): ReviewScope => ({ _tag: "Branch", pins: Option.some(pins) })
  );
};

const unavailable = (
  reason: ReviewUnavailableReason,
  branch: Option.Option<string> = Option.none(),
  base: Option.Option<string> = Option.none()
): ReviewUnavailable => ({ _tag: "Unavailable", reason, branch, base });

const notInHistory = () =>
  new ChangesRefused({
    reason: "bad_request",
    message:
      "That commit is not in the history of this thread's folder. Pick one from the commit list or load the branch again.",
  });

const gitFailed = (operation: string, detail: string) =>
  new ChangesRefused({
    reason: "git_failed",
    message: `git ${operation} failed in the thread's folder: ${detail}. Nothing was changed; try again.`,
  });

const commitAt = Effect.fnUntraced(function* (cwd: string, revision: string) {
  const result = yield* gitIn(cwd, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${revision}^{commit}`,
  ]);

  return result.exitCode === 0
    ? decodeCommit(firstLine(result.stdout))
    : Option.none<CommitId>();
});

const branchOf = Effect.fnUntraced(function* (cwd: string) {
  const result = yield* gitIn(cwd, [
    "symbolic-ref",
    "--quiet",
    "--short",
    "HEAD",
  ]);
  const name = firstLine(result.stdout);

  return result.exitCode === 0 && name !== ""
    ? Option.some(name)
    : Option.none<string>();
});

const isAncestor = Effect.fnUntraced(function* (
  cwd: string,
  ancestor: CommitId,
  descendant: CommitId
) {
  const result = yield* gitIn(cwd, [
    "merge-base",
    "--is-ancestor",
    ancestor,
    descendant,
  ]);

  return result.exitCode === 0;
});

const DEFAULT_BASES: ReadonlyArray<string> = ["main", "master", "trunk"];

const ORIGIN_PREFIX = "refs/remotes/";

const originHead = Effect.fnUntraced(function* (cwd: string) {
  const result = yield* gitIn(cwd, [
    "symbolic-ref",
    "--quiet",
    "refs/remotes/origin/HEAD",
  ]);
  const ref = firstLine(result.stdout);

  return result.exitCode === 0 && ref.startsWith(ORIGIN_PREFIX)
    ? Option.some(ref.slice(ORIGIN_PREFIX.length))
    : Option.none<string>();
});

const baseCandidates = Effect.fnUntraced(function* (
  cwd: string,
  wanted: Option.Option<string>
) {
  if (Option.isSome(wanted)) {
    return [wanted.value];
  }

  return [...Option.toArray(yield* originHead(cwd)), ...DEFAULT_BASES];
});

interface ResolvedBranch {
  readonly _tag: "Resolved";
  readonly branch: string;
  readonly base: string;
  readonly from: CommitId;
  readonly to: CommitId;
}

const resolveBranch = Effect.fnUntraced(function* (
  cwd: string,
  wanted: Option.Option<string>
) {
  const head = yield* commitAt(cwd, "HEAD");

  if (Option.isNone(head)) {
    return unavailable("no_commit");
  }

  const branch = yield* branchOf(cwd);

  if (Option.isNone(branch)) {
    return unavailable("detached");
  }

  const candidates = (yield* baseCandidates(cwd, wanted)).filter(
    (name) => !name.startsWith("-")
  );
  const found = yield* Effect.filter(candidates, (name) =>
    Effect.map(commitAt(cwd, name), Option.isSome)
  );
  const base = Option.fromUndefinedOr(
    found.find((name) => name !== branch.value)
  );

  if (Option.isNone(base)) {
    return found.includes(branch.value)
      ? unavailable("on_base", branch, Option.some(branch.value))
      : unavailable("no_base", branch, wanted);
  }

  const result = yield* gitIn(cwd, ["merge-base", base.value, head.value]);
  const from =
    result.exitCode === 0
      ? decodeCommit(firstLine(result.stdout))
      : Option.none<CommitId>();

  if (Option.isNone(from)) {
    return unavailable("unrelated", branch, base);
  }

  return {
    _tag: "Resolved",
    branch: branch.value,
    base: base.value,
    from: from.value,
    to: head.value,
  } satisfies ResolvedBranch;
});

const emptyTree = Effect.fnUntraced(function* (cwd: string) {
  const result = yield* gitIn(cwd, ["hash-object", "-t", "tree", "--stdin"]);

  if (result.exitCode !== 0) {
    return yield* gitFailed("hash-object", failureLine(result));
  }

  return firstLine(result.stdout);
});

interface ResolvedCommit {
  readonly sha: CommitId;
  readonly parent: Option.Option<CommitId>;
  readonly from: string;
}

const resolveCommit = Effect.fnUntraced(function* (cwd: string, sha: CommitId) {
  const head = yield* commitAt(cwd, "HEAD");
  const commit = yield* commitAt(cwd, sha);

  if (
    Option.isNone(head) ||
    Option.isNone(commit) ||
    !(yield* isAncestor(cwd, commit.value, head.value))
  ) {
    return yield* notInHistory();
  }

  const parent = yield* commitAt(cwd, `${commit.value}^1`);

  return {
    sha: commit.value,
    parent,
    from: Option.isSome(parent) ? parent.value : yield* emptyTree(cwd),
  } satisfies ResolvedCommit;
});

const subjectOf = (raw: string): string => {
  const subject = raw.trim();

  return subject.length > SUBJECT_LIMIT
    ? `${subject.slice(0, SUBJECT_LIMIT - 1)}…`
    : subject;
};

const commitSubject = Effect.fnUntraced(function* (cwd: string, sha: CommitId) {
  const result = yield* gitIn(cwd, [
    "log",
    "-1",
    "--no-notes",
    "--format=%s",
    sha,
  ]);

  return result.exitCode === 0 ? subjectOf(firstLine(result.stdout)) : "";
});

const pairArgs = (
  from: string,
  to: string,
  ignoreWhitespace: boolean
): ReadonlyArray<string> => [
  ...DIFF_FLAGS,
  ...(ignoreWhitespace ? ["--ignore-all-space"] : []),
  from,
  to,
];

const listPair = Effect.fnUntraced(function* (
  cwd: string,
  from: string,
  to: string,
  ignoreWhitespace: boolean,
  pathspec: ReadonlyArray<string>
) {
  const result = yield* gitIn(cwd, [
    "diff",
    "--numstat",
    "-z",
    ...pairArgs(from, to, ignoreWhitespace),
    "--",
    ...pathspec,
  ]);

  if (result.exitCode !== 0) {
    return yield* gitFailed("diff", failureLine(result));
  }

  return parseNumstat(result.stdout);
});

const shownFiles = Effect.fnUntraced(function* (
  cwd: string,
  source: ReviewSource,
  from: string,
  to: string,
  ignoreWhitespace: boolean
) {
  const listed = yield* listPair(cwd, from, to, ignoreWhitespace, ["."]);

  return {
    _tag: "Shown",
    source,
    files: listed.files.map((file) => ({
      path: file.path,
      kind: changeKindOf(file),
      added: file.added,
      removed: file.removed,
    })),
    omittedFiles: listed.omittedFiles,
  } satisfies ReviewSummary;
});

const timedOut = (operation: string) =>
  new ChangesRefused({
    reason: "git_failed",
    message: `Reading the ${operation} ran past ${Duration.format(CHANGES_TIMEOUT)} and was stopped. Try again, or pick a smaller scope.`,
  });

export const branchSummary = Effect.fn("ReviewScopes.branchSummary")(
  function* (
    cwd: string,
    wantedBase: Option.Option<string>,
    ignoreWhitespace: boolean
  ) {
    yield* requireRepository(cwd);

    const resolved = yield* resolveBranch(cwd, wantedBase);

    if (resolved._tag === "Unavailable") {
      return resolved satisfies ReviewSummary;
    }

    return yield* shownFiles(
      cwd,
      {
        _tag: "Branch",
        branch: resolved.branch,
        base: resolved.base,
        from: resolved.from,
        to: resolved.to,
      },
      resolved.from,
      resolved.to,
      ignoreWhitespace
    );
  },
  Effect.timeoutOrElse({
    duration: CHANGES_TIMEOUT,
    orElse: () => Effect.fail(timedOut("branch's changes")),
  })
);

export const commitSummary = Effect.fn("ReviewScopes.commitSummary")(
  function* (cwd: string, sha: CommitId, ignoreWhitespace: boolean) {
    yield* requireRepository(cwd);

    const commit = yield* resolveCommit(cwd, sha);

    return yield* shownFiles(
      cwd,
      {
        _tag: "Commit",
        sha: commit.sha,
        subject: yield* commitSubject(cwd, commit.sha),
        parent: commit.parent,
      },
      commit.from,
      commit.sha,
      ignoreWhitespace
    );
  },
  Effect.timeoutOrElse({
    duration: CHANGES_TIMEOUT,
    orElse: () => Effect.fail(timedOut("commit's changes")),
  })
);

const FIELD = "\u001F";

const decodeAt = (seconds: string): Option.Option<DateTime.Utc> =>
  /^\d+$/u.test(seconds)
    ? DateTime.make(Number(seconds) * 1000)
    : Option.none();

const commitOfRecord = (record: string): Option.Option<ReviewCommit> => {
  const [sha = "", seconds = "", ...subject] = record.split(FIELD);

  return Option.map(
    Option.all({ sha: decodeCommit(sha.trim()), at: decodeAt(seconds) }),
    ({ at, sha: commit }) => ({
      sha: commit,
      subject: subjectOf(subject.join(FIELD)),
      at,
    })
  );
};

export const commitList = Effect.fn("ReviewScopes.commitList")(
  function* (cwd: string, wantedBase: Option.Option<string>) {
    yield* requireRepository(cwd);

    const resolved = yield* resolveBranch(cwd, wantedBase);

    if (resolved._tag === "Unavailable") {
      return resolved satisfies CommitList;
    }

    const result = yield* runGitCapped(
      cwd,
      [
        "log",
        "-z",
        "--no-notes",
        "--no-show-signature",
        "--format=%H%x1f%ct%x1f%s",
        `--max-count=${String(REVIEW_COMMIT_LIMIT + 1)}`,
        `${resolved.from}..${resolved.to}`,
        "--",
        ".",
      ],
      yield* checkpointGitEnvironment({}),
      COMMIT_LIST_BYTE_LIMIT
    ).pipe(
      Effect.catchTag("PlatformError", (cause) =>
        Effect.fail(gitFailed("log", cause.message))
      )
    );

    if (Option.exists(result.exitCode, (code) => code !== 0)) {
      return yield* gitFailed(
        "log",
        failureLine({ exitCode: 1, stdout: "", stderr: result.stderr })
      );
    }

    const records = result.stdout.split("\0").filter((record) => record !== "");
    const complete = result.truncated ? records.slice(0, -1) : records;
    const commits = complete.flatMap((record) =>
      Option.toArray(commitOfRecord(record))
    );

    return {
      _tag: "Listed",
      commits: commits.slice(0, REVIEW_COMMIT_LIMIT),
      truncated: result.truncated || commits.length > REVIEW_COMMIT_LIMIT,
    } satisfies CommitList;
  },
  Effect.timeoutOrElse({
    duration: CHANGES_TIMEOUT,
    orElse: () => Effect.fail(timedOut("commit list")),
  })
);

const pinnedPair = Effect.fnUntraced(function* (
  cwd: string,
  scope: Exclude<ReviewScope, { readonly _tag: "Commits" }>,
  wantedBase: Option.Option<string>
) {
  if (scope._tag === "Commit") {
    const commit = yield* resolveCommit(cwd, scope.sha);

    return { from: commit.from, to: commit.sha };
  }

  if (Option.isSome(scope.pins)) {
    const { from, to } = scope.pins.value;
    const head = yield* commitAt(cwd, "HEAD");
    const inHistory =
      Option.isSome(head) &&
      (yield* isAncestor(cwd, to, head.value)) &&
      (yield* isAncestor(cwd, from, to));

    if (!inHistory) {
      return yield* notInHistory();
    }

    return { from, to };
  }

  const resolved = yield* resolveBranch(cwd, wantedBase);

  if (resolved._tag === "Unavailable") {
    return yield* new ChangesRefused({
      reason: "bad_request",
      message:
        "This folder has no branch to compare with a base right now. Load the branch again.",
    });
  }

  return { from: resolved.from, to: resolved.to };
});

export const reviewPatch = Effect.fn("ReviewScopes.reviewPatch")(
  function* (
    cwd: string,
    scope: Exclude<ReviewScope, { readonly _tag: "Commits" }>,
    wantedBase: Option.Option<string>,
    ignoreWhitespace: boolean,
    requested: string
  ) {
    const relative = folderRelative(cwd, requested);

    if (Option.isNone(relative)) {
      return yield* new ChangesRefused({
        reason: "outside_folder",
        message:
          "This path is outside the thread's folder, so its changes are not shown.",
      });
    }

    yield* requireRepository(cwd);

    const pair = yield* pinnedPair(cwd, scope, wantedBase);
    const pathspec = [`:(literal)${relative.value}`];
    const listed = yield* listPair(
      cwd,
      pair.from,
      pair.to,
      ignoreWhitespace,
      pathspec
    );
    const file = Option.fromUndefinedOr(listed.files[0]);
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
      [
        "diff",
        ...pairArgs(pair.from, pair.to, ignoreWhitespace),
        "--",
        ...pathspec,
      ],
      yield* checkpointGitEnvironment({}),
      PATCH_BYTE_LIMIT
    ).pipe(
      Effect.catchTag("PlatformError", (cause) =>
        Effect.fail(gitFailed("diff", cause.message))
      )
    );

    if (Option.exists(patch.exitCode, (code) => code !== 0)) {
      return yield* gitFailed(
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
    orElse: () => Effect.fail(timedOut("file's changes")),
  })
);

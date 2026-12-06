import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

const BARE_RUNS: ReadonlySet<string> = new Set([
  "runCallback",
  "runFork",
  "runPromise",
  "runPromiseExit",
  "runSync",
  "runSyncExit",
]);

const CONTEXT_RUNS: ReadonlySet<string> = new Set(
  [...BARE_RUNS].map((name) => `${name}With`)
);

const RUNNER_OF = "runnerOf";

const importedName = (specifier: ESTree.ImportSpecifier) =>
  specifier.imported.type === "Identifier"
    ? specifier.imported.name
    : specifier.imported.value;

const propertyOf = (node: ESTree.MemberExpression) =>
  !node.computed && node.property.type === "Identifier"
    ? node.property.name
    : undefined;

export const noBareEffectRunRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow Effect.runPromise, runFork, runSync and their Exit and callback forms, and their context forms over an empty context, outside entry points; run through the layer's context instead.",
    },
    messages: {
      bareRun:
        "`Effect.{{method}}` runs on Effect's defaults, so its lines leave the events log and its spans the app's tracer. In code pi-durable calls back, run it through the extension layer's `DurableRunner` (`durableRunner`, brain/Durable.ts); elsewhere through the layer's context (`Effect.{{method}}With`) (coding standard S43).",
      emptyContext:
        "`{{method}}(Context.empty())` runs on Effect's defaults, as a bare run does, so its lines leave the events log and its spans the app's tracer. Pass the layer's context (`durableRunner`, or `Effect.context()`) (coding standard S43).",
    },
  },
  createOnce(context) {
    const effectNames = new Set<string>();
    const barrelNames = new Set<string>();
    const contextNames = new Set<string>();
    const runNames = new Map<string, string>();
    const withNames = new Map<string, string>();

    const isEffectModule = (node: ESTree.Expression) =>
      node.type === "Identifier"
        ? effectNames.has(node.name)
        : node.type === "MemberExpression" &&
          node.object.type === "Identifier" &&
          barrelNames.has(node.object.name) &&
          propertyOf(node) === "Effect";

    const isEmptyContext = (node: ESTree.Node | undefined) => {
      if (node?.type !== "CallExpression" || node.arguments.length > 0) {
        return false;
      }

      const { callee } = node;

      if (
        callee.type !== "MemberExpression" ||
        propertyOf(callee) !== "empty"
      ) {
        return false;
      }

      const owner = callee.object;

      return owner.type === "Identifier"
        ? contextNames.has(owner.name)
        : owner.type === "MemberExpression" &&
            owner.object.type === "Identifier" &&
            barrelNames.has(owner.object.name) &&
            propertyOf(owner) === "Context";
    };

    const contextRunOf = (callee: ESTree.Node): string | null => {
      if (callee.type === "Identifier") {
        return callee.name === RUNNER_OF
          ? RUNNER_OF
          : (withNames.get(callee.name) ?? null);
      }

      if (callee.type !== "MemberExpression") {
        return null;
      }

      const method = propertyOf(callee);

      return method !== undefined &&
        CONTEXT_RUNS.has(method) &&
        isEffectModule(callee.object)
        ? `Effect.${method}`
        : null;
    };

    return {
      before() {
        effectNames.clear();
        barrelNames.clear();
        contextNames.clear();
        runNames.clear();
        withNames.clear();
      },
      ImportDeclaration(node) {
        const source = node.source.value;

        for (const specifier of node.specifiers) {
          if (source === "effect") {
            if (specifier.type === "ImportNamespaceSpecifier") {
              barrelNames.add(specifier.local.name);
            } else if (specifier.type === "ImportSpecifier") {
              const name = importedName(specifier);

              if (name === "Effect") {
                effectNames.add(specifier.local.name);
              } else if (name === "Context") {
                contextNames.add(specifier.local.name);
              }
            }

            continue;
          }

          if (source === "effect/Context") {
            if (specifier.type !== "ImportSpecifier") {
              contextNames.add(specifier.local.name);
            }

            continue;
          }

          if (source !== "effect/Effect") {
            continue;
          }

          if (specifier.type !== "ImportSpecifier") {
            effectNames.add(specifier.local.name);
          } else if (BARE_RUNS.has(importedName(specifier))) {
            runNames.set(specifier.local.name, importedName(specifier));
          } else if (CONTEXT_RUNS.has(importedName(specifier))) {
            withNames.set(specifier.local.name, importedName(specifier));
          }
        }
      },
      MemberExpression(node) {
        const method = propertyOf(node);

        if (
          method !== undefined &&
          BARE_RUNS.has(method) &&
          isEffectModule(node.object)
        ) {
          context.report({ node, messageId: "bareRun", data: { method } });
        }
      },
      Identifier(node) {
        const method = runNames.get(node.name);

        if (
          method !== undefined &&
          node.parent.type !== "ImportSpecifier" &&
          !(
            node.parent.type === "MemberExpression" &&
            node.parent.property === node
          )
        ) {
          context.report({ node, messageId: "bareRun", data: { method } });
        }
      },
      CallExpression(node) {
        const method = contextRunOf(node.callee);

        if (method !== null && isEmptyContext(node.arguments[0])) {
          context.report({ node, messageId: "emptyContext", data: { method } });
        }
      },
    };
  },
});

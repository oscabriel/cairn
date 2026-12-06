import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

const RANDOM_EXPORTS: ReadonlySet<string> = new Set([
  "getRandomValues",
  "randomBytes",
  "randomFill",
  "randomFillSync",
  "randomInt",
  "randomUUID",
  "webcrypto",
]);

const CRYPTO_MODULES: ReadonlySet<string> = new Set(["crypto", "node:crypto"]);

const memberName = (node: ESTree.MemberExpression) => {
  if (!node.computed && node.property.type === "Identifier") {
    return node.property.name;
  }

  if (node.property.type === "Literal") {
    return String(node.property.value);
  }

  return "";
};

const importedName = (specifier: ESTree.ImportSpecifier) =>
  specifier.imported.type === "Identifier"
    ? specifier.imported.name
    : specifier.imported.value;

const memberOf = (node: ESTree.Node) =>
  node.parent?.type === "MemberExpression" && node.parent.object === node
    ? node.parent
    : null;

const readsOnlySubtle = (node: ESTree.Node) => {
  const member = memberOf(node);

  if (member !== null) {
    return memberName(member) === "subtle";
  }

  const { parent } = node;

  return (
    parent?.type === "VariableDeclarator" &&
    parent.init === node &&
    parent.id.type === "ObjectPattern" &&
    parent.id.properties.every(
      (property) =>
        property.type === "Property" &&
        property.key.type === "Identifier" &&
        property.key.name === "subtle"
    )
  );
};

export const noAmbientNondeterminismRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow ambient time and randomness; read them through Effect's Clock, DateTime and Random so tests control them.",
    },
    messages: {
      ambientDate:
        "Read the time through Effect's `Clock` or `DateTime`, not the global `Date`, so `TestClock` controls it (coding standard S8).",
      ambientMathRandom:
        "Draw random numbers from Effect's `Random`, not `Math.random`, so a test can seed them with `Random.withSeed`.",
      ambientCrypto:
        "Draw random values from Effect's `Random` (or a `Crypto` service for secrets), not the ambient `crypto`, so a test can control them.",
      cryptoImport:
        "`{{name}}` from `node:crypto` is ambient randomness. Draw it from Effect's `Random` (or a `Crypto` service for secrets) so a test can control it.",
    },
  },
  createOnce(context) {
    const inspect = (node: ESTree.Node, name: string) => {
      const member = memberOf(node);
      const { parent } = node;

      if (name === "crypto") {
        if (!readsOnlySubtle(node)) {
          context.report({ node, messageId: "ambientCrypto" });
        }
      } else if (name === "globalThis" && member !== null) {
        inspect(member, memberName(member));
      } else if (name === "Math" && member !== null) {
        if (memberName(member) === "random") {
          context.report({ node: member, messageId: "ambientMathRandom" });
        }
      } else if (name === "Date") {
        const reads =
          (member !== null && memberName(member) === "now") ||
          (parent?.type === "CallExpression" && parent.callee === node) ||
          (parent?.type === "NewExpression" &&
            parent.callee === node &&
            parent.arguments.length === 0);

        if (reads) {
          context.report({ node: parent ?? node, messageId: "ambientDate" });
        }
      }
    };

    return {
      Program() {
        const { globalScope } = context.sourceCode.scopeManager;

        if (globalScope === null) {
          return;
        }

        const ambient = [
          ...globalScope.through,
          ...globalScope.variables.flatMap((variable) =>
            variable.defs.length === 0 ? variable.references : []
          ),
        ];

        for (const reference of ambient) {
          inspect(reference.identifier, reference.identifier.name);
        }
      },
      ImportDeclaration(node) {
        if (!CRYPTO_MODULES.has(node.source.value)) {
          return;
        }

        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportSpecifier") {
            const name = importedName(specifier);

            if (RANDOM_EXPORTS.has(name)) {
              context.report({
                node: specifier,
                messageId: "cryptoImport",
                data: { name },
              });
            }
          } else {
            for (const variable of context.sourceCode.getDeclaredVariables(
              specifier
            )) {
              for (const reference of variable.references) {
                const member = memberOf(reference.identifier);
                const name = member === null ? "" : memberName(member);

                if (member !== null && RANDOM_EXPORTS.has(name)) {
                  context.report({
                    node: member,
                    messageId: "cryptoImport",
                    data: { name },
                  });
                }
              }
            }
          }
        }
      },
    };
  },
});

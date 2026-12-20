import { Predicate } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

interface Shown {
  readonly root: Locator.Node;
  readonly pending: ReadonlyArray<{
    readonly command: { readonly args: unknown };
  }>;
}

const refKeyOf = (args: unknown) =>
  Predicate.hasProperty(args, "ref") && Predicate.hasProperty(args.ref, "key")
    ? args.ref.key
    : undefined;

export const focusTarget = ({ pending, root }: Shown): string => {
  const keys = new Set<unknown>(
    pending.map(({ command }) => refKeyOf(command.args))
  );
  const target = Locator.elements(root).find(
    (node) =>
      Predicate.hasProperty(node, "refKey") &&
      node.refKey !== undefined &&
      keys.has(node.refKey)
  );

  return target === undefined
    ? "nothing on the page"
    : HtmlLocator.nameOf(root, target) || Locator.textOf(target);
};

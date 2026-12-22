import type { Context } from "@earendil-works/pi-roam/v1";

const PAGE = 200;

interface Paged<A, T> {
  page: (
    args: A,
    count: number,
    context: Context,
    options?: { after?: string }
  ) => Promise<{ items: Array<T>; next?: string }>;
}

export const everyRow = async <A, T>(
  rows: Paged<A, T>,
  args: A,
  context: Context
): Promise<ReadonlyArray<T>> => {
  const found: Array<T> = [];
  let after: string | undefined;

  do {
    const page = await rows.page(
      args,
      PAGE,
      context,
      after === undefined ? {} : { after }
    );

    found.push(...page.items);
    after = page.next;
  } while (after !== undefined);

  return found;
};

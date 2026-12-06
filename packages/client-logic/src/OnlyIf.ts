export const onlyIf = <const Items extends ReadonlyArray<unknown>>(
  condition: boolean,
  ...items: Items
): Items | readonly [] => (condition ? items : []);

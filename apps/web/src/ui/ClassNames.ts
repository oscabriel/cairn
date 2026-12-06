export type ClassPart = string | false;

export const classNames = (...parts: ReadonlyArray<ClassPart>): string =>
  parts
    .filter((part): part is string => part !== false && part !== "")
    .join(" ");

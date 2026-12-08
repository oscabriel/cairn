import { Option } from "effect";

export const FOLDER_NAME_MAX = 100;

export const folderNameOf = (title: string): Option.Option<string> => {
  const name = title
    .trim()
    .replaceAll(/[^\p{L}\p{N}._-]+/gu, "-")
    .slice(0, FOLDER_NAME_MAX)
    .replaceAll(/^[-.]+|[-.]+$/gu, "");

  return name === "" ? Option.none() : Option.some(name);
};

export const joinFolder = (parent: string, name: string): string =>
  parent.endsWith("/") ? `${parent}${name}` : `${parent}/${name}`;

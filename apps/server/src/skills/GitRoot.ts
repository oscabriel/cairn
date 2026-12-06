import { existsSync } from "node:fs";
import path from "node:path";

import { Option } from "effect";

export const gitRootOf = (start: string): Option.Option<string> => {
  let dir = path.resolve(start);

  for (;;) {
    if (existsSync(path.join(dir, ".git"))) {
      return Option.some(dir);
    }

    const parent = path.dirname(dir);

    if (parent === dir) {
      return Option.none();
    }

    dir = parent;
  }
};

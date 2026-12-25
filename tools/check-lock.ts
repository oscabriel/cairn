import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const MACHINE_CHECK_LOCK = path.join(
  homedir(),
  ".cache",
  "heavy-check.lock"
);

const LOCK_FD = 3;

const HELD_ELSEWHERE = 1;

const flock = async (
  fd: number,
  ...options: ReadonlyArray<string>
): Promise<number> => {
  const child = spawn("flock", [...options, String(LOCK_FD)], {
    stdio: ["ignore", "ignore", "inherit", fd],
  });

  await once(child, "close");

  return child.exitCode ?? 1;
};

export const holdLock = async (
  file: string,
  onWait: () => void
): Promise<() => void> => {
  mkdirSync(path.dirname(file), { recursive: true });

  const fd = openSync(file, "a");

  const release = () => {
    closeSync(fd);
  };

  try {
    let code = await flock(fd, "--nonblock");

    if (code === HELD_ELSEWHERE) {
      onWait();
      code = await flock(fd);
    }

    if (code !== 0) {
      throw new Error(`flock left with exit ${code} on ${file}`);
    }

    return release;
  } catch (error) {
    release();
    throw error;
  }
};

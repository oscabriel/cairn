import { Duration } from "effect";

export const quoted = (text: string): string =>
  `'${text.replaceAll(/['\\]/gu, (found) => `'\\${found}'`)}'`;

export const CUT_SHORT = 124;

const FINISH = [
  'under() { kill -STOP "$1" 2>/dev/null; ps -A -o pid= -o ppid= 2>/dev/null | while read -r one above; do if [ "$above" = "$1" ]; then echo "$one"; under "$one"; fi; done; }',
  'finish() { if [ "$grouped" = yes ]; then kill -KILL "-$1" 2>/dev/null; kill -KILL "$1" 2>/dev/null; kill -KILL "-$1" 2>/dev/null; else kill -KILL $(under "$1") "$1" 2>/dev/null; fi; }',
].join("\n");

const WATCH = `${FINISH}\ngrouped=$3\nsleep "$2"\nfinish "$1"`;

export const bounded = (script: string, limit: Duration.Duration): string =>
  [
    "exec 3<&0",
    "grouped=no",
    'if command -v setsid >/dev/null 2>&1; then grouped=yes; apart() { setsid /bin/sh -c "$@" <&3 & }; else if (set -m) 2>/dev/null; then set -m 2>/dev/null; case $- in *m*) grouped=yes ;; esac; fi; apart() { /bin/sh -c "$@" <&3 & }; fi',
    FINISH,
    `apart ${quoted(script)}`,
    "work=$!",
    `apart ${quoted(WATCH)} watch "$work" ${String(Math.ceil(Duration.toSeconds(limit)))} "$grouped" >/dev/null 2>&1`,
    "watch=$!",
    "exec 3<&-",
    'wait "$work" 2>/dev/null',
    "code=$?",
    'finish "$watch"',
    'if [ "$grouped" = yes ]; then kill -KILL "-$work" 2>/dev/null; fi',
    `case $code in 137 | 265) exit ${String(CUT_SHORT)} ;; esac`,
    'exit "$code"',
  ].join("\n");

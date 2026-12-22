const DAY_MS = 86_400_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

const formatterOf = (timeZone: string): Intl.DateTimeFormat => {
  const known = formatters.get(timeZone);

  if (known !== undefined) {
    return known;
  }

  const made = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  });

  formatters.set(timeZone, made);

  return made;
};

export const isTimeZone = (timeZone: string): boolean => {
  try {
    formatterOf(timeZone);

    return true;
  } catch {
    return false;
  }
};

const wallOf = (at: number, timeZone: string): number => {
  const parts = new Map(
    formatterOf(timeZone)
      .formatToParts(at)
      .map(({ type, value }) => [type, Number(value)])
  );

  const part = (type: Intl.DateTimeFormatPartTypes): number =>
    parts.get(type) ?? 0;

  return Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
    part("second")
  );
};

const instantOf = (wall: number, timeZone: string): number => {
  const before = wall - (wallOf(wall - DAY_MS, timeZone) - (wall - DAY_MS));
  const after = wall - (wallOf(wall + DAY_MS, timeZone) - (wall + DAY_MS));

  const exact = [before, after]
    .filter((at) => wallOf(at, timeZone) === wall)
    .toSorted((one, other) => one - other);

  return exact[0] ?? before;
};

export const nextAtTime = (
  {
    time,
    days,
    timeZone,
  }: {
    readonly time: string;
    readonly days: ReadonlyArray<number>;
    readonly timeZone: string;
  },
  after: number
): number => {
  const [hour = 0, minute = 0] = time.split(":").map(Number);
  const midnight = Math.floor(wallOf(after, timeZone) / DAY_MS) * DAY_MS;

  for (let ahead = 0; ahead <= 8; ahead += 1) {
    const day = midnight + ahead * DAY_MS;

    if (days.includes(new Date(day).getUTCDay())) {
      const at = instantOf(day + hour * 3_600_000 + minute * 60_000, timeZone);

      if (at > after) {
        return at;
      }
    }
  }

  throw new Error("schedules: no day to run on");
};

const SUNDAY = Date.UTC(2023, 0, 1);

const DAY_MS = 86_400_000;

export const DAYS_FROM_MONDAY: ReadonlyArray<number> = [1, 2, 3, 4, 5, 6, 0];

export const dayName = (day: number, width: "long" | "short"): string =>
  new Intl.DateTimeFormat(undefined, {
    weekday: width,
    timeZone: "UTC",
  }).format(SUNDAY + day * DAY_MS);

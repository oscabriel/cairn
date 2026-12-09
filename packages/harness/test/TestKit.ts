export const TEST_SLACK = Math.max(
  1,
  Number(process.env.CAIRN_TEST_SLACK ?? "1") || 1
);

export const testLimit = (millis: number): number =>
  Math.ceil(millis * TEST_SLACK);

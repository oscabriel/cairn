import os from "node:os";

export const SLACK_VARIABLE = "CAIRN_TEST_SLACK";

export const slackFromLoad = (): number => {
  const [oneMinute = 0] = os.loadavg();
  const perCore = oneMinute / os.availableParallelism();

  return Math.max(1, Math.ceil((perCore + 0.5) * 10) / 10);
};

export const testSlack = (): number => {
  const named = Number(process.env[SLACK_VARIABLE] ?? "");
  const slack = Math.max(1, named || 1, slackFromLoad());

  process.env[SLACK_VARIABLE] = String(slack);

  return slack;
};

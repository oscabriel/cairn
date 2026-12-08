import { Schedule } from "effect";

export const POLICY_RETRY_ATTEMPTS = 6;

export const policyRetry = Schedule.exponential("500 millis").pipe(
  Schedule.upTo({ times: POLICY_RETRY_ATTEMPTS })
);

/**
 * The soak test's load shape: the Workload at Normal Load for an hour, as a load test. Requests are
 * also tagged with the part of the run in which their Journey started, so that the verdict can
 * compare the response times at its start and at its end.
 *
 * Besides the Targets and the Workload, it only imports k6's types, which disappear when it runs,
 * so that the verdict can use it.
 */

import { groupMetrics, targetThresholds, workloadGroups } from "./targets.ts";
import { journeyThresholds } from "./workload.ts";

/** The parts of a soak test. Only the start and the end are compared. */
export type SoakWindow = "start" | "middle" | "end";

/**
 * The share of the run compared at its start, and the same at its end: 10 minutes of an hour, long
 * enough for steady percentiles, and far enough apart to show a slow change.
 */
export const soakComparedShare = 1 / 6;

/** The part of a run of `durationSeconds` that `seconds` from the start of the load fall in. */
export function soakWindowAt(durationSeconds: number, seconds: number): SoakWindow {
  const compared = durationSeconds * soakComparedShare;
  if (seconds < compared) {
    return "start";
  }
  return seconds >= durationSeconds - compared ? "end" : "middle";
}

/**
 * The keys under which k6 reports what tells whether users stayed logged in: responses that
 * refused a token, and failed logins and token renewals.
 */
export const authenticationMetrics = {
  refused: "http_reqs{status:401}",
  failedLogins: groupMetrics("login").failures,
  failedRenewals: groupMetrics("token-renewal").failures,
} as const;

/**
 * The load test's thresholds, and thresholds that always pass for the figures the verdict needs
 * besides: k6 only reports a metric's figures for a tag if it has a threshold.
 */
export function soakThresholds(): Record<string, string[]> {
  const compared = (["start", "end"] as const).flatMap((window) =>
    workloadGroups.flatMap((group): [string, string[]][] => {
      const { duration, failures } = groupMetrics(group, { window });
      return [
        [duration, ["p(99)>=0"]],
        [failures, ["rate>=0"]],
      ];
    }),
  );
  return {
    ...targetThresholds(workloadGroups),
    ...journeyThresholds(),
    ...Object.fromEntries(compared),
    [authenticationMetrics.refused]: ["count>=0"],
    [authenticationMetrics.failedLogins]: ["rate>=0"],
    [authenticationMetrics.failedRenewals]: ["rate>=0"],
  };
}

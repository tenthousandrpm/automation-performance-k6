/**
 * The Targets, chosen before measuring and never relaxed because the Backend misses them. Both the
 * k6 thresholds and the verdict on saved results come from here.
 *
 * Pure TypeScript without k6 imports, so that the verdict logic can use it in Node.
 */

import { metricKey } from "./metric-keys.ts";
import type { RequestGroup } from "./request-groups.ts";

/** The slowest response times accepted for a request group, in milliseconds. */
export interface LatencyTarget {
  p95: number;
  p99: number;
}

/**
 * Per request group. Login has a Target for the login test. A test with the Workload doesn't judge
 * it, see `workloadGroups`.
 */
export const latencyTargets = {
  "simple-read": { p95: 200, p99: 500 },
  "article-list": { p95: 400, p99: 1_000 },
  write: { p95: 500, p99: 1_000 },
  login: { p95: 1_000, p99: 2_000 },
} as const satisfies Partial<Record<RequestGroup, LatencyTarget>>;

/** The share of requests that may fail is below this, in every judged request group. */
export const maxFailureRate = 0.001;

/**
 * The request groups a test with the Workload is judged on. Logins happen mostly in `setup()`, all
 * at once before the load starts, so the login test judges them instead. Token renewals have no
 * Target: they are rare whatever the load.
 */
export const workloadGroups = ["article-list", "simple-read", "write"] as const;

/** A request group that a test with the Workload is judged on. */
export type JudgedGroup = (typeof workloadGroups)[number];

/**
 * A response that had the wrong status or lacked its main content. One value per checked response,
 * tagged with its request group.
 */
export const failureMetric = "request_failures";

/**
 * The keys under which k6 reports a request group's response times and failures, among the
 * requests that also have `tags`, such as one phase of the spike test.
 */
export function groupMetrics(
  group: RequestGroup,
  tags: Readonly<Record<string, string>> = {},
): { duration: string; failures: string } {
  const groupTags = { request_group: group, ...tags };
  return {
    duration: metricKey("http_req_duration", groupTags),
    failures: metricKey(failureMetric, groupTags),
  };
}

/**
 * The Targets as k6 thresholds, for the requests that also have `tags`. Besides showing a missed Target at the end of a run, they make k6
 * report each group's figures, which it only does for metrics with a threshold.
 */
export function targetThresholds(
  groups: readonly JudgedGroup[],
  tags: Readonly<Record<string, string>> = {},
): Record<string, string[]> {
  return Object.fromEntries(
    groups.flatMap((group) => {
      const { duration, failures } = groupMetrics(group, tags);
      const { p95, p99 } = latencyTargets[group];
      return [
        [duration, [`p(95)<=${String(p95)}`, `p(99)<=${String(p99)}`]],
        [failures, [`rate<${String(maxFailureRate)}`]],
      ];
    }),
  );
}

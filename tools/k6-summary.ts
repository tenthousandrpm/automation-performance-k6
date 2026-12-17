import { type LoginPlan, loginStepMetrics, loginStepPlans } from "../src/login.ts";
import { groupMetrics, type JudgedGroup, workloadGroups } from "../src/targets.ts";
import {
  journeyMetrics,
  type JourneyName,
  type JourneyPlan,
  journeyPlans,
} from "../src/workload.ts";
import type { GroupResult, JourneyResult, LoginStep, Measured } from "./results.ts";

/**
 * The parts of k6's summary export (`--summary-export`) that the results need. The load test's
 * export also holds `setup_data`, which contains tokens, so it is never saved as it is.
 */
interface K6Summary {
  metrics: Record<string, Record<string, number> | undefined>;
}

/**
 * What a run at `arrivalRate` Journeys per second measured, from k6's summary export. The rates are
 * per second of the load itself, because k6's own rates also count the time `setup()` took.
 */
export function measuredFromK6(
  summaryJson: string,
  arrivalRate: number,
  durationSeconds: number,
): Measured {
  const { metrics } = JSON.parse(summaryJson) as K6Summary;
  // k6 leaves out counters that never counted anything.
  const count = (metric: string) => metrics[metric]?.["count"] ?? 0;

  const journeys = count("iterations");
  // Logins before the load aren't part of it.
  const requests = count("http_reqs") - count("setup_logins");
  const groups: Measured["groups"] = {};
  for (const group of workloadGroups) {
    const result = groupResult(metrics, group);
    if (result !== undefined) {
      groups[group] = result;
    }
  }
  return {
    journeys,
    journeysPerSecond: round(journeys / durationSeconds),
    droppedJourneys: count("dropped_iterations"),
    virtualUsers: metrics["vus_max"]?.["max"] ?? 0,
    // Sampled every second, so a short moment with every VU busy may not show.
    mostBusyVirtualUsers: metrics["vus"]?.["max"] ?? 0,
    requests,
    requestsPerSecond: round(requests / durationSeconds),
    logins: count("logins"),
    tokenRenewals: count("token_renewals"),
    journeyResults: journeyResults(metrics, arrivalRate),
    groups,
  };
}

/** Each Journey's figures, with the rate and VUs k6 was given for it. */
function journeyResults(
  metrics: K6Summary["metrics"],
  arrivalRate: number,
): Record<JourneyName, JourneyResult> {
  const plans = Object.entries(journeyPlans(arrivalRate)) as [JourneyName, JourneyPlan][];
  return Object.fromEntries(
    plans.map(([journey, { perMinute, virtualUsers }]) => {
      const { dropped, duration } = journeyMetrics(journey);
      const durations = metrics[duration];
      const result: JourneyResult = {
        arrivalRate: round(perMinute / 60),
        virtualUsers,
        droppedJourneys: metrics[dropped]?.["count"] ?? 0,
        // k6 reports Journey durations in milliseconds.
        p99Seconds: durations === undefined ? 0 : round(percentile(durations, "p(99)") / 1000),
      };
      return [journey, result];
    }),
  ) as Record<JourneyName, JourneyResult>;
}

/** Each Step of the login test with `plan`, from k6's summary export. */
export function loginStepsFromK6(summaryJson: string, plan: LoginPlan): LoginStep[] {
  const { metrics } = JSON.parse(summaryJson) as K6Summary;
  return loginStepPlans(plan).map(({ rate, virtualUsers }, index) => {
    const keys = loginStepMetrics(index);
    const durations = metrics[keys.loginDuration];
    const login = groupResultOf(metrics, keys);
    return {
      loginRate: rate,
      durationSeconds: plan.stepSeconds,
      measured: {
        droppedLogins: metrics[keys.dropped]?.["count"] ?? 0,
        virtualUsers,
        // k6 reports login durations in milliseconds.
        p99Seconds: durations === undefined ? 0 : round(percentile(durations, "p(99)") / 1000),
        ...(login === undefined ? {} : { login }),
      },
    };
  });
}

function groupResult(metrics: K6Summary["metrics"], group: JudgedGroup): GroupResult | undefined {
  return groupResultOf(metrics, groupMetrics(group));
}

/** A request group's figures, from the keys under which k6 reports its durations and failures. */
function groupResultOf(
  metrics: K6Summary["metrics"],
  keys: { duration: string; failures: string },
): GroupResult | undefined {
  const durations = metrics[keys.duration];
  const failures = metrics[keys.failures];
  if (durations === undefined || failures === undefined) {
    return undefined;
  }
  // A rate's "passes" are the values that were true: here, the responses that failed.
  const failed = failures["passes"] ?? 0;
  const passed = failures["fails"] ?? 0;
  return {
    requests: failed + passed,
    failures: failed,
    p95: round(percentile(durations, "p(95)")),
    p99: round(percentile(durations, "p(99)")),
  };
}

function percentile(durations: Record<string, number>, name: string): number {
  const value = durations[name];
  if (value === undefined) {
    throw new Error(`k6 didn't report ${name}. Is it in the test's summaryTrendStats?`);
  }
  return value;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

import { type LoginPlan, loginStepMetrics, loginStepPlans } from "../src/login.ts";
import { authenticationMetrics } from "../src/soak.ts";
import {
  phaseRate,
  type SpikePhase,
  spikePhaseMetrics,
  spikePhases,
  type SpikePlan,
  spikeScenarioName,
  spikeSeconds,
} from "../src/spike.ts";
import { groupMetrics, workloadGroups } from "../src/targets.ts";
import {
  journeyMetrics,
  type JourneyName,
  type JourneyPlan,
  journeyPlans,
} from "../src/workload.ts";
import type {
  AuthenticationFailures,
  GroupResult,
  JourneyResult,
  LoginStep,
  Measured,
  SpikeResults,
  Step,
} from "./results.ts";

/**
 * The parts of k6's summary export (`--summary-export`) that the results need. The load test's
 * export also holds `setup_data`, which contains tokens, so it is never saved as it is.
 */
interface K6Summary {
  metrics: Record<string, Record<string, number> | undefined>;
  /** What `setup()` returned. */
  setup_data?: unknown;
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
    journeyResults: journeyResults(metrics, arrivalRate, (journey) => journey),
    groups: groupResults(metrics),
  };
}

/**
 * Each Journey's figures, with the rate and VUs k6 was given for it, from the k6 scenario that
 * `scenarioOf` names for it.
 */
function journeyResults(
  metrics: K6Summary["metrics"],
  arrivalRate: number,
  scenarioOf: (journey: JourneyName) => string,
): Record<JourneyName, JourneyResult> {
  const plans = Object.entries(journeyPlans(arrivalRate)) as [JourneyName, JourneyPlan][];
  return Object.fromEntries(
    plans.map(([journey, { perMinute, virtualUsers }]) => {
      const { dropped, duration } = journeyMetrics(scenarioOf(journey));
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

/**
 * What the spike test with `plan` measured, from k6's summary export: each phase on its own
 * Journeys, as a load test at that phase's Arrival Rate, and each window on its own requests.
 */
export function spikeFromK6(
  summaryJson: string,
  plan: SpikePlan,
): Pick<SpikeResults, "phases" | "windows"> {
  const { metrics } = JSON.parse(summaryJson) as K6Summary;
  const phases = Object.fromEntries(
    spikePhases.map((phase) => [phase, phaseStep(metrics, plan, phase)]),
  ) as Record<SpikePhase, Step>;
  const windows = [];
  for (
    let startSeconds = 0;
    startSeconds < spikeSeconds(plan);
    startSeconds += plan.windowSeconds
  ) {
    windows.push({
      startSeconds,
      phase: phaseAt(plan, startSeconds),
      groups: groupResults(metrics, {
        window: String(Math.floor(startSeconds / plan.windowSeconds)),
      }),
    });
  }
  return { phases, windows };
}

/** One phase of the spike test, measured as a load test at its Arrival Rate. */
function phaseStep(metrics: K6Summary["metrics"], plan: SpikePlan, phase: SpikePhase): Step {
  const arrivalRate = phaseRate(plan, phase);
  const durationSeconds = plan.phaseSeconds[phase];
  const count = (metric: string) => metrics[metric]?.["count"] ?? 0;
  const scenarioOf = (journey: JourneyName) => spikeScenarioName(journey, phase);
  const results = journeyResults(metrics, arrivalRate, scenarioOf);
  const journeys = (Object.keys(results) as JourneyName[]).reduce(
    (sum, journey) => sum + count(journeyMetrics(scenarioOf(journey)).started),
    0,
  );
  const sumOf = (field: "droppedJourneys" | "virtualUsers") =>
    Object.values(results).reduce((sum, result) => sum + result[field], 0);
  const keys = spikePhaseMetrics(phase);
  const requests = count(keys.requests);
  const virtualUsers = sumOf("virtualUsers");
  return {
    arrivalRate,
    durationSeconds,
    measured: {
      journeys,
      journeysPerSecond: round(journeys / durationSeconds),
      droppedJourneys: sumOf("droppedJourneys"),
      virtualUsers,
      // k6 counts busy VUs for the whole run, not per phase, so this is the most busy at any time,
      // up to the phase's own VUs.
      mostBusyVirtualUsers: Math.min(virtualUsers, metrics["vus"]?.["max"] ?? 0),
      requests,
      requestsPerSecond: round(requests / durationSeconds),
      logins: count(keys.logins),
      tokenRenewals: count(keys.tokenRenewals),
      journeyResults: results,
      groups: groupResults(metrics, { phase }),
    },
  };
}

/** The phase that `seconds` from the start of the load fall in. */
function phaseAt(plan: SpikePlan, seconds: number): SpikePhase {
  let end = 0;
  for (const phase of spikePhases) {
    end += plan.phaseSeconds[phase];
    if (seconds < end) {
      return phase;
    }
  }
  return "after";
}

/** What a soak test measured besides what a load test does, from k6's summary export. */
export function soakFromK6(
  summaryJson: string,
  arrivalRate: number,
  durationSeconds: number,
): {
  measured: Measured;
  start: Measured["groups"];
  end: Measured["groups"];
  authentication: AuthenticationFailures;
  /** When the load started, in milliseconds since 1970. */
  loadStartedAt: number;
} {
  const summary = JSON.parse(summaryJson) as K6Summary;
  const { metrics } = summary;
  const loadStartedAt = (summary.setup_data as { loadStartedAt?: unknown } | undefined)
    ?.loadStartedAt;
  if (typeof loadStartedAt !== "number") {
    throw new Error("k6 didn't say when the load started. Does setup() return loadStartedAt?");
  }
  // A rate's "passes" are the values that were true: here, the responses that failed.
  const failed = (metric: string) => metrics[metric]?.["passes"] ?? 0;
  return {
    measured: measuredFromK6(summaryJson, arrivalRate, durationSeconds),
    start: groupResults(metrics, { window: "start" }),
    end: groupResults(metrics, { window: "end" }),
    authentication: {
      refused: metrics[authenticationMetrics.refused]?.["count"] ?? 0,
      failedLogins: failed(authenticationMetrics.failedLogins),
      failedRenewals: failed(authenticationMetrics.failedRenewals),
    },
    loadStartedAt,
  };
}

/** Every judged request group's figures among the requests with `tags`. A group without any is missing. */
function groupResults(
  metrics: K6Summary["metrics"],
  tags: Readonly<Record<string, string>> = {},
): Measured["groups"] {
  const groups: Measured["groups"] = {};
  for (const group of workloadGroups) {
    const result = groupResultOf(metrics, groupMetrics(group, tags));
    if (result !== undefined) {
      groups[group] = result;
    }
  }
  return groups;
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

/**
 * The login test's load shape: logins alone, started at a rate that rises in Steps. Each Step is a
 * k6 scenario of its own, so that its logins are judged on their own.
 *
 * Besides the Targets, it only imports k6's types, which disappear when it runs, so that the verdict
 * can work out what each Step was given.
 */

import type { Scenario } from "k6/options";
import { failureMetric, latencyTargets, maxFailureRate } from "./targets.ts";

/** The Steps' rates, in logins per second, and how long each lasts. */
export interface LoginPlan {
  firstRate: number;
  increase: number;
  steps: number;
  stepSeconds: number;
}

/** 10 Steps of 30 seconds: about 5 minutes in all. */
export const loginSteps = 10;
export const loginStepSeconds = 30;

/**
 * How long a login may take before k6 runs out of VUs to start new ones with. Far longer than a
 * login that meets its Target, 2 s at p99, so that a Step only runs out when the Backend is slow.
 */
const slowestLoginSeconds = 5;

/** How k6 starts one Step's logins. */
export interface LoginStepPlan {
  /** Logins per second, as k6 starts them. */
  rate: number;
  /** Per minute, because k6 only takes a whole number of logins per time unit. */
  perMinute: number;
  virtualUsers: number;
  /** When the Step starts, in seconds from the start of the test. */
  startSeconds: number;
}

/** Each Step, in the order they run. */
export function loginStepPlans({
  firstRate,
  increase,
  steps,
  stepSeconds,
}: LoginPlan): LoginStepPlan[] {
  return Array.from({ length: steps }, (_, index) => {
    const perMinute = Math.round((firstRate + index * increase) * 60);
    if (perMinute < 1) {
      throw new Error(`Step ${String(index + 1)} would start no logins.`);
    }
    return {
      rate: Math.round((perMinute / 60) * 100) / 100,
      perMinute,
      // From the whole number per minute, so floating-point noise can't round up an extra VU.
      virtualUsers: Math.max(2, Math.ceil((perMinute * slowestLoginSeconds) / 60)),
      startSeconds: index * stepSeconds,
    };
  });
}

/** The k6 scenario of the Step at `index`, from 0. */
export function loginScenarioName(index: number): string {
  return `login_step_${String(index + 1)}`;
}

/** One k6 scenario per Step, each starting its logins however slowly the Backend answers. */
export function loginScenarios(plan: LoginPlan): Record<string, Scenario> {
  return Object.fromEntries(
    loginStepPlans(plan).map(({ perMinute, virtualUsers, startSeconds }, index) => {
      const scenario: Scenario = {
        executor: "constant-arrival-rate",
        exec: "login",
        rate: perMinute,
        timeUnit: "1m",
        duration: `${String(plan.stepSeconds)}s`,
        startTime: `${String(startSeconds)}s`,
        preAllocatedVUs: virtualUsers,
        // Logins still running at the end of a Step may finish, but no longer than a slow one.
        gracefulStop: `${String(slowestLoginSeconds)}s`,
      };
      return [loginScenarioName(index), scenario];
    }),
  );
}

/** The keys under which k6 reports one Step's figures. */
export function loginStepMetrics(index: number): {
  duration: string;
  failures: string;
  dropped: string;
  loginDuration: string;
} {
  const scenario = `scenario:${loginScenarioName(index)}`;
  return {
    duration: `http_req_duration{${scenario}}`,
    failures: `${failureMetric}{${scenario}}`,
    dropped: `dropped_iterations{${scenario}}`,
    loginDuration: `iteration_duration{${scenario}}`,
  };
}

/**
 * Each Step's login Target as k6 thresholds, and thresholds that always pass for the figures the
 * verdict needs besides: k6 only reports a metric's figures for a tag if it has a threshold. Later
 * Steps are expected to miss the Target, so a missed threshold doesn't decide the outcome.
 */
export function loginThresholds(plan: LoginPlan): Record<string, string[]> {
  const { p95, p99 } = latencyTargets.login;
  return Object.fromEntries(
    loginStepPlans(plan).flatMap((_, index) => {
      const { duration, failures, dropped, loginDuration } = loginStepMetrics(index);
      return [
        [duration, [`p(95)<=${String(p95)}`, `p(99)<=${String(p99)}`]],
        [failures, [`rate<${String(maxFailureRate)}`]],
        [dropped, ["count>=0"]],
        [loginDuration, ["p(99)>=0"]],
      ];
    }),
  );
}

/**
 * The Workload: each Journey's share of the Arrival Rate. It is an assumption, because there is no
 * real traffic to copy. The keys are the names of the Journey functions a test exports.
 *
 * It only imports k6's types, which disappear when it runs, so that saved results can record it
 * and the verdict can tell what each Journey was given.
 */

import type { Scenario } from "k6/options";
import { metricKey } from "./metric-keys.ts";

export const workload = {
  anonymousReader: 0.7,
  loggedInReader: 0.2,
  writer: 0.1,
} as const;

/** The name of a Journey in the Workload, which is also the function a test exports for it. */
export type JourneyName = keyof typeof workload;

/**
 * How long a Journey may take before k6 runs out of VUs to start new ones with. Far longer than
 * any Journey that meets the Targets. Each Journey has its own VUs, and the verdict tells from how
 * long its Journeys took whether a slow Backend kept them busy or k6 couldn't keep up.
 */
const slowestJourneySeconds = 10;

/** How k6 starts one Journey: how many per minute, and with how many VUs. */
export interface JourneyPlan {
  /** Per minute, because k6 only takes a whole number of Journeys per time unit. */
  perMinute: number;
  virtualUsers: number;
}

/** How k6 starts each Journey to start `arrivalRate` Journeys per second in total. */
export function journeyPlans(arrivalRate: number): Record<JourneyName, JourneyPlan> {
  const entries = Object.entries(workload) as [JourneyName, number][];
  return Object.fromEntries(
    entries.map(([journey, share]) => {
      const perSecond = arrivalRate * share;
      const perMinute = Math.round(perSecond * 60);
      if (perMinute < 1) {
        throw new Error(
          `An Arrival Rate of ${String(arrivalRate)} is too low to start ${journey}.`,
        );
      }
      // From the whole number per minute, so floating-point noise can't round up an extra VU.
      const virtualUsers = Math.max(2, Math.ceil((perMinute * slowestJourneySeconds) / 60));
      return [journey, { perMinute, virtualUsers }];
    }),
  ) as Record<JourneyName, JourneyPlan>;
}

/**
 * One k6 scenario per Journey, starting `arrivalRate` Journeys per second in total for `duration`,
 * however slowly the Backend answers.
 */
export function workloadScenarios(
  arrivalRate: number,
  duration: string,
): Record<JourneyName, Scenario> {
  const plans = Object.entries(journeyPlans(arrivalRate)) as [JourneyName, JourneyPlan][];
  return Object.fromEntries(
    plans.map(([journey, { perMinute, virtualUsers }]) => {
      const scenario: Scenario = {
        executor: "constant-arrival-rate",
        exec: journey,
        rate: perMinute,
        timeUnit: "1m",
        duration,
        preAllocatedVUs: virtualUsers,
      };
      return [journey, scenario];
    }),
  ) as Record<JourneyName, Scenario>;
}

/**
 * The keys under which k6 reports one Journey's starts, dropped starts and how long its Journeys
 * took, in its k6 scenario. That is named after the Journey, unless a test runs it in several. The
 * verdict needs them to tell a slow Backend from k6 not keeping up, because each Journey has its
 * own VUs.
 */
export function journeyMetrics(scenario: string): {
  started: string;
  dropped: string;
  duration: string;
} {
  return {
    started: metricKey("iterations", { scenario }),
    dropped: metricKey("dropped_iterations", { scenario }),
    duration: metricKey("iteration_duration", { scenario }),
  };
}

/**
 * Thresholds that always pass, so that k6 reports each Journey's figures: it only does so for
 * metrics with a threshold.
 */
export function journeyThresholds(): Record<string, string[]> {
  return Object.fromEntries(
    (Object.keys(workload) as JourneyName[]).flatMap((journey) => {
      const { dropped, duration } = journeyMetrics(journey);
      return [
        [dropped, ["count>=0"]],
        [duration, ["p(99)>=0"]],
      ];
    }),
  );
}

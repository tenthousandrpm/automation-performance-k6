/**
 * The Workload: each Journey's share of the Arrival Rate. It is an assumption, because there is no
 * real traffic to copy. The keys are the names of the Journey functions a test exports.
 *
 * It only imports k6's types, which disappear when it runs, so that saved results can record it.
 */

import type { Scenario } from "k6/options";

export const workload = {
  anonymousReader: 0.7,
  loggedInReader: 0.2,
  writer: 0.1,
} as const;

/** The name of a Journey in the Workload, which is also the function a test exports for it. */
export type JourneyName = keyof typeof workload;

/**
 * How long a Journey may take before k6 runs out of VUs to start new ones with. Far longer than
 * any Journey that meets the Targets, so that running out means k6 couldn't keep up, not that the
 * Backend was slow.
 */
const slowestJourneySeconds = 10;

/**
 * One k6 scenario per Journey, starting `arrivalRate` Journeys per second in total for `duration`,
 * however slowly the Backend answers.
 */
export function workloadScenarios(
  arrivalRate: number,
  duration: string,
): Record<JourneyName, Scenario> {
  const entries = Object.entries(workload) as [JourneyName, number][];
  return Object.fromEntries(
    entries.map(([journey, share]) => {
      const perSecond = arrivalRate * share;
      // Per minute, because k6 only takes a whole number of Journeys per time unit.
      const perMinute = Math.round(perSecond * 60);
      if (perMinute < 1) {
        throw new Error(
          `An Arrival Rate of ${String(arrivalRate)} is too low to start ${journey}.`,
        );
      }
      const virtualUsers = Math.max(2, Math.ceil(perSecond * slowestJourneySeconds));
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

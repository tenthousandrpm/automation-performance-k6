import {
  type JudgedGroup,
  latencyTargets,
  maxFailureRate,
  workloadGroups,
} from "../src/targets.ts";
import type { JourneyName } from "../src/workload.ts";
import type { GroupResult, JourneyResult, Measured } from "./results.ts";

/**
 * - `met`: every judged request group met its Targets
 * - `missed`: at least one Target was missed
 * - `invalid`: the run didn't measure what it should have, so it says nothing about the Targets
 */
export type Outcome = "met" | "missed" | "invalid";

/** A run's outcome, and why. */
export interface Verdict {
  outcome: Outcome;
  /** Why the run missed the Targets or is invalid, each naming the request group if there is one. */
  problems: string[];
}

/**
 * Decides the outcome of a run, or of one Step of a capacity test, from what it measured.
 *
 * Journeys that didn't start on time have two possible causes. If a Journey's VUs were all busy
 * and a Target was missed, the Backend was too slow to finish Journeys, which is a missed Target.
 * Otherwise k6 itself couldn't keep up with the Arrival Rate, and slow responses might be its
 * fault, so the run is invalid. Each Journey has its own VUs, so they are judged per Journey, or
 * all together in results saved before each Journey's figures were recorded.
 */
export function judge({ measured }: { measured: Measured }): Verdict {
  const unmeasured = workloadGroups
    .filter((group) => (measured.groups[group]?.requests ?? 0) === 0)
    .map((group) => `${group}: no requests were measured`);
  if (unmeasured.length > 0) {
    return { outcome: "invalid", problems: unmeasured };
  }
  const missed = workloadGroups.flatMap((group) => {
    const result = measured.groups[group];
    return result === undefined ? [] : missedTargets(group, result);
  });
  return (
    judgeDroppedJourneys(measured, missed) ?? {
      outcome: missed.length > 0 ? "missed" : "met",
      problems: missed,
    }
  );
}

/** The verdict when Journeys were dropped, given the Targets that were missed. */
function judgeDroppedJourneys(measured: Measured, missed: string[]): Verdict | undefined {
  const { droppedJourneys: count, virtualUsers, mostBusyVirtualUsers, journeyResults } = measured;
  if (count === 0) {
    return undefined;
  }
  if (journeyResults !== undefined) {
    return judgeDroppedPerJourney(journeyResults, count, missed);
  }
  const journeys = `${String(count)} Journeys didn't start on time`;
  const keptUp = "k6 couldn't keep up with the Arrival Rate";
  if (mostBusyVirtualUsers < virtualUsers) {
    return {
      outcome: "invalid",
      problems: [
        `${keptUp}: ${journeys}, although only ${String(mostBusyVirtualUsers)} of its ${String(virtualUsers)} VUs were busy`,
      ],
    };
  }
  if (missed.length === 0) {
    return {
      outcome: "invalid",
      problems: [`${keptUp}: ${journeys}, although every Target was met`],
    };
  }
  return {
    outcome: "missed",
    problems: [
      ...missed,
      `${journeys}, because the Backend was slow enough to keep all ${String(virtualUsers)} VUs busy`,
    ],
  };
}

/**
 * The verdict when Journeys were dropped, judging each Journey's VUs on their own. VUs that are
 * all busy can't be counted for one Journey, so they are worked out from how long its Journeys
 * took: at its Arrival Rate, Journeys as slow as its slowest 1% keep that many VUs busy at once.
 */
function judgeDroppedPerJourney(
  journeyResults: Record<JourneyName, JourneyResult>,
  count: number,
  missed: string[],
): Verdict {
  const dropped = (Object.entries(journeyResults) as [JourneyName, JourneyResult][]).filter(
    ([, result]) => result.droppedJourneys > 0,
  );
  const keptUp = "k6 couldn't keep up with the Arrival Rate";
  const fast = dropped.filter(
    ([, { arrivalRate, virtualUsers, p99Seconds }]) => arrivalRate * p99Seconds < virtualUsers,
  );
  if (fast.length > 0) {
    return {
      outcome: "invalid",
      problems: fast.map(
        ([journey, { droppedJourneys, arrivalRate, virtualUsers, p99Seconds }]) =>
          `${keptUp}: ${String(droppedJourneys)} ${journey} Journeys didn't start on time, although their slowest took ${String(p99Seconds)} s, short enough for ${String(Math.ceil(arrivalRate * p99Seconds))} of its ${String(virtualUsers)} VUs`,
      ),
    };
  }
  if (missed.length === 0) {
    return {
      outcome: "invalid",
      problems: [
        `${keptUp}: ${String(count)} Journeys didn't start on time, although every Target was met`,
      ],
    };
  }
  return {
    outcome: "missed",
    problems: [
      ...missed,
      ...dropped.map(
        ([journey, { droppedJourneys, virtualUsers }]) =>
          `${String(droppedJourneys)} ${journey} Journeys didn't start on time, because the Backend was slow enough to keep all ${String(virtualUsers)} of its VUs busy`,
      ),
    ],
  };
}

function missedTargets(group: JudgedGroup, measured: GroupResult): string[] {
  const target = latencyTargets[group];
  const problems = (["p95", "p99"] as const)
    .filter((percentile) => measured[percentile] > target[percentile])
    .map(
      (percentile) =>
        `${group}: ${percentile} is ${ms(measured[percentile])}, the Target is ${ms(target[percentile])}`,
    );
  const { requests, failures } = measured;
  if (failures / requests >= maxFailureRate) {
    problems.push(
      `${group}: ${percent(failures / requests)} of requests failed (${String(failures)} of ${String(requests)}), the Target is below ${percent(maxFailureRate)}`,
    );
  }
  return problems;
}

function ms(milliseconds: number): string {
  // One decimal, so that a value just above a Target doesn't look equal to it.
  return `${String(Math.round(milliseconds * 10) / 10)} ms`;
}

function percent(share: number): string {
  return `${String(Math.round(share * 100_000) / 1000)}%`;
}

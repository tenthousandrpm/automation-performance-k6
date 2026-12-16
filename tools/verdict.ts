import {
  type JudgedGroup,
  latencyTargets,
  maxFailureRate,
  workloadGroups,
} from "../src/targets.ts";
import type { GroupResult, Measured } from "./results.ts";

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
 * Journeys that didn't start on time have two possible causes. If every VU was busy and a Target
 * was missed, the Backend was too slow to finish Journeys, which is a missed Target. Otherwise k6
 * itself couldn't keep up with the Arrival Rate, and slow responses might be its fault, so the run
 * is invalid.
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
function judgeDroppedJourneys(
  { droppedJourneys: count, virtualUsers, mostBusyVirtualUsers }: Measured,
  missed: string[],
): Verdict | undefined {
  if (count === 0) {
    return undefined;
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

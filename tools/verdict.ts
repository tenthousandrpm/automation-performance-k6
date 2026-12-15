import { latencyTargets, maxFailureRate, workloadGroups } from "../src/targets.ts";
import type { GroupResult, SavedResults } from "./results.ts";

/**
 * - `met`: every judged request group met its Targets
 * - `missed`: at least one Target was missed
 * - `invalid`: the run didn't measure what it should have, so it says nothing about the Targets
 */
export type Outcome = "met" | "missed" | "invalid";

export interface Verdict {
  outcome: Outcome;
  /** Why the run missed the Targets or is invalid, each naming the request group if there is one. */
  problems: string[];
}

/**
 * Decides a run's outcome from its saved results. A run is judged on the Targets only if it is
 * valid: when k6 couldn't keep up with the Arrival Rate, slow responses might be k6's fault.
 */
export function judge(results: SavedResults): Verdict {
  const invalid = invalidity(results);
  if (invalid.length > 0) {
    return { outcome: "invalid", problems: invalid };
  }
  const missed = workloadGroups.flatMap((group) => {
    const measured = results.measured.groups[group];
    return measured === undefined ? [] : missedTargets(group, measured);
  });
  return { outcome: missed.length > 0 ? "missed" : "met", problems: missed };
}

function invalidity({ measured }: SavedResults): string[] {
  const problems = workloadGroups
    .filter((group) => (measured.groups[group]?.requests ?? 0) === 0)
    .map((group) => `${group}: no requests were measured`);
  if (measured.droppedJourneys > 0) {
    problems.unshift(
      `k6 couldn't keep up with the Arrival Rate: ${String(measured.droppedJourneys)} Journeys didn't start on time`,
    );
  }
  return problems;
}

function missedTargets(group: (typeof workloadGroups)[number], measured: GroupResult): string[] {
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

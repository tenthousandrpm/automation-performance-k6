import { latencyTargets, maxFailureRate, workloadGroups } from "../src/targets.ts";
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

const couldNotKeepUp = "k6 couldn't keep up with the Arrival Rate";

/** The verdict when Journeys were dropped, given the Targets that were missed. */
function judgeDroppedJourneys(measured: Measured, missed: string[]): Verdict | undefined {
  const { droppedJourneys, virtualUsers, mostBusyVirtualUsers, journeyResults } = measured;
  if (droppedJourneys === 0) {
    return undefined;
  }
  if (journeyResults !== undefined) {
    return judgeDroppedPerJourney(measured, journeyResults, missed);
  }
  const didNotStart = `${String(droppedJourneys)} Journeys didn't start on time`;
  if (mostBusyVirtualUsers < virtualUsers) {
    return invalid(
      `${didNotStart}, although only ${String(mostBusyVirtualUsers)} of its ${String(virtualUsers)} VUs were busy`,
    );
  }
  if (missed.length === 0) {
    return invalid(`${didNotStart}, although every Target was met`);
  }
  return {
    outcome: "missed",
    problems: [
      ...missed,
      `${didNotStart}, because the Backend was slow enough to keep all ${String(virtualUsers)} VUs busy`,
    ],
  };
}

/**
 * The verdict when Journeys were dropped, judging each Journey's VUs on their own. k6 doesn't count
 * one Journey's busy VUs, so they are worked out from how long its Journeys took: at its Arrival
 * Rate, Journeys as slow as its slowest 1% would keep that many VUs busy at once. This overstates
 * them while the Backend is still fast, so the VUs busy in all must also be at least as many as the
 * Journeys that couldn't start have.
 */
function judgeDroppedPerJourney(
  { droppedJourneys, mostBusyVirtualUsers }: Measured,
  journeyResults: Record<JourneyName, JourneyResult>,
  missed: string[],
): Verdict {
  const dropped = (Object.entries(journeyResults) as [JourneyName, JourneyResult][]).filter(
    ([, result]) => result.droppedJourneys > 0,
  );
  const tooFastToFillTheirVUs = dropped.filter(
    ([, result]) => slowestJourneysBusyVUs(result) < result.virtualUsers,
  );
  if (tooFastToFillTheirVUs.length > 0) {
    return invalid(
      ...tooFastToFillTheirVUs.map(
        ([journey, result]) =>
          `${String(result.droppedJourneys)} ${journey} Journeys didn't start on time, although their slowest took ${String(result.p99Seconds)} s, short enough for ${String(Math.ceil(slowestJourneysBusyVUs(result)))} of its ${String(result.virtualUsers)} VUs`,
      ),
    );
  }
  const droppedVUs = dropped.reduce((sum, [, result]) => sum + result.virtualUsers, 0);
  if (mostBusyVirtualUsers < droppedVUs) {
    return invalid(
      `${dropped.map(([journey, result]) => `${String(result.droppedJourneys)} ${journey}`).join(" and ")} Journeys didn't start on time, although at most ${String(mostBusyVirtualUsers)} VUs were busy in all, fewer than the ${String(droppedVUs)} of the Journeys that couldn't start`,
    );
  }
  if (missed.length === 0) {
    return invalid(
      `${String(droppedJourneys)} Journeys didn't start on time, although every Target was met`,
    );
  }
  return {
    outcome: "missed",
    problems: [
      ...missed,
      ...dropped.map(
        ([journey, { droppedJourneys: count, virtualUsers }]) =>
          `${String(count)} ${journey} Journeys didn't start on time, because the Backend was slow enough to keep all ${String(virtualUsers)} of its VUs busy`,
      ),
    ],
  };
}

/** How many VUs a Journey would keep busy at once if all its Journeys were as slow as its slowest 1%. */
function slowestJourneysBusyVUs({ arrivalRate, p99Seconds }: JourneyResult): number {
  return busyVirtualUsers(arrivalRate, p99Seconds);
}

/**
 * How many VUs work started at `ratePerSecond` keeps busy at once, if all of it takes as long as
 * its slowest 1%, `p99Seconds`.
 */
export function busyVirtualUsers(ratePerSecond: number, p99Seconds: number): number {
  return ratePerSecond * p99Seconds;
}

/** A request group that has Targets. */
type TargetedGroup = keyof typeof latencyTargets;

/** An invalid run, because k6 couldn't keep up for each of `reasons`. */
function invalid(...reasons: string[]): Verdict {
  return { outcome: "invalid", problems: reasons.map((reason) => `${couldNotKeepUp}: ${reason}`) };
}

/** The Targets `measured` missed in `group`, in words that name the group. */
export function missedTargets(group: TargetedGroup, measured: GroupResult): string[] {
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

/** Milliseconds in words, such as `1183.6 ms`. */
export function ms(milliseconds: number): string {
  // One decimal, so that a value just above a Target doesn't look equal to it.
  return `${String(Math.round(milliseconds * 10) / 10)} ms`;
}

function percent(share: number): string {
  return `${String(Math.round(share * 100_000) / 1000)}%`;
}

import { type JudgedGroup, workloadGroups } from "../src/targets.ts";
import { allowedIncrease } from "./regression.ts";
import type { MeasuredContainer, MemorySample, SoakResults } from "./results.ts";
import { judge, ms, type Verdict } from "./verdict.ts";

/** A soak test's outcome, and why. */
export type SoakVerdict = Verdict;

const percentiles = ["p95", "p99"] as const;

/** How one percentile of one request group's response times changed from the start to the end. */
export interface SoakChange {
  group: JudgedGroup;
  percentile: (typeof percentiles)[number];
  /** Milliseconds. */
  start: number;
  end: number;
  /** The share it rose by, below 0 if it fell. */
  increase: number;
}

/**
 * Decides the outcome of a soak test. Besides meeting the Targets over the whole run as a load
 * test, the end of the run must not be slower than its start by more than a Regression would be,
 * and users must stay logged in throughout: their tokens are renewed before they expire.
 */
export function judgeSoak(results: SoakResults): SoakVerdict {
  const verdict = judge(results);
  if (verdict.outcome === "invalid") {
    return verdict;
  }
  const slower = soakChanges(results)
    .filter(({ increase }) => increase > allowedIncrease)
    .map(
      ({ group, percentile, start, end, increase }) =>
        `${group}: ${percentile} rose from ${ms(start)} at the start to ${ms(end)} at the end, by ${share(increase)}, more than the ${share(allowedIncrease)} allowed`,
    );
  const problems = [...verdict.problems, ...slower, ...authenticationProblems(results)];
  return { outcome: problems.length > 0 ? "missed" : "met", problems };
}

/** How each judged group's p95 and p99 changed from the start of the run to its end. */
export function soakChanges({ start, end }: SoakResults): SoakChange[] {
  return workloadGroups.flatMap((group) =>
    percentiles.flatMap((percentile) => {
      const before = start[group]?.[percentile];
      const after = end[group]?.[percentile];
      if (before === undefined || after === undefined) {
        return [];
      }
      return [{ group, percentile, start: before, end: after, increase: after / before - 1 }];
    }),
  );
}

/**
 * How long the Backend's tokens last, in seconds. Its JWT library ignores the setting that asks for
 * 7 days, see the spec.
 */
const tokenLifetimeSeconds = 300;

/**
 * Why users didn't stay logged in, if they didn't, or why the run doesn't show that they do: a
 * load longer than a token lasts must have renewed some.
 */
function authenticationProblems({
  authentication,
  durationSeconds,
  measured,
}: SoakResults): string[] {
  const { refused, failedLogins, failedRenewals } = authentication;
  if (durationSeconds > tokenLifetimeSeconds && measured.tokenRenewals === 0) {
    return [
      `No token was renewed, although the load lasted ${String(durationSeconds)} s and tokens last ${String(tokenLifetimeSeconds)} s: the run doesn't show that users stay logged in`,
    ];
  }
  if (refused + failedLogins + failedRenewals === 0) {
    return [];
  }
  const count = (number: number, one: string, many: string) =>
    `${String(number)} ${number === 1 ? one : many}`;
  return [
    `Authentication failed: ${count(refused, "response", "responses")} refused a token, ` +
      `${count(failedLogins, "login", "logins")} and ${count(failedRenewals, "token renewal", "token renewals")} failed`,
  ];
}

/** How one container's memory changed from the start of the run to its end. */
export interface MemoryChange {
  container: MeasuredContainer;
  /** The average of the samples in each part, in bytes. */
  start: number;
  end: number;
  /** The share it rose by, below 0 if it fell. */
  increase: number;
}

const containers: readonly MeasuredContainer[] = ["backend", "db", "k6"];

/**
 * How each container's memory changed from the start of the run to its end, as the average of
 * the samples taken in each. The end includes a sample taken just as the load ended. A container
 * without samples in both is left out. Memory has no Target, so this is shown but not judged: a
 * steady rise is a reason to look closer, and becomes a Finding only once explained.
 */
export function memoryChanges({
  memory,
  durationSeconds,
  comparedSeconds,
}: SoakResults): MemoryChange[] {
  const inStart = memory.filter(({ seconds }) => seconds >= 0 && seconds < comparedSeconds);
  const inEnd = memory.filter(
    ({ seconds }) => seconds >= durationSeconds - comparedSeconds && seconds <= durationSeconds,
  );
  return containers.flatMap((container) => {
    const start = average(inStart, container);
    const end = average(inEnd, container);
    return start === undefined || end === undefined
      ? []
      : [{ container, start, end, increase: end / start - 1 }];
  });
}

/** The average bytes of `container` in `samples`, or `undefined` if none has it. */
function average(samples: MemorySample[], container: MeasuredContainer): number | undefined {
  const values = samples.flatMap(({ bytes }) => {
    const value = bytes[container];
    return value === undefined ? [] : [value];
  });
  return values.length === 0
    ? undefined
    : Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function share(value: number): string {
  return `${String(Math.round(value * 1000) / 10)}%`;
}

import { phaseStartSeconds, type SpikePhase, spikePhases } from "../src/spike.ts";
import { workloadGroups } from "../src/targets.ts";
import type { SpikeResults, SpikeWindow } from "./results.ts";
import { judge, missedTargets, type Verdict } from "./verdict.ts";

/**
 * What a spike test found:
 * - `recovered`: from `recoverySeconds` after the burst, every window to the end of the run met
 *   every Target
 * - `not-recovered`: the last window still missed a Target
 * - `missed-before`: the Backend already missed a Target at Normal Load, before the burst, so
 *   there was nothing to recover to
 * - `invalid`: k6 couldn't keep up during a phase, so the Backend didn't get the intended load
 *
 * Missing the Targets during the burst is expected. It is recorded in `burst`, and doesn't decide
 * the outcome.
 */
export type SpikeDecision =
  | { outcome: "recovered"; recoverySeconds: number; burst: Verdict }
  | { outcome: "not-recovered"; problems: string[]; burst: Verdict }
  | { outcome: "missed-before"; problems: string[] }
  | { outcome: "invalid"; phase: SpikePhase; problems: string[] };

/**
 * Decides whether the Backend recovered from the burst, and how soon: the start of the first
 * window after the burst from which every window to the end of the run met every Target. One
 * window that met them between two that missed isn't recovery yet. Each phase is judged as a load
 * test at its Arrival Rate, which also tells whether k6 kept up.
 */
export function decideSpike({ windows, plan, phases }: SpikeResults): SpikeDecision {
  const verdicts = Object.fromEntries(
    spikePhases.map((phase) => [phase, judge(phases[phase])]),
  ) as Record<SpikePhase, Verdict>;
  const invalid = spikePhases.find((phase) => verdicts[phase].outcome === "invalid");
  if (invalid !== undefined) {
    return { outcome: "invalid", phase: invalid, problems: verdicts[invalid].problems };
  }
  const { before, burst } = verdicts;
  if (before.outcome === "missed") {
    return { outcome: "missed-before", problems: before.problems };
  }
  const burstEnd = phaseStartSeconds(plan, "after");
  const after = windows.filter(({ phase }) => phase === "after");
  let recovered: SpikeWindow | undefined;
  for (const window of [...after].reverse()) {
    const problems = windowProblems(window);
    if (problems.length > 0) {
      return recovered === undefined
        ? { outcome: "not-recovered", problems, burst }
        : { outcome: "recovered", recoverySeconds: recovered.startSeconds - burstEnd, burst };
    }
    recovered = window;
  }
  return { outcome: "recovered", recoverySeconds: 0, burst };
}

/**
 * The Targets a window missed, in words that name the group. A group without requests misses them
 * too: the Backend may have answered nothing.
 */
export function windowProblems({ groups }: SpikeWindow): string[] {
  return workloadGroups.flatMap((group) => {
    const result = groups[group];
    return result === undefined || result.requests === 0
      ? [`${group}: no requests were measured`]
      : missedTargets(group, result);
  });
}

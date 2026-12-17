/**
 * The spike test's load shape: the Workload at Normal Load, a sudden jump to 3 times that, and back
 * to Normal Load, about 5 minutes in all. Each phase runs each Journey in a k6 scenario of its own,
 * so that k6 counts each phase's dropped Journeys apart. Requests are also tagged with the window of
 * a few seconds in which their Journey started, so that the verdict can see when the Backend met
 * its Targets again after the burst.
 *
 * Besides the Targets and the Workload, it only imports k6's types, which disappear when it runs,
 * so that the verdict can work out what each phase was given.
 */

import type { Scenario } from "k6/options";
import { metricKey } from "./metric-keys.ts";
import { groupMetrics, targetThresholds, workloadGroups } from "./targets.ts";
import { journeyMetrics, type JourneyName, workload, workloadScenarios } from "./workload.ts";

/** The phases of the spike test, in the order they run. */
export const spikePhases = ["before", "burst", "after"] as const;
/** A phase of the spike test: Normal Load before the burst, the burst, or Normal Load after it. */
export type SpikePhase = (typeof spikePhases)[number];

/** The rates and lengths of the spike test's phases. */
export interface SpikePlan {
  /** Journeys per second before and after the burst. */
  normalLoad: number;
  /** The burst's Arrival Rate, as a multiple of `normalLoad`. */
  burstFactor: number;
  phaseSeconds: Record<SpikePhase, number>;
  /** The length of the windows in which the verdict judges the Targets over time. */
  windowSeconds: number;
}

/**
 * A minute at Normal Load to show the Backend met its Targets before the burst, a minute at 3 times
 * that, and 3 minutes back at Normal Load to see how quickly it recovers. Windows of 10 seconds
 * hold about 100 requests of each judged group at a Normal Load of 14 Journeys per second.
 */
export function spikePlan(normalLoad: number): SpikePlan {
  return {
    normalLoad,
    burstFactor: 3,
    phaseSeconds: { before: 60, burst: 60, after: 180 },
    windowSeconds: 10,
  };
}

/** A phase's Arrival Rate, in Journeys per second. */
export function phaseRate(plan: SpikePlan, phase: SpikePhase): number {
  return phase === "burst" ? plan.normalLoad * plan.burstFactor : plan.normalLoad;
}

/** When a phase starts, in seconds from the start of the load. */
export function phaseStartSeconds(plan: SpikePlan, phase: SpikePhase): number {
  const index = spikePhases.indexOf(phase);
  return spikePhases.slice(0, index).reduce((sum, earlier) => sum + plan.phaseSeconds[earlier], 0);
}

/** The whole test's length, in seconds. */
export function spikeSeconds(plan: SpikePlan): number {
  return spikePhases.reduce((sum, phase) => sum + plan.phaseSeconds[phase], 0);
}

/** The k6 scenario that runs `journey` during `phase`. */
export function spikeScenarioName(journey: JourneyName, phase: SpikePhase): string {
  return `${journey}_${phase}`;
}

/** Each Journey in each phase, at that phase's Arrival Rate, from when the phase starts. */
export function spikeScenarios(plan: SpikePlan): Record<string, Scenario> {
  return Object.fromEntries(
    spikePhases.flatMap((phase) => {
      const scenarios = workloadScenarios(
        phaseRate(plan, phase),
        `${String(plan.phaseSeconds[phase])}s`,
      );
      return (Object.entries(scenarios) as [JourneyName, Scenario][]).map(([journey, scenario]) => {
        const phased: Scenario = {
          ...scenario,
          startTime: `${String(phaseStartSeconds(plan, phase))}s`,
          tags: { phase },
        };
        return [spikeScenarioName(journey, phase), phased];
      });
    }),
  );
}

/** The phase that `seconds` from the start of the load fall in. */
export function spikePhaseAt(plan: SpikePlan, seconds: number): SpikePhase {
  return (
    [...spikePhases].reverse().find((phase) => seconds >= phaseStartSeconds(plan, phase)) ??
    "before"
  );
}

/** The window that `seconds` from the start of the load fall in, numbered from 0. */
export function spikeWindowAt(plan: SpikePlan, seconds: number): string {
  return String(Math.floor(seconds / plan.windowSeconds));
}

/** How many windows the test has. The last may be shorter, if the windows don't divide it. */
export function spikeWindowCount(plan: SpikePlan): number {
  return Math.ceil(spikeSeconds(plan) / plan.windowSeconds);
}

/** The keys under which k6 reports one phase's figures besides its request groups'. */
export function spikePhaseMetrics(phase: SpikePhase): {
  requests: string;
  logins: string;
  tokenRenewals: string;
} {
  return {
    requests: metricKey("http_reqs", { phase }),
    logins: metricKey("logins", { phase }),
    tokenRenewals: metricKey("token_renewals", { phase }),
  };
}

/** A metric's key, and its thresholds. */
type Threshold = [string, string[]];

/**
 * Each phase's Targets as k6 thresholds, and thresholds that always pass for the figures the
 * verdict needs besides: k6 only reports a metric's figures for a tag if it has a threshold. The
 * burst may miss the Targets, so a missed threshold doesn't decide the outcome.
 */
export function spikeThresholds(plan: SpikePlan): Record<string, string[]> {
  const phases = spikePhases.flatMap((phase): Threshold[] => {
    const { requests, logins, tokenRenewals } = spikePhaseMetrics(phase);
    const journeys = (Object.keys(workload) as JourneyName[]).flatMap((journey): Threshold[] => {
      const { started, dropped, duration } = journeyMetrics(spikeScenarioName(journey, phase));
      return [
        [started, ["count>=0"]],
        [dropped, ["count>=0"]],
        [duration, ["p(99)>=0"]],
      ];
    });
    return [
      ...Object.entries(targetThresholds(workloadGroups, { phase })),
      [requests, ["count>=0"]],
      [logins, ["count>=0"]],
      [tokenRenewals, ["count>=0"]],
      ...journeys,
    ];
  });
  // Always pass, so that the dozens of windows don't each show a missed Target.
  const windows = Array.from({ length: spikeWindowCount(plan) }, (_, index) =>
    workloadGroups.flatMap((group): Threshold[] => {
      const { duration, failures } = groupMetrics(group, { window: String(index) });
      return [
        [duration, ["p(99)>=0"]],
        [failures, ["rate>=0"]],
      ];
    }),
  ).flat();
  return Object.fromEntries([...phases, ...windows]);
}

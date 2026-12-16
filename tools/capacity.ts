import type { CapacityPlan, CapacityResults } from "./results.ts";
import { judge } from "./verdict.ts";

/** A step that didn't meet every Target, and why. */
export interface FailedStep {
  /** Journeys started per second. */
  arrivalRate: number;
  problems: string[];
}

/**
 * What a capacity test found. Capacity is the last step that met every Target, when a later step
 * missed one. Otherwise there is no answer:
 * - `none-passed`: the first step already missed a Target
 * - `not-reached`: every step up to the maximum met the Targets
 * - `invalid`: k6 couldn't keep up at a step, so that step says nothing about the Backend's limit
 * - `incomplete`: the test stopped before a step missed a Target or the maximum was reached
 */
export type CapacityDecision =
  | { outcome: "found"; capacity: number; firstFailed: FailedStep }
  | { outcome: "none-passed"; firstFailed: FailedStep }
  | { outcome: "not-reached"; lastPassed: number }
  | { outcome: "invalid"; lastPassed: number | null; invalidStep: FailedStep }
  | { outcome: "incomplete"; lastPassed: number | null };

/** The Arrival Rates of a capacity test's steps, lowest first. */
export function plannedRates({ firstRate, increase, maximumRate }: CapacityPlan): number[] {
  if (!(increase > 0)) {
    throw new Error(`The increase must be above 0, not ${String(increase)}.`);
  }
  const rates: number[] = [];
  // Rounded, so that a fractional increase doesn't drift past the maximum.
  const rateOfStep = (step: number) => Math.round((firstRate + step * increase) * 1000) / 1000;
  for (let rate = firstRate; rate <= maximumRate; rate = rateOfStep(rates.length)) {
    rates.push(rate);
  }
  return rates;
}

/**
 * Decides Capacity from a capacity test's saved steps. Each step is judged on its own requests,
 * and steps after the first that didn't meet every Target don't count.
 */
export function decideCapacity({ plan, steps }: CapacityResults): CapacityDecision {
  const index = steps.findIndex((step) => judge(step).outcome !== "met");
  const failed = steps[index];
  if (failed === undefined) {
    const lastPassed = steps.at(-1)?.arrivalRate ?? null;
    return lastPassed !== null && steps.length >= plannedRates(plan).length
      ? { outcome: "not-reached", lastPassed }
      : { outcome: "incomplete", lastPassed };
  }
  const verdict = judge(failed);
  const firstFailed = { arrivalRate: failed.arrivalRate, problems: verdict.problems };
  const passed = steps[index - 1];
  if (verdict.outcome === "invalid") {
    return {
      outcome: "invalid",
      lastPassed: passed?.arrivalRate ?? null,
      invalidStep: firstFailed,
    };
  }
  return passed === undefined
    ? { outcome: "none-passed", firstFailed }
    : { outcome: "found", capacity: passed.arrivalRate, firstFailed };
}

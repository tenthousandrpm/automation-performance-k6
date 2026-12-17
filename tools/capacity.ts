import type { CapacityPlan, CapacityResults } from "./results.ts";
import { decideSteps, type StepsDecision } from "./steps.ts";
import { judge } from "./verdict.ts";

/** How long each Step lasts, in seconds. */
export const stepSeconds = 120;

/**
 * What a capacity test found. Capacity is the last Step that met every Target, when a later Step
 * missed one. Otherwise there is no answer, see `StepsDecision`.
 */
export type CapacityDecision = StepsDecision;

/** The Arrival Rates of a capacity test's Steps, lowest first. */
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
 * Decides Capacity from a capacity test's saved Steps. Each Step is judged on its own requests,
 * and Steps after the first that didn't meet every Target don't count.
 */
export function decideCapacity({ plan, steps }: CapacityResults): CapacityDecision {
  const judged = steps.map((step) => ({ rate: step.arrivalRate, verdict: judge(step) }));
  return decideSteps(judged, plannedRates(plan).length);
}

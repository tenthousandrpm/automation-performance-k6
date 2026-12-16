import type { Verdict } from "./verdict.ts";

/** A Step that didn't meet every Target, and why. */
export interface FailedStep {
  /** The Step's rate: Journeys per second in a capacity test, logins per second in the login test. */
  rate: number;
  problems: string[];
}

/**
 * What a test whose rate rises in Steps found. The answer is the last Step that met every Target,
 * when a later Step missed one. Otherwise there is none:
 * - `none-passed`: the first Step already missed a Target
 * - `not-reached`: every planned Step met the Targets
 * - `invalid`: k6 couldn't keep up at a Step, so that Step says nothing about the Backend
 * - `incomplete`: the test stopped before a Step missed a Target or every planned Step ran
 */
export type StepsDecision =
  | { outcome: "found"; lastPassed: number; firstFailed: FailedStep }
  | { outcome: "none-passed"; firstFailed: FailedStep }
  | { outcome: "not-reached"; lastPassed: number }
  | { outcome: "invalid"; lastPassed: number | null; invalidStep: FailedStep }
  | { outcome: "incomplete"; lastPassed: number | null };

/** A Step's rate and its verdict, judged on its own requests. */
export interface JudgedStep {
  rate: number;
  verdict: Verdict;
}

/**
 * Decides from Steps judged in the order they ran, of `plannedSteps` in all. Steps after the first
 * that didn't meet every Target don't count.
 */
export function decideSteps(steps: readonly JudgedStep[], plannedSteps: number): StepsDecision {
  const index = steps.findIndex(({ verdict }) => verdict.outcome !== "met");
  const failed = steps[index];
  if (failed === undefined) {
    const lastPassed = steps.at(-1)?.rate ?? null;
    return lastPassed !== null && steps.length >= plannedSteps
      ? { outcome: "not-reached", lastPassed }
      : { outcome: "incomplete", lastPassed };
  }
  const firstFailed = { rate: failed.rate, problems: failed.verdict.problems };
  const passed = steps[index - 1];
  if (failed.verdict.outcome === "invalid") {
    return { outcome: "invalid", lastPassed: passed?.rate ?? null, invalidStep: firstFailed };
  }
  return passed === undefined
    ? { outcome: "none-passed", firstFailed }
    : { outcome: "found", lastPassed: passed.rate, firstFailed };
}

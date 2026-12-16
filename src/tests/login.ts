import type { Options } from "k6/options";
import { login } from "../journeys/login.ts";
import {
  type LoginPlan,
  loginScenarios,
  loginStepSeconds,
  loginSteps,
  loginThresholds,
} from "../login.ts";

// Logins per second at the first Step, and how many more at each Step after it. `make login` sets
// them.
const plan: LoginPlan = {
  firstRate: positiveNumber("FIRST_RATE"),
  increase: positiveNumber("RATE_INCREASE"),
  steps: loginSteps,
  stepSeconds: loginStepSeconds,
};

// The verdict on the saved results decides the run's outcome. The thresholds show each Step's
// login Target at the end of the run, and make k6 report each Step's figures. Users don't log in
// in `setup()`: the logins are what this test measures.
export const options: Options = {
  scenarios: loginScenarios(plan),
  thresholds: loginThresholds(plan),
  summaryTrendStats: ["avg", "med", "p(95)", "p(99)", "max"],
};

function positiveNumber(name: string): number {
  const value = Number(__ENV[name]);
  if (!(value > 0)) {
    throw new Error(
      `${name} must be a number of logins per second above 0, not "${__ENV[name] ?? ""}".`,
    );
  }
  return value;
}

export { login };

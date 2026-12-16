import type { LoginResults, LoginStep } from "./results.ts";
import { decideSteps, type StepsDecision } from "./steps.ts";
import { missedTargets, type Verdict } from "./verdict.ts";

/**
 * Decides the highest rate at which the Backend handles logins within their Target: the last Step
 * that met it, when a later Step missed it. Each Step is judged on its own logins, and Steps after
 * the first that didn't meet the Target don't count.
 */
export function decideLoginRate({ plan, steps }: LoginResults): StepsDecision {
  const judged = steps.map((step) => ({ rate: step.loginRate, verdict: judgeLoginStep(step) }));
  return decideSteps(judged, plan.steps);
}

/**
 * Decides whether one Step of the login test met the login Target.
 *
 * Logins that didn't start on time mean that all the Step's VUs were busy. If its slowest 1% of
 * logins couldn't have kept that many busy at its rate, k6 itself couldn't keep up, and slow
 * responses might be its fault, so the Step is invalid. The same reasoning as for a Journey's VUs.
 */
export function judgeLoginStep({ loginRate, measured }: LoginStep): Verdict {
  if (measured.login === undefined || measured.login.requests === 0) {
    return { outcome: "invalid", problems: ["login: no requests were measured"] };
  }
  const missed = missedTargets("login", measured.login);
  const { droppedLogins, p99Seconds, virtualUsers } = measured;
  const busyVirtualUsers = loginRate * p99Seconds;
  if (droppedLogins > 0 && busyVirtualUsers < virtualUsers) {
    return invalid(
      `${String(droppedLogins)} logins didn't start on time, although their slowest took ${String(p99Seconds)} s, short enough for ${String(Math.ceil(busyVirtualUsers))} of the Step's ${String(virtualUsers)} VUs`,
    );
  }
  if (droppedLogins > 0) {
    missed.push(
      `${String(droppedLogins)} logins didn't start on time, because the Backend was slow enough to keep all ${String(virtualUsers)} of the Step's VUs busy`,
    );
  }
  return { outcome: missed.length > 0 ? "missed" : "met", problems: missed };
}

/** An invalid Step, because k6 couldn't keep up for `reason`. */
function invalid(reason: string): Verdict {
  return {
    outcome: "invalid",
    problems: [`k6 couldn't keep up with the login rate: ${reason}`],
  };
}

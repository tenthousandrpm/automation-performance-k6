import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import type { LoginPlan } from "../src/login.ts";
import { loginStepsFromK6, measuredFromK6 } from "./k6-summary.ts";
import type { LoginStep, Measured } from "./results.ts";

const summaryPath = "results/k6-summary.json";

/**
 * Runs the Workload in k6's container at `arrivalRate` Journeys per second for `durationSeconds`,
 * and returns what it measured, or `undefined` if k6 failed. With `monitoring`, k6 also sends its
 * metrics to Prometheus.
 */
export function runWorkload(
  arrivalRate: number,
  durationSeconds: number,
  monitoring: boolean,
): Measured | undefined {
  const summary = runK6(
    "load.ts",
    { RATE: String(arrivalRate), DURATION: `${String(durationSeconds)}s` },
    monitoring,
  );
  return summary === undefined ? undefined : measuredFromK6(summary, arrivalRate, durationSeconds);
}

/**
 * Runs the login test in k6's container with `plan`'s first rate and increase, and returns each
 * Step's figures, or `undefined` if k6 failed. With `monitoring`, k6 also sends its metrics to
 * Prometheus.
 */
export function runLoginSteps(plan: LoginPlan, monitoring: boolean): LoginStep[] | undefined {
  const summary = runK6(
    "login.ts",
    { FIRST_RATE: String(plan.firstRate), RATE_INCREASE: String(plan.increase) },
    monitoring,
  );
  return summary === undefined ? undefined : loginStepsFromK6(summary, plan);
}

/**
 * Runs a test from `src/tests/` in k6's container with `env`, and returns k6's summary export, or
 * `undefined` if k6 failed.
 */
function runK6(
  script: string,
  env: Record<string, string>,
  monitoring: boolean,
): string | undefined {
  mkdirSync("results", { recursive: true });
  rmSync(summaryPath, { force: true });
  const k6 = spawnSync(
    "docker",
    [
      "compose",
      "run",
      "--rm",
      // As the current user, so that k6 can write the summary into results/.
      "--user",
      `${String(process.getuid?.() ?? 0)}:${String(process.getgid?.() ?? 0)}`,
      "--volume",
      `${process.cwd()}/results:/results`,
      "k6",
      "run",
      ...(monitoring ? ["--out", "experimental-prometheus-rw"] : []),
      ...Object.entries(env).flatMap(([name, value]) => ["--env", `${name}=${value}`]),
      "--summary-export",
      `/${summaryPath}`,
      `/src/tests/${script}`,
    ],
    { stdio: "inherit" },
  );
  // k6 exits with 99 when a threshold failed. The verdict decides the outcome then, as it does
  // otherwise.
  try {
    if ((k6.status !== 0 && k6.status !== 99) || !existsSync(summaryPath)) {
      const reason = k6.error?.message ?? `exit code ${String(k6.status ?? k6.signal)}`;
      console.error(`k6 failed: ${reason}`);
      return undefined;
    }
    return readFileSync(summaryPath, "utf8");
  } finally {
    // The load test's summary holds the tokens of the users that logged in.
    rmSync(summaryPath, { force: true });
  }
}

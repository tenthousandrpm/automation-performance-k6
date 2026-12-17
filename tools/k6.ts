import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import type { LoginPlan } from "../src/login.ts";
import type { SpikePlan } from "../src/spike.ts";
import { loginStepsFromK6, measuredFromK6, soakFromK6, spikeFromK6 } from "./k6-summary.ts";
import { sampleMemory } from "./memory.ts";
import type { LoginStep, Measured, MemorySample, SoakResults, SpikeResults } from "./results.ts";

const summaryPath = "results/k6-summary.json";

/**
 * Runs the Workload in k6's container at `arrivalRate` Journeys per second for `durationSeconds`,
 * and returns what it measured, or `undefined` if k6 failed. With `monitoring`, k6 also sends its
 * metrics to Prometheus.
 */
export async function runWorkload(
  arrivalRate: number,
  durationSeconds: number,
  monitoring: boolean,
): Promise<Measured | undefined> {
  const summary = await runK6(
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
export async function runLoginSteps(
  plan: LoginPlan,
  monitoring: boolean,
): Promise<LoginStep[] | undefined> {
  const summary = await runK6(
    "login.ts",
    { FIRST_RATE: String(plan.firstRate), RATE_INCREASE: String(plan.increase) },
    monitoring,
  );
  return summary === undefined ? undefined : loginStepsFromK6(summary, plan);
}

/**
 * Runs the spike test in k6's container with `plan`'s Normal Load, and returns what each phase and
 * window measured, or `undefined` if k6 failed. With `monitoring`, k6 also sends its metrics to
 * Prometheus.
 */
export async function runSpike(
  plan: SpikePlan,
  monitoring: boolean,
): Promise<Pick<SpikeResults, "phases" | "windows"> | undefined> {
  const summary = await runK6("spike.ts", { RATE: String(plan.normalLoad) }, monitoring);
  return summary === undefined ? undefined : spikeFromK6(summary, plan);
}

/** How often a soak test samples the containers' memory. */
const memoryIntervalSeconds = 30;

/**
 * Runs the soak test in k6's container at `arrivalRate` Journeys per second for `durationSeconds`,
 * samples the containers' memory meanwhile, and returns what it measured, or `undefined` if k6
 * failed. With `monitoring`, k6 also sends its metrics to Prometheus.
 */
export async function runSoak(
  arrivalRate: number,
  durationSeconds: number,
  monitoring: boolean,
): Promise<
  Pick<SoakResults, "measured" | "start" | "end" | "authentication" | "memory"> | undefined
> {
  const sampler = sampleMemory(memoryIntervalSeconds);
  const summary = await runK6(
    "soak.ts",
    { RATE: String(arrivalRate), DURATION_SECONDS: String(durationSeconds) },
    monitoring,
  );
  const samples = await sampler.stop();
  if (summary === undefined) {
    return undefined;
  }
  const { loadStartedAt, ...measured } = soakFromK6(summary, arrivalRate, durationSeconds);
  const memory: MemorySample[] = samples.map(({ at, bytes }) => ({
    seconds: Math.round((at - loadStartedAt) / 1000),
    bytes,
  }));
  return { ...measured, memory };
}

/**
 * Runs a test from `src/tests/` in k6's container with `env`, and returns k6's summary export, or
 * `undefined` if k6 failed.
 */
async function runK6(
  script: string,
  env: Record<string, string>,
  monitoring: boolean,
): Promise<string | undefined> {
  mkdirSync("results", { recursive: true });
  rmSync(summaryPath, { force: true });
  const k6 = spawn(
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
  const exit = await new Promise<{ status: number | null; reason: string }>((resolve) => {
    k6.on("error", (error) => {
      resolve({ status: null, reason: error.message });
    });
    k6.on("close", (status, signal) => {
      resolve({ status, reason: `exit code ${String(status ?? signal)}` });
    });
  });
  // k6 exits with 99 when a threshold failed. The verdict decides the outcome then, as it does
  // otherwise.
  try {
    if ((exit.status !== 0 && exit.status !== 99) || !existsSync(summaryPath)) {
      const { reason } = exit;
      console.error(`k6 failed: ${reason}`);
      return undefined;
    }
    return readFileSync(summaryPath, "utf8");
  } finally {
    // The load test's summary holds the tokens of the users that logged in.
    rmSync(summaryPath, { force: true });
  }
}

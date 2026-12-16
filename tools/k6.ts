import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { measuredFromK6 } from "./k6-summary.ts";
import type { Measured } from "./results.ts";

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
      "--env",
      `RATE=${String(arrivalRate)}`,
      "--env",
      `DURATION=${String(durationSeconds)}s`,
      "--summary-export",
      `/${summaryPath}`,
      "/src/tests/load.ts",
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
    return measuredFromK6(readFileSync(summaryPath, "utf8"), arrivalRate, durationSeconds);
  } finally {
    // It holds the tokens of the users that logged in.
    rmSync(summaryPath, { force: true });
  }
}

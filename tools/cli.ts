/**
 * Commands around saved results. Run by make:
 * - `check-cpu-pinning [--with-monitoring]`: stops if the configured CPU pinning can't be used,
 *   including monitoring's with `--with-monitoring`
 * - `record <k6 summary> --rate <Journeys/s> --duration <k6 duration> --dataset <id> [--monitoring]`:
 *   saves a load test's results and its top database queries in `results/`, then judges them.
 *   `--monitoring` says that k6 sent its metrics to Prometheus
 * - `judge <results file>`: judges saved results again
 * - `queries`: prints the database queries that took the most time since the last restore
 *
 * After judging, the exit code is 0 if the Targets were met, 1 if one was missed and 2 if the run
 * is invalid. A command that couldn't do its work exits with 3.
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { latencyTargets, workloadGroups } from "../src/targets.ts";
import { workload } from "../src/workload.ts";
import { measuredFromK6 } from "./k6-summary.ts";
import type { SavedResults } from "./results.ts";
import { topQueries } from "./queries.ts";
import { collectSetup, cpuPinningProblems } from "./setup.ts";
import { judge, type Outcome } from "./verdict.ts";

const exitCodes: Record<Outcome, number> = { met: 0, missed: 1, invalid: 2 };

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    rate: { type: "string" },
    duration: { type: "string" },
    dataset: { type: "string" },
    monitoring: { type: "boolean", default: false },
    "with-monitoring": { type: "boolean", default: false },
  },
});
const [command, file] = positionals;

switch (command) {
  case "check-cpu-pinning":
    checkCpuPinning();
    break;
  case "record":
    process.exitCode = report(record(required(file, "the k6 summary")));
    break;
  case "judge":
    process.exitCode = report(required(file, "the results file"));
    break;
  case "queries":
    try {
      process.stdout.write(topQueries("aligned"));
    } catch (error) {
      fail(`Couldn't read the top database queries: ${String(error)}`);
    }
    break;
  default:
    fail(`Unknown command: ${command ?? "(none)"}. See tools/cli.ts.`);
}

function checkCpuPinning(): void {
  const problems = cpuPinningProblems(values["with-monitoring"]);
  if (problems.length > 0) {
    fail(
      [
        "The CPU pinning can't be used on this machine:",
        ...problems.map((problem) => `  ${problem}`),
        "Set BACKEND_CPUSET, DB_CPUSET, K6_CPUSET and MONITORING_CPUSET in .env, or set them empty to not pin. See README.md.",
      ].join("\n"),
    );
  }
}

/** Saves the results of the run that wrote `summaryPath`, deletes the summary, and returns the saved file. */
function record(summaryPath: string): string {
  const arrivalRate = Number(required(values.rate, "--rate"));
  const duration = required(values.duration, "--duration");
  const dataset = required(values.dataset, "--dataset");
  if (!/^[0-9a-f]+$/.test(dataset)) {
    fail(`"${dataset}" isn't a Dataset identifier.`);
  }
  const durationSeconds = parseDuration(duration);
  const results: SavedResults = {
    test: "load",
    finishedAt: new Date().toISOString(),
    arrivalRate,
    durationSeconds,
    workload,
    setup: collectSetup(dataset, values.monitoring),
    measured: measuredFromK6(readFileSync(summaryPath, "utf8"), durationSeconds),
  };
  mkdirSync("results", { recursive: true });
  const path = `results/load-${results.finishedAt.replace(/:/g, "-").replace(/\.\d+Z$/, "Z")}.json`;
  writeFileSync(path, `${JSON.stringify(results, null, 2)}\n`);
  // Statistics on the run's database queries, which are reset when the Dataset is restored. The
  // run is judged even if they can't be saved.
  try {
    writeFileSync(path.replace(/\.json$/, "-queries.csv"), topQueries("csv"));
  } catch (error) {
    console.error(`Couldn't save the top database queries: ${String(error)}`);
  }
  // It holds the tokens of the users that logged in.
  rmSync(summaryPath);
  return path;
}

/** Prints the outcome of the saved results at `path`, and returns the exit code for it. */
function report(path: string): number {
  const results = JSON.parse(readFileSync(path, "utf8")) as SavedResults;
  const { measured } = results;
  const verdict = judge(results);
  const rows = workloadGroups.map((group) => {
    const result = measured.groups[group];
    const target = latencyTargets[group];
    if (result === undefined) {
      return [group, "0", "-", "-", "-"];
    }
    return [
      group,
      String(result.requests),
      String(result.failures),
      `${String(result.p95)} ms (${String(target.p95)})`,
      `${String(result.p99)} ms (${String(target.p99)})`,
    ];
  });
  const lines = [
    "",
    `Load test: ${String(results.arrivalRate)} Journeys/s for ${String(results.durationSeconds)} s, Dataset ${results.setup.dataset}`,
    `Measured: ${String(measured.journeysPerSecond)} Journeys/s, ${String(measured.requestsPerSecond)} requests/s, ` +
      `${String(measured.droppedJourneys)} Journeys dropped, at most ${String(measured.mostBusyVirtualUsers)} of ${String(measured.virtualUsers)} VUs busy, ${String(measured.logins)} logins and ` +
      `${String(measured.tokenRenewals)} token renewals during the load`,
    "",
    ...table([["Request group", "Requests", "Failed", "p95 (Target)", "p99 (Target)"], ...rows]),
    "",
    {
      met: "Targets met.",
      missed: "Targets missed:",
      invalid: "Run invalid, so it says nothing about the Targets:",
    }[verdict.outcome],
    ...verdict.problems.map((problem) => `  ${problem}`),
    `Results: ${path}`,
  ];
  console.log(lines.join("\n"));
  return exitCodes[verdict.outcome];
}

function table(rows: string[][]): string[] {
  const widths =
    rows[0]?.map((_, column) => Math.max(...rows.map((row) => row[column]?.length ?? 0))) ?? [];
  return rows.map((row) =>
    row
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join("  ")
      .trimEnd(),
  );
}

/** Seconds in a k6 duration such as `10m`, `90s` or `1h30m`. */
function parseDuration(duration: string): number {
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(duration);
  if (match === null || duration === "") {
    fail(`DURATION must look like 10m, 90s or 1h30m, not "${duration}".`);
  }
  const [, hours = "0", minutes = "0", seconds = "0"] = match;
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
}

function required(value: string | undefined, name: string): string {
  if (value === undefined || value === "") {
    fail(`Missing ${name}. See tools/cli.ts.`);
  }
  return value;
}

function fail(message: string): never {
  console.error(message);
  process.exit(3);
}

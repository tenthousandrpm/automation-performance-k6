/**
 * Commands around saved results. Run by make:
 * - `check-cpu-pinning [--with-monitoring]`: stops if the configured CPU pinning can't be used,
 *   including monitoring's with `--with-monitoring`
 * - `record <k6 summary> --rate <Journeys/s> --duration <k6 duration> --dataset <id> [--monitoring]`:
 *   saves a load test's results and its top database queries in `results/`, then judges them.
 *   `--monitoring` says that k6 sent its metrics to Prometheus
 * - `capacity --first <Journeys/s> --increase <Journeys/s> --maximum <Journeys/s>
 *   --step-duration <k6 duration> --dataset <id> [--monitoring]`: runs a capacity test, one k6 run
 *   per step, until a step doesn't meet every Target or the maximum is reached. Saves its results
 *   and top database queries in `results/`, then decides Capacity
 * - `judge <results file>`: judges saved results again, of either test
 * - `queries`: prints the database queries that took the most time since the last restore
 *
 * After judging a load test, the exit code is 0 if the Targets were met, 1 if one was missed and 2
 * if the run is invalid. After a capacity test, it is 0 if Capacity was found, 1 if the Backend
 * met the Targets at no step or at every step, and 2 if the test is invalid or stopped early. A
 * command that couldn't do its work exits with 3.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { latencyTargets, workloadGroups } from "../src/targets.ts";
import { workload } from "../src/workload.ts";
import { type CapacityDecision, decideCapacity, plannedRates } from "./capacity.ts";
import { measuredFromK6 } from "./k6-summary.ts";
import type { CapacityResults, LoadResults, SavedResults, Step } from "./results.ts";
import { topQueries } from "./queries.ts";
import { collectSetup, cpuPinningProblems } from "./setup.ts";
import { judge, type Outcome } from "./verdict.ts";

const exitCodes: Record<Outcome, number> = { met: 0, missed: 1, invalid: 2 };
const outcomeLabels: Record<Outcome, string> = {
  met: "Targets met",
  missed: "Targets missed",
  invalid: "invalid",
};
const capacityExitCodes: Record<CapacityDecision["outcome"], number> = {
  found: 0,
  "none-passed": 1,
  "not-reached": 1,
  invalid: 2,
  incomplete: 2,
};

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    rate: { type: "string" },
    duration: { type: "string" },
    first: { type: "string" },
    increase: { type: "string" },
    maximum: { type: "string" },
    "step-duration": { type: "string" },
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
  case "capacity":
    process.exitCode = report(runCapacityTest());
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
  const durationSeconds = parseDuration(duration);
  const results: LoadResults = {
    test: "load",
    finishedAt: new Date().toISOString(),
    arrivalRate,
    durationSeconds,
    workload,
    setup: collectSetup(datasetOption(), values.monitoring),
    measured: measuredFromK6(readFileSync(summaryPath, "utf8"), durationSeconds),
  };
  const path = save(results);
  saveTopQueries(path);
  // It holds the tokens of the users that logged in.
  rmSync(summaryPath);
  return path;
}

/**
 * Runs a capacity test and returns the file its results are saved in. Each step is a k6 run of its
 * own, so that it is judged on its own requests. The results are saved after every step, so that
 * a test that stops early keeps the steps it ran.
 */
function runCapacityTest(): string {
  const plan = {
    firstRate: positiveNumber(values.first, "--first"),
    increase: positiveNumber(values.increase, "--increase"),
    maximumRate: positiveNumber(values.maximum, "--maximum"),
    stepSeconds: parseDuration(required(values["step-duration"], "--step-duration")),
  };
  if (plan.maximumRate < plan.firstRate) {
    fail(
      `The maximum, ${String(plan.maximumRate)}, is below the first step, ${String(plan.firstRate)}.`,
    );
  }
  const results: CapacityResults = {
    test: "capacity",
    finishedAt: new Date().toISOString(),
    workload,
    setup: collectSetup(datasetOption(), values.monitoring),
    plan,
    steps: [],
  };
  const path = save(results);
  const rates = plannedRates(plan);
  for (const [index, arrivalRate] of rates.entries()) {
    console.log(
      `\nStep ${String(index + 1)} of at most ${String(rates.length)}: ${String(arrivalRate)} Journeys/s for ${String(plan.stepSeconds)} s`,
    );
    const step = runStep(arrivalRate, plan.stepSeconds);
    if (step === undefined) {
      break;
    }
    results.steps.push(step);
    results.finishedAt = new Date().toISOString();
    save(results, path);
    const verdict = judge(step);
    console.log(`Step at ${String(arrivalRate)} Journeys/s: ${outcomeLabels[verdict.outcome]}`);
    if (verdict.outcome !== "met") {
      break;
    }
  }
  saveTopQueries(path);
  return path;
}

/**
 * Runs the Workload at `arrivalRate` for `seconds` in k6, and returns what it measured, or
 * `undefined` if k6 failed. The load test's script does this, so the steps measure exactly what a
 * load test at their rate would.
 */
function runStep(arrivalRate: number, seconds: number): Step | undefined {
  const summaryPath = "results/k6-summary.json";
  rmSync(summaryPath, { force: true });
  const uid = process.getuid?.() ?? 0;
  const gid = process.getgid?.() ?? 0;
  const k6 = spawnSync(
    "docker",
    [
      "compose",
      "run",
      "--rm",
      // As the current user, so that k6 can write the summary into results/.
      "--user",
      `${String(uid)}:${String(gid)}`,
      "--volume",
      `${process.cwd()}/results:/results`,
      "k6",
      "run",
      ...(values.monitoring ? ["--out", "experimental-prometheus-rw"] : []),
      "--env",
      `RATE=${String(arrivalRate)}`,
      "--env",
      `DURATION=${String(seconds)}s`,
      "--summary-export",
      `/${summaryPath}`,
      "/src/tests/load.ts",
    ],
    { stdio: "inherit" },
  );
  // k6 exits with 99 when a threshold failed. The verdict decides the outcome then, as it does
  // otherwise.
  if ((k6.status !== 0 && k6.status !== 99) || !existsSync(summaryPath)) {
    console.error(
      `k6 failed (${k6.error?.message ?? `exit code ${String(k6.status ?? k6.signal)}`}), so the test stopped.`,
    );
    return undefined;
  }
  const measured = measuredFromK6(readFileSync(summaryPath, "utf8"), seconds);
  // It holds the tokens of the users that logged in.
  rmSync(summaryPath);
  return { arrivalRate, durationSeconds: seconds, measured };
}

/** Saves `results` in `path`, or in a new file named after the test and when it finished. */
function save(results: SavedResults, path?: string): string {
  mkdirSync("results", { recursive: true });
  const file =
    path ??
    `results/${results.test}-${results.finishedAt.replace(/:/g, "-").replace(/\.\d+Z$/, "Z")}.json`;
  writeFileSync(file, `${JSON.stringify(results, null, 2)}\n`);
  return file;
}

/**
 * Saves statistics on the run's database queries next to its results. They are reset when the
 * Dataset is restored. The run is judged even if they can't be saved.
 */
function saveTopQueries(resultsPath: string): void {
  try {
    writeFileSync(resultsPath.replace(/\.json$/, "-queries.csv"), topQueries("csv"));
  } catch (error) {
    console.error(`Couldn't save the top database queries: ${String(error)}`);
  }
}

function datasetOption(): string {
  const dataset = required(values.dataset, "--dataset");
  if (!/^[0-9a-f]+$/.test(dataset)) {
    fail(`"${dataset}" isn't a Dataset identifier.`);
  }
  return dataset;
}

/** Prints the outcome of the saved results at `path`, and returns the exit code for it. */
function report(path: string): number {
  const results = JSON.parse(readFileSync(path, "utf8")) as SavedResults;
  return results.test === "capacity" ? reportCapacity(results, path) : reportLoad(results, path);
}

function reportLoad(results: LoadResults, path: string): number {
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

function reportCapacity(results: CapacityResults, path: string): number {
  const { plan, steps } = results;
  const decision = decideCapacity(results);
  const rows = steps.map(({ arrivalRate, measured }) => [
    String(arrivalRate),
    String(measured.journeysPerSecond),
    String(measured.requestsPerSecond),
    String(measured.droppedJourneys),
    `${String(measured.mostBusyVirtualUsers)} of ${String(measured.virtualUsers)}`,
    outcomeLabels[judge({ measured }).outcome],
  ]);
  const lines = [
    "",
    `Capacity test: from ${String(plan.firstRate)} Journeys/s, ${String(plan.increase)} more every ${String(plan.stepSeconds)} s, ` +
      `up to ${String(plan.maximumRate)}, Dataset ${results.setup.dataset}`,
    "",
    ...table([
      ["Step (Journeys/s)", "Journeys/s", "Requests/s", "Dropped", "VUs busy", "Outcome"],
      ...rows,
    ]),
    "",
    ...capacityLines(decision),
    `Results: ${path}`,
  ];
  console.log(lines.join("\n"));
  return capacityExitCodes[decision.outcome];
}

/** What a capacity test found, in words. */
function capacityLines(decision: CapacityDecision): string[] {
  const rate = (journeysPerSecond: number) => `${String(journeysPerSecond)} Journeys/s`;
  const problems = (list: string[]) => list.map((problem) => `  ${problem}`);
  const lastPassed = (journeysPerSecond: number | null) =>
    journeysPerSecond === null
      ? "No step met every Target before it."
      : `The last step that met every Target was ${rate(journeysPerSecond)}.`;
  switch (decision.outcome) {
    case "found":
      return [
        `Capacity: ${rate(decision.capacity)}, the last step that met every Target.`,
        `The first step that missed one was ${rate(decision.firstFailed.arrivalRate)}:`,
        ...problems(decision.firstFailed.problems),
      ];
    case "none-passed":
      return [
        `No Capacity: the first step, ${rate(decision.firstFailed.arrivalRate)}, already missed a Target. Start lower with FIRST_RATE:`,
        ...problems(decision.firstFailed.problems),
      ];
    case "not-reached":
      return [
        `Capacity wasn't reached: every step up to the maximum, ${rate(decision.lastPassed)}, met every Target. Go higher with MAX_RATE.`,
      ];
    case "invalid":
      return [
        `No Capacity: the step at ${rate(decision.invalidStep.arrivalRate)} is invalid, so it says nothing about the Backend's limit:`,
        ...problems(decision.invalidStep.problems),
        lastPassed(decision.lastPassed),
      ];
    case "incomplete":
      return [
        "No Capacity: the test stopped before a step missed a Target or the maximum was reached.",
        lastPassed(decision.lastPassed),
      ];
  }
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

function positiveNumber(value: string | undefined, name: string): number {
  const number = Number(required(value, name));
  if (!(number > 0) || !Number.isFinite(number)) {
    fail(`${name} must be a number above 0, not "${String(value)}".`);
  }
  return number;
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

/**
 * Commands around saved results. Run by make:
 * - `check-cpu-pinning [--with-monitoring]`: stops if the configured CPU pinning can't be used,
 *   including monitoring's with `--with-monitoring`
 * - `load --rate <Journeys/s> --duration <k6 duration> --dataset <id> [--monitoring]`: runs a load
 *   test, saves its results and top database queries in `results/`, then judges them.
 *   `--monitoring` makes k6 send its metrics to Prometheus
 * - `capacity --first-rate <Journeys/s> --rate-increase <Journeys/s> --max-rate <Journeys/s>
 *   --dataset <id> [--monitoring]`: runs a capacity test, one k6 run per Step, until a Step doesn't
 *   meet every Target or the maximum is reached. Saves its results and top database queries in
 *   `results/`, then decides Capacity
 * - `login --first-rate <logins/s> --rate-increase <logins/s> --dataset <id> [--monitoring]`: runs
 *   the login test, saves its results and top database queries in `results/`, then decides the
 *   highest login rate that met the login Target
 * - `spike --rate <Journeys/s> --dataset <id> [--monitoring]`: runs the spike test from Normal Load
 *   `--rate`, saves its results and top database queries in `results/`, then decides whether and
 *   how soon the Backend recovered after the burst
 * - `soak --rate <Journeys/s> --duration <k6 duration> --dataset <id> [--monitoring]`: runs the
 *   soak test, samples the containers' memory meanwhile, saves its results and top database queries
 *   in `results/`, then compares the start of the run with its end
 * - `judge <results file>`: judges saved results again, of any of these tests
 * - `regression --dataset <id> [--monitoring] [--accept-different-setup]`: runs a load test at the
 *   Baseline's Arrival Rate and length, saves its results like `load`, and compares them with the
 *   Baseline. `--accept-different-setup` compares them although the setup differs, such as with
 *   fewer Gunicorn workers, but never a different load or Dataset
 * - `compare <results file> [--accept-different-setup]`: compares saved load test results with the
 *   Baseline again
 * - `baseline <results file>`: makes saved load test results the Baseline, replacing it
 * - `variation <results file>...`: shows how much repeated load tests of an unchanged Backend
 *   varied
 * - `queries`: prints the database queries that took the most time since the last restore
 *
 * After judging a load test, the exit code is 0 if the Targets were met, 1 if one was missed and 2
 * if the run is invalid. After a capacity test, it is 0 if Capacity was found, 1 if the Backend
 * met the Targets at no Step or at every Step, and 2 if the test is invalid or stopped early. The
 * login test exits the same way for its highest login rate. After a spike test, it is 0 if the
 * Backend recovered, 1 if it didn't or already missed a Target before the burst, and 2 if the run
 * is invalid. A soak test exits like a load test, where a slower end or an authentication failure
 * also counts as a missed Target. After comparing with the Baseline, it is 0 if there is no
 * Regression, 1 if there is one, and 2 if the runs can't be compared or either is invalid. A
 * command that couldn't do its work exits with 3.
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { loginStepSeconds, loginSteps } from "../src/login.ts";
import { soakComparedShare } from "../src/soak.ts";
import {
  phaseRate,
  phaseStartSeconds,
  spikePhases,
  spikePlan,
  spikeSeconds,
} from "../src/spike.ts";
import { latencyTargets, workloadGroups } from "../src/targets.ts";
import { workload } from "../src/workload.ts";
import { decideCapacity, plannedRates, stepSeconds } from "./capacity.ts";
import { runLoginSteps, runSoak, runSpike, runWorkload } from "./k6.ts";
import { decideLoginRate, judgeLoginStep } from "./login.ts";
import { topQueries } from "./queries.ts";
import {
  allowedIncrease,
  type Comparison,
  compareWithBaseline,
  normalVariation,
} from "./regression.ts";
import type {
  CapacityResults,
  GroupResult,
  LoadResults,
  LoginResults,
  SavedResults,
  SoakResults,
  SpikeResults,
} from "./results.ts";
import { collectSetup, cpuPinningProblems } from "./setup.ts";
import { judgeSoak, memoryChanges, soakChanges } from "./soak.ts";
import { decideSpike, type SpikeDecision, windowProblems } from "./spike.ts";
import type { StepsDecision } from "./steps.ts";
import { judge, type Outcome, type Verdict } from "./verdict.ts";

const exitCodes: Record<Outcome, number> = { met: 0, missed: 1, invalid: 2 };
const outcomeLabels: Record<Outcome, string> = {
  met: "Targets met",
  missed: "Targets missed",
  invalid: "invalid",
};
const comparisonExitCodes: Record<Comparison["outcome"], number> = {
  passed: 0,
  regression: 1,
  incomparable: 2,
  invalid: 2,
};
/** The Baseline: the saved load test results that later runs are compared with. */
const baselinePath = "baseline/load.json";
const stepsExitCodes: Record<StepsDecision["outcome"], number> = {
  found: 0,
  "none-passed": 1,
  "not-reached": 1,
  invalid: 2,
  incomplete: 2,
};

const spikeExitCodes: Record<SpikeDecision["outcome"], number> = {
  recovered: 0,
  "not-recovered": 1,
  "missed-before": 1,
  invalid: 2,
};

/** How a test whose rate rises in Steps words its outcome. */
interface StepsWording {
  /** A rate with its unit. */
  rate: (rate: number) => string;
  /** What the Steps are judged against, such as "every Target". */
  target: string;
  /** The first line when a later Step missed the Target, given the answer. */
  found: (lastPassed: string) => string;
  /** The settings that start the test lower, and that take it higher. */
  lower: string;
  higher: string;
}

const capacityWording: StepsWording = {
  rate: (journeysPerSecond) => `${String(journeysPerSecond)} Journeys/s`,
  target: "every Target",
  found: (lastPassed) => `Capacity: ${lastPassed}, the last Step that met every Target.`,
  lower: "FIRST_RATE",
  higher: "MAX_RATE",
};

const loginWording: StepsWording = {
  rate: (loginsPerSecond) => `${String(loginsPerSecond)} logins/s`,
  target: "the login Target",
  found: (lastPassed) =>
    `Highest login rate within the Target: ${lastPassed}, the last Step that met it.`,
  lower: "LOGIN_FIRST_RATE",
  higher: "LOGIN_FIRST_RATE or LOGIN_RATE_INCREASE",
};

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    rate: { type: "string" },
    duration: { type: "string" },
    "first-rate": { type: "string" },
    "rate-increase": { type: "string" },
    "max-rate": { type: "string" },
    dataset: { type: "string" },
    monitoring: { type: "boolean", default: false },
    "with-monitoring": { type: "boolean", default: false },
    "accept-different-setup": { type: "boolean", default: false },
  },
});
const [command, file] = positionals;

switch (command) {
  case "check-cpu-pinning":
    checkCpuPinning();
    break;
  case "load":
    process.exitCode = report(await runLoadTest());
    break;
  case "capacity":
    process.exitCode = report(await runCapacityTest());
    break;
  case "login":
    process.exitCode = report(await runLoginTest());
    break;
  case "spike":
    process.exitCode = report(await runSpikeTest());
    break;
  case "soak":
    process.exitCode = report(await runSoakTest());
    break;
  case "judge":
    process.exitCode = report(required(file, "the results file"));
    break;
  case "regression":
    process.exitCode = reportComparison(await runRegressionCheck());
    break;
  case "compare":
    process.exitCode = reportComparison(required(file, "the results file"));
    break;
  case "baseline":
    replaceBaseline(required(file, "the results file"));
    break;
  case "variation":
    reportVariation(positionals.slice(1));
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

/** Runs a load test, and returns the file its results are saved in. */
async function runLoadTest(): Promise<string> {
  const arrivalRate = positiveNumber(values.rate, "--rate");
  const durationSeconds = parseDuration(required(values.duration, "--duration"));
  return runAndSaveLoadTest(
    arrivalRate,
    durationSeconds,
    collectSetup(datasetOption(), values.monitoring),
  );
}

/**
 * Runs a load test at the Baseline's Arrival Rate and length, and returns the file its results are
 * saved in. Stops before the run if it couldn't be compared with the Baseline.
 */
async function runRegressionCheck(): Promise<string> {
  const baseline = readBaseline();
  const setup = collectSetup(datasetOption(), values.monitoring);
  // What this run will be, measured as the Baseline was, to find what differs before measuring.
  const planned: LoadResults = { ...baseline, workload, setup };
  const comparison = compareWithBaseline(baseline, planned, {
    acceptDifferentSetup: values["accept-different-setup"],
  });
  if (comparison.outcome === "incomparable") {
    fail(
      [
        "This run couldn't be compared with the Baseline, so it didn't start:",
        ...comparison.problems.map((problem) => `  ${problem}`),
        ...incomparableAdvice(comparison),
      ].join("\n"),
    );
  }
  return runAndSaveLoadTest(baseline.arrivalRate, baseline.durationSeconds, setup);
}

async function runAndSaveLoadTest(
  arrivalRate: number,
  durationSeconds: number,
  setup: LoadResults["setup"],
): Promise<string> {
  const measured = await runWorkload(arrivalRate, durationSeconds, values.monitoring);
  if (measured === undefined) {
    fail("The load test stopped.");
  }
  const results: LoadResults = {
    test: "load",
    finishedAt: new Date().toISOString(),
    arrivalRate,
    durationSeconds,
    workload,
    setup,
    measured,
  };
  const path = save(results);
  saveTopQueries(path);
  return path;
}

/**
 * Runs a capacity test and returns the file its results are saved in. Each Step is a k6 run of its
 * own, so that it is judged on its own requests. The results are saved after every Step, so that
 * a test that stops early keeps the Steps it ran.
 */
async function runCapacityTest(): Promise<string> {
  const plan = {
    firstRate: positiveNumber(values["first-rate"], "--first-rate"),
    increase: positiveNumber(values["rate-increase"], "--rate-increase"),
    maximumRate: positiveNumber(values["max-rate"], "--max-rate"),
    stepSeconds,
  };
  if (plan.maximumRate < plan.firstRate) {
    fail(
      `The maximum, ${String(plan.maximumRate)}, is below the first Step, ${String(plan.firstRate)}.`,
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
    const measured = await runWorkload(arrivalRate, stepSeconds, values.monitoring);
    if (measured === undefined) {
      break;
    }
    const step = { arrivalRate, durationSeconds: stepSeconds, measured };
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

/** Runs the login test, and returns the file its results are saved in. */
async function runLoginTest(): Promise<string> {
  const plan = {
    firstRate: positiveNumber(values["first-rate"], "--first-rate"),
    increase: positiveNumber(values["rate-increase"], "--rate-increase"),
    steps: loginSteps,
    stepSeconds: loginStepSeconds,
  };
  const setup = collectSetup(datasetOption(), values.monitoring);
  const steps = await runLoginSteps(plan, values.monitoring);
  if (steps === undefined) {
    fail("The login test stopped.");
  }
  const results: LoginResults = {
    test: "login",
    finishedAt: new Date().toISOString(),
    setup,
    plan,
    steps,
  };
  const path = save(results);
  saveTopQueries(path);
  return path;
}

/** Runs the spike test, and returns the file its results are saved in. */
async function runSpikeTest(): Promise<string> {
  const plan = spikePlan(positiveNumber(values.rate, "--rate"));
  const setup = collectSetup(datasetOption(), values.monitoring);
  const measured = await runSpike(plan, values.monitoring);
  if (measured === undefined) {
    fail("The spike test stopped.");
  }
  const results: SpikeResults = {
    test: "spike",
    finishedAt: new Date().toISOString(),
    workload,
    setup,
    plan,
    ...measured,
  };
  const path = save(results);
  saveTopQueries(path);
  return path;
}

/** Runs the soak test, and returns the file its results are saved in. */
async function runSoakTest(): Promise<string> {
  const arrivalRate = positiveNumber(values.rate, "--rate");
  const durationSeconds = parseDuration(required(values.duration, "--duration"));
  const setup = collectSetup(datasetOption(), values.monitoring);
  const measured = await runSoak(arrivalRate, durationSeconds, values.monitoring);
  if (measured === undefined) {
    fail("The soak test stopped.");
  }
  const results: SoakResults = {
    test: "soak",
    finishedAt: new Date().toISOString(),
    arrivalRate,
    durationSeconds,
    workload,
    setup,
    comparedSeconds: Math.round(durationSeconds * soakComparedShare),
    ...measured,
  };
  const path = save(results);
  saveTopQueries(path);
  return path;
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
  switch (results.test) {
    case "load":
      return reportLoad(results, path);
    case "capacity":
      return reportCapacity(results, path);
    case "login":
      return reportLogin(results, path);
    case "spike":
      return reportSpike(results, path);
    case "soak":
      return reportSoak(results, path);
  }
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

/**
 * Compares the saved load test results at `path` with the Baseline, prints what changed, and
 * returns the exit code for it.
 */
function reportComparison(path: string): number {
  const run = readLoadResults(path);
  const baseline = readBaseline();
  const comparison = compareWithBaseline(baseline, run, {
    acceptDifferentSetup: values["accept-different-setup"],
  });
  const change = (share: number) =>
    `${share >= 0 ? "+" : ""}${String(Math.round(share * 1000) / 10)}%`;
  const allowed = `${String(Math.round(allowedIncrease * 100))}%`;
  const rows = comparison.changes.map(
    ({ group, percentile, baseline: before, run: after, increase }) => [
      group,
      percentile,
      `${String(before)} ms`,
      `${String(after)} ms`,
      change(increase),
    ],
  );
  const verdict = judge(run);
  const lines = [
    "",
    `Regression check: ${path} against the Baseline, ${baselinePath}`,
    `Backend ${backendVersion(baseline)} in the Baseline, ${backendVersion(run)} in this run. ` +
      `The Baseline ran at ${String(baseline.arrivalRate)} Journeys/s for ${String(baseline.durationSeconds)} s, Dataset ${baseline.setup.dataset}`,
    ...(comparison.acceptedDifferences.length > 0
      ? [
          "Compared although the setup differs, as asked:",
          ...comparison.acceptedDifferences.map((difference) => `  ${difference}`),
        ]
      : []),
    ...(rows.length > 0
      ? ["", ...table([["Request group", "Percentile", "Baseline", "This run", "Change"], ...rows])]
      : []),
    "",
    ...{
      passed: [
        `No Regression: no request group's p95 or p99 rose more than ${allowed} above the Baseline's.`,
      ],
      regression: [`Regression: slower than the Baseline by more than ${allowed}:`],
      incomparable: ["Not compared, because the runs differ in more than the Backend:"],
      invalid: ["Not compared, because a run is invalid and says nothing about the Backend:"],
    }[comparison.outcome],
    ...comparison.problems.map((problem) => `  ${problem}`),
    ...(comparison.outcome === "incomparable" ? incomparableAdvice(comparison) : []),
    ...(comparison.outcome === "passed" || comparison.outcome === "regression"
      ? [`This run on its own: ${outcomeLabels[verdict.outcome]}.`]
      : []),
    `Results: ${path}`,
  ];
  console.log(lines.join("\n"));
  return comparisonExitCodes[comparison.outcome];
}

/** What to do about runs that couldn't be compared. */
function incomparableAdvice({ acceptedDifferences }: Comparison): string[] {
  return [
    values["accept-different-setup"] || acceptedDifferences.length > 0
      ? "A different load or Dataset is never compared."
      : "A different setup is only compared with ACCEPT_DIFFERENT_SETUP=1, and a different load or Dataset never.",
  ];
}

/** Makes the saved load test results at `path` the Baseline. */
function replaceBaseline(path: string): void {
  const results = readLoadResults(path);
  const verdict = judge(results);
  if (verdict.outcome === "invalid") {
    fail(
      [
        `${path} is invalid, so it can't be the Baseline:`,
        ...verdict.problems.map((problem) => `  ${problem}`),
      ].join("\n"),
    );
  }
  const previous = existsSync(baselinePath) ? readLoadResults(baselinePath) : undefined;
  mkdirSync("baseline", { recursive: true });
  copyFileSync(path, baselinePath);
  console.log(
    [
      previous === undefined
        ? `${path} is now the Baseline, in ${baselinePath}.`
        : `${path} replaced the Baseline from ${previous.finishedAt}, Backend ${backendVersion(previous)}, in ${baselinePath}.`,
      `Backend ${backendVersion(results)}, ${String(results.arrivalRate)} Journeys/s for ${String(results.durationSeconds)} s, Dataset ${results.setup.dataset}, ${outcomeLabels[verdict.outcome]}.`,
      "Commit it to keep it.",
    ].join("\n"),
  );
}

/** Prints how much the saved load test results at `paths` varied. */
function reportVariation(paths: string[]): void {
  if (paths.length < 2) {
    fail("Name at least two results files of the same load test.");
  }
  const runs = paths.map(readLoadResults);
  const [first] = runs;
  for (const [index, run] of runs.entries()) {
    const comparison = compareWithBaseline(first ?? run, run);
    if (comparison.outcome === "incomparable" || comparison.outcome === "invalid") {
      fail(
        [
          `${paths[index] ?? ""} can't be compared with ${paths[0] ?? ""}, taken as the Baseline:`,
          ...comparison.problems.map((problem) => `  ${problem}`),
        ].join("\n"),
      );
    }
  }
  const rows = normalVariation(runs).map(
    ({ group, percentile, lowest, highest, largestIncrease }) => [
      group,
      percentile,
      `${String(lowest)} ms`,
      `${String(highest)} ms`,
      `+${String(Math.round(largestIncrease * 1000) / 10)}%`,
    ],
  );
  console.log(
    [
      "",
      `Normal variation between ${String(runs.length)} runs:`,
      "",
      ...table([
        ["Request group", "Percentile", "Fastest", "Slowest", "Largest increase"],
        ...rows,
      ]),
      "",
      `The allowed increase is ${String(Math.round(allowedIncrease * 100))}%.`,
    ].join("\n"),
  );
}

function backendVersion(results: LoadResults): string {
  return results.setup.versions["backend"] ?? "unknown";
}

function readBaseline(): LoadResults {
  if (!existsSync(baselinePath)) {
    fail(`There is no Baseline in ${baselinePath}. Make one with make baseline.`);
  }
  return readLoadResults(baselinePath);
}

/** The load test results saved at `path`. */
function readLoadResults(path: string): LoadResults {
  const results = JSON.parse(readFileSync(path, "utf8")) as SavedResults;
  if (results.test !== "load") {
    fail(`${path} holds the results of a ${results.test} test, not a load test.`);
  }
  return results;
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
    ...stepsLines(decision, capacityWording),
    `Results: ${path}`,
  ];
  console.log(lines.join("\n"));
  return stepsExitCodes[decision.outcome];
}

function reportLogin(results: LoginResults, path: string): number {
  const { plan, steps } = results;
  const decision = decideLoginRate(results);
  const target = latencyTargets.login;
  const rows = steps.map((step) => {
    const { droppedLogins, login } = step.measured;
    return [
      String(step.loginRate),
      String(login?.requests ?? 0),
      String(login?.failures ?? "-"),
      String(droppedLogins),
      login === undefined ? "-" : `${String(login.p95)} ms (${String(target.p95)})`,
      login === undefined ? "-" : `${String(login.p99)} ms (${String(target.p99)})`,
      outcomeLabels[judgeLoginStep(step).outcome],
    ];
  });
  const lines = [
    "",
    `Login test: from ${String(plan.firstRate)} logins/s, ${String(plan.increase)} more every ${String(plan.stepSeconds)} s, ` +
      `${String(plan.steps)} Steps, Dataset ${results.setup.dataset}`,
    "",
    ...table([
      ["Step (logins/s)", "Logins", "Failed", "Dropped", "p95 (Target)", "p99 (Target)", "Outcome"],
      ...rows,
    ]),
    "",
    ...stepsLines(decision, loginWording),
    "",
    "Logins are slow on purpose: the Backend checks each password with Django's default hasher,",
    "PBKDF2 with a million rounds, so that stolen password hashes are expensive to guess. A low",
    "login rate is the cost of that protection, and isn't a Finding by itself.",
    `Results: ${path}`,
  ];
  console.log(lines.join("\n"));
  return stepsExitCodes[decision.outcome];
}

/** What a test whose rate rises in Steps found, in words. */
function stepsLines(decision: StepsDecision, wording: StepsWording): string[] {
  const { rate, target } = wording;
  const problems = (list: string[]) => list.map((problem) => `  ${problem}`);
  const lastPassed = (passed: number | null) =>
    passed === null
      ? `No Step met ${target} before it.`
      : `The last Step that met ${target} was ${rate(passed)}.`;
  switch (decision.outcome) {
    case "found":
      return [
        wording.found(rate(decision.lastPassed)),
        `The first Step that missed it was ${rate(decision.firstFailed.rate)}:`,
        ...problems(decision.firstFailed.problems),
      ];
    case "none-passed":
      return [
        `No answer: the first Step, ${rate(decision.firstFailed.rate)}, already missed ${target}. Start lower with ${wording.lower}:`,
        ...problems(decision.firstFailed.problems),
      ];
    case "not-reached":
      return [
        `The limit wasn't reached: every Step up to the last, ${rate(decision.lastPassed)}, met ${target}. Go higher with ${wording.higher}.`,
      ];
    case "invalid":
      return [
        `No answer: the Step at ${rate(decision.invalidStep.rate)} is invalid, so it says nothing about the Backend:`,
        ...problems(decision.invalidStep.problems),
        lastPassed(decision.lastPassed),
      ];
    case "incomplete":
      return [
        `No answer: the test stopped before a Step missed ${target} or every Step ran.`,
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

function reportSpike(results: SpikeResults, path: string): number {
  const { plan, phases, windows } = results;
  const decision = decideSpike(results);
  const phaseRows = spikePhases.map((phase) => {
    const { arrivalRate, measured } = phases[phase];
    return [
      phase,
      String(arrivalRate),
      String(measured.journeysPerSecond),
      String(measured.requestsPerSecond),
      String(measured.droppedJourneys),
      outcomeLabels[judge(phases[phase]).outcome],
    ];
  });
  const percentiles = (result: GroupResult | undefined) =>
    result === undefined ? "-" : `${String(result.p95)}, ${String(result.p99)}`;
  const windowRows = windows.map((window) => [
    `${String(window.startSeconds)}-${String(window.startSeconds + plan.windowSeconds)}`,
    window.phase,
    ...workloadGroups.map((group) => percentiles(window.groups[group])),
    windowProblems(window).length === 0 ? "met" : "missed",
  ]);
  const problems = (list: string[]) => list.map((problem) => `  ${problem}`);
  const burstLines = (burst: Verdict) =>
    burst.outcome === "met"
      ? ["The burst met every Target too."]
      : ["During the burst, which doesn't decide the outcome:", ...problems(burst.problems)];
  const lines = [
    "",
    `Spike test: ${String(plan.normalLoad)} Journeys/s, ${String(phaseRate(plan, "burst"))} from ` +
      `${String(phaseStartSeconds(plan, "burst"))} to ${String(phaseStartSeconds(plan, "after"))} s, ` +
      `then ${String(plan.normalLoad)} again to ${String(spikeSeconds(plan))} s, Dataset ${results.setup.dataset}`,
    "",
    ...table([
      ["Phase", "Journeys/s", "Measured", "Requests/s", "Dropped", "Outcome"],
      ...phaseRows,
    ]),
    "",
    "p95, p99 in ms of the Journeys that started in each window:",
    "",
    ...table([["Seconds", "Phase", ...workloadGroups, "Targets"], ...windowRows]),
    "",
    ...(() => {
      switch (decision.outcome) {
        case "recovered":
          return [
            decision.recoverySeconds === 0
              ? "Recovered: the Backend met every Target in every window after the burst."
              : `Recovered: the Backend met every Target again from ${String(decision.recoverySeconds)} s after the burst, ` +
                `in every window of ${String(plan.windowSeconds)} s to the end of the run.`,
            ...burstLines(decision.burst),
          ];
        case "not-recovered":
          return [
            "Not recovered: the last window of the run still missed a Target:",
            ...problems(decision.problems),
            ...burstLines(decision.burst),
          ];
        case "missed-before":
          return [
            "No answer: the Backend already missed a Target at Normal Load, before the burst:",
            ...problems(decision.problems),
          ];
        case "invalid":
          return [
            `Run invalid: k6 couldn't keep up during the ${decision.phase} phase, so it says nothing about the Backend:`,
            ...problems(decision.problems),
          ];
      }
    })(),
    `Results: ${path}`,
  ];
  console.log(lines.join("\n"));
  return spikeExitCodes[decision.outcome];
}

function reportSoak(results: SoakResults, path: string): number {
  const { measured, authentication, comparedSeconds } = results;
  const verdict = judgeSoak(results);
  const change = (share: number) =>
    `${share >= 0 ? "+" : ""}${String(Math.round(share * 1000) / 10)}%`;
  const mib = (bytes: number) => `${String(Math.round(bytes / 2 ** 20))} MiB`;
  const times = soakChanges(results).map(({ group, percentile, start, end, increase }) => [
    group,
    percentile,
    `${String(start)} ms`,
    `${String(end)} ms`,
    change(increase),
  ]);
  const memory = memoryChanges(results).map(({ container, start, end, increase }) => [
    container,
    mib(start),
    mib(end),
    change(increase),
  ]);
  const lines = [
    "",
    `Soak test: ${String(results.arrivalRate)} Journeys/s for ${String(results.durationSeconds)} s, Dataset ${results.setup.dataset}`,
    `Measured: ${String(measured.journeysPerSecond)} Journeys/s, ${String(measured.requestsPerSecond)} requests/s, ` +
      `${String(measured.droppedJourneys)} Journeys dropped, ${String(measured.logins)} logins and ` +
      `${String(measured.tokenRenewals)} token renewals during the load`,
    `Authentication: ${String(authentication.refused)} responses refused a token, ` +
      `${String(authentication.failedLogins)} logins and ${String(authentication.failedRenewals)} token renewals failed`,
    "",
    `The first ${String(comparedSeconds)} s against the last ${String(comparedSeconds)} s:`,
    "",
    ...table([["Request group", "Percentile", "Start", "End", "Change"], ...times]),
    "",
    ...(memory.length > 0
      ? table([["Container", "Memory at the start", "At the end", "Change"], ...memory])
      : ["No memory samples in both the start and the end."]),
    "Memory has no Target, so it is shown but not judged.",
    "",
    {
      met: "Targets met, as fast at the end as at the start, and users stayed logged in.",
      missed: "Failed:",
      invalid: "Run invalid, so it says nothing about the Backend:",
    }[verdict.outcome],
    ...verdict.problems.map((problem) => `  ${problem}`),
    `Results: ${path}`,
  ];
  console.log(lines.join("\n"));
  return exitCodes[verdict.outcome];
}

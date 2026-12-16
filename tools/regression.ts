import { type JudgedGroup, workloadGroups } from "../src/targets.ts";
import type { LoadResults } from "./results.ts";
import { judge } from "./verdict.ts";

/**
 * A request group's p95 or p99 may rise by this share above the Baseline's before it is a
 * Regression. Five load tests of an unchanged Backend differed by at most 8.5% (README.md), and
 * five runs show only part of the variation, so it is more than twice that.
 */
export const allowedIncrease = 0.2;

export interface Comparison {
  outcome: "passed" | "regression" | "incomparable" | "invalid";
  problems: string[];
  /** How the setup differs from the Baseline's, when told to accept that. */
  acceptedDifferences: string[];
  /** Each judged group's response times against the Baseline's. Empty if they weren't compared. */
  changes: Change[];
}

const percentiles = ["p95", "p99"] as const;

/** How one percentile of one request group's response times changed. */
export interface Change {
  group: JudgedGroup;
  percentile: (typeof percentiles)[number];
  /** Milliseconds. */
  baseline: number;
  run: number;
  /** The share it rose by, below 0 if it fell. */
  increase: number;
}

export interface ComparisonOptions {
  /** Compare runs whose setup differs, but never a different load or Dataset. */
  acceptDifferentSetup?: boolean;
}

/** Something a run's results depend on, which must be the same in both runs. */
interface Condition {
  name: string;
  /** `setup` may differ when told to accept that. The load and the Dataset never may. */
  kind: "load" | "setup";
  /** The value in words. */
  value: (results: LoadResults) => string;
}

/** A recorded value in words, for results saved before it was recorded too. */
function recorded<T>(value: T | undefined, words: (value: T) => string): string {
  return value === undefined ? "not recorded" : words(value);
}

const pinning = (cpus: string | null | undefined) => recorded(cpus, (list) => list ?? "not pinned");

/**
 * What both runs must have in common, in the order differences are listed. The Backend's version
 * may differ, because that is what the comparison is for. So may this repository's, which changes
 * with every commit, the Baseline's own included.
 */
function conditions(baseline: LoadResults, run: LoadResults): Condition[] {
  const otherSoftware = [
    ...new Set([...Object.keys(baseline.setup.versions), ...Object.keys(run.setup.versions)]),
  ].filter((software) => software !== "backend" && software !== "repository");
  return [
    { name: "Dataset", kind: "load", value: ({ setup }) => setup.dataset },
    {
      name: "Arrival Rate",
      kind: "load",
      value: ({ arrivalRate }) => `${String(arrivalRate)} Journeys/s`,
    },
    {
      name: "length",
      kind: "load",
      value: ({ durationSeconds }) => `${String(durationSeconds)} s`,
    },
    {
      name: "Workload",
      kind: "load",
      value: ({ workload }) =>
        Object.entries(workload)
          .map(([journey, share]) => `${journey} ${String(Math.round(share * 1000) / 10)}%`)
          .join(", "),
    },
    { name: "CPU", kind: "setup", value: ({ setup }) => setup.hardware.cpu },
    {
      name: "physical cores",
      kind: "setup",
      value: ({ setup }) => recorded(setup.hardware.cores ?? undefined, String),
    },
    {
      name: "hardware threads",
      kind: "setup",
      value: ({ setup }) => String(setup.hardware.threads),
    },
    {
      name: "memory",
      kind: "setup",
      value: ({ setup }) => `${String(setup.hardware.memoryGiB)} GiB`,
    },
    { name: "kernel", kind: "setup", value: ({ setup }) => setup.hardware.kernel },
    ...(["backend", "db", "k6", "monitoring"] as const).map((container): Condition => ({
      name: `CPUs of ${container}`,
      kind: "setup",
      value: ({ setup }) => pinning(setup.cpuPinning[container]),
    })),
    {
      name: "monitoring",
      kind: "setup",
      value: ({ setup }) => recorded(setup.monitoring, (on) => (on ? "on" : "off")),
    },
    {
      name: "Gunicorn workers",
      kind: "setup",
      value: ({ setup }) => recorded(setup.gunicornWorkers, String),
    },
    ...otherSoftware.map((software): Condition => ({
      name: `${software} version`,
      kind: "setup",
      value: ({ setup }) => recorded(setup.versions[software], String),
    })),
  ];
}

export function compareWithBaseline(
  baseline: LoadResults,
  run: LoadResults,
  { acceptDifferentSetup = false }: ComparisonOptions = {},
): Comparison {
  const differing = conditions(baseline, run).filter(({ value }) => value(baseline) !== value(run));
  const describe = ({ name, value }: Condition) =>
    `${name}: ${value(baseline)} in the Baseline, ${value(run)} in this run`;
  const accepted = acceptDifferentSetup ? differing.filter(({ kind }) => kind === "setup") : [];
  const acceptedDifferences = accepted.map(describe);
  const refused = differing.filter((condition) => !accepted.includes(condition));
  if (refused.length > 0) {
    return {
      outcome: "incomparable",
      problems: refused.map(describe),
      acceptedDifferences,
      changes: [],
    };
  }
  const invalid = (
    [
      ["The Baseline", baseline],
      ["This run", run],
    ] as const
  ).flatMap(([which, results]) => {
    const verdict = judge(results);
    return verdict.outcome === "invalid"
      ? verdict.problems.map((problem) => `${which}: ${problem}`)
      : [];
  });
  if (invalid.length > 0) {
    return { outcome: "invalid", problems: invalid, acceptedDifferences, changes: [] };
  }
  const changes = workloadGroups.flatMap((group) => {
    const before = baseline.measured.groups[group];
    const after = run.measured.groups[group];
    // Both runs are valid, so every judged group has requests.
    if (before === undefined || after === undefined) {
      return [];
    }
    return percentiles.map((percentile): Change => ({
      group,
      percentile,
      baseline: before[percentile],
      run: after[percentile],
      increase: after[percentile] / before[percentile] - 1,
    }));
  });
  const problems = changes
    .filter(({ increase }) => increase > allowedIncrease)
    .map(
      ({ group, percentile, baseline: before, run: after, increase }) =>
        `${group}: ${percentile} is ${ms(after)}, ${percent(increase)} more than the Baseline's ${ms(before)}`,
    );
  return {
    outcome: problems.length > 0 ? "regression" : "passed",
    problems,
    acceptedDifferences,
    changes,
  };
}

function ms(milliseconds: number): string {
  return `${String(Math.round(milliseconds * 10) / 10)} ms`;
}

function percent(share: number): string {
  // One decimal, so that an increase just above the allowed one doesn't look equal to it.
  return `${String(Math.round(share * 1000) / 10)}%`;
}

/** How much one percentile of one request group varied between repeated runs. */
export interface Variation {
  group: JudgedGroup;
  percentile: (typeof percentiles)[number];
  /** Milliseconds, in the fastest and the slowest run. */
  lowest: number;
  highest: number;
  /**
   * The most it rose from one run to another: from the fastest to the slowest. The Baseline may be
   * any of the runs and a later run any other, so the allowed difference must be above this.
   */
  largestIncrease: number;
}

/** The normal variation between `runs` of an unchanged Backend, per request group and percentile. */
export function normalVariation(runs: LoadResults[]): Variation[] {
  return workloadGroups.flatMap((group) =>
    percentiles.map((percentile): Variation => {
      const values = runs.map(({ measured }) => measured.groups[group]?.[percentile] ?? NaN);
      const lowest = Math.min(...values);
      const highest = Math.max(...values);
      return { group, percentile, lowest, highest, largestIncrease: highest / lowest - 1 };
    }),
  );
}

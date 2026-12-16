import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { allowedIncrease, compareWithBaseline, normalVariation } from "./regression.ts";
import type { JudgedGroup } from "../src/targets.ts";
import type { GroupResult, LoadResults } from "./results.ts";

function savedRun(name: string): LoadResults {
  const url = new URL(`saved-results/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as LoadResults;
}

/** `results` as if measured with `workers` Gunicorn workers. */
function withWorkers(results: LoadResults, workers: number): LoadResults {
  results.setup.gunicornWorkers = workers;
  return results;
}

/** `results` with one request group measured differently. */
function withGroup(
  results: LoadResults,
  group: JudgedGroup,
  changes: Partial<GroupResult>,
): LoadResults {
  const measured = results.measured.groups[group];
  assert.ok(measured, `The saved run has no ${group} group`);
  results.measured.groups[group] = { ...measured, ...changes };
  return results;
}

describe("comparing a load test with the Baseline", () => {
  it("passes when the run measured the same as the Baseline", () => {
    const comparison = compareWithBaseline(savedRun("targets-met"), savedRun("targets-met"));
    assert.equal(comparison.outcome, "passed");
    assert.deepEqual(comparison.problems, []);
  });

  it("finds a Regression when a group's p95 doubled, and says by how much", () => {
    // simple-read's p95 is 45.1 ms in the Baseline.
    const run = withGroup(savedRun("targets-met"), "simple-read", { p95: 90.2 });
    const comparison = compareWithBaseline(savedRun("targets-met"), run);
    assert.equal(comparison.outcome, "regression");
    assert.deepEqual(comparison.problems, [
      "simple-read: p95 is 90.2 ms, 100% more than the Baseline's 45.1 ms",
    ]);
    assert.deepEqual(
      comparison.changes.find(
        ({ group, percentile }) => group === "simple-read" && percentile === "p95",
      ),
      { group: "simple-read", percentile: "p95", baseline: 45.1, run: 90.2, increase: 1 },
    );
    assert.equal(comparison.changes.length, 6, "p95 and p99 of each of the 3 groups");
  });

  it("refuses to compare runs that started from different Datasets, and says what differs", () => {
    const run = savedRun("targets-met");
    run.setup.dataset = "0123456789ab";
    const comparison = compareWithBaseline(savedRun("targets-met"), run);
    assert.equal(comparison.outcome, "incomparable");
    assert.deepEqual(comparison.problems, [
      "Dataset: 3f9a1c0b7d2e in the Baseline, 0123456789ab in this run",
    ]);
  });

  it("refuses to compare runs with a different Arrival Rate or CPU pinning, naming each difference", () => {
    const run = savedRun("targets-met");
    run.arrivalRate = 20;
    run.setup.cpuPinning.k6 = "4-7";
    const comparison = compareWithBaseline(savedRun("targets-met"), run);
    assert.equal(comparison.outcome, "incomparable");
    assert.deepEqual(comparison.problems, [
      "Arrival Rate: 10 Journeys/s in the Baseline, 20 Journeys/s in this run",
      "CPUs of k6: 4-5,12-13 in the Baseline, 4-7 in this run",
    ]);
  });

  it("refuses to compare a run with fewer Gunicorn workers without being told to", () => {
    const run = withGroup(withWorkers(savedRun("targets-met"), 2), "article-list", { p95: 400 });
    const comparison = compareWithBaseline(withWorkers(savedRun("targets-met"), 4), run);
    assert.equal(comparison.outcome, "incomparable");
    assert.deepEqual(comparison.problems, ["Gunicorn workers: 4 in the Baseline, 2 in this run"]);
  });

  it("compares a run with fewer Gunicorn workers when told to accept a different setup, and still names the difference", () => {
    // article-list's p95 is 180.4 ms in the Baseline.
    const run = withGroup(withWorkers(savedRun("targets-met"), 2), "article-list", { p95: 400 });
    const comparison = compareWithBaseline(withWorkers(savedRun("targets-met"), 4), run, {
      acceptDifferentSetup: true,
    });
    assert.equal(comparison.outcome, "regression");
    assert.deepEqual(comparison.problems, [
      "article-list: p95 is 400 ms, 121.7% more than the Baseline's 180.4 ms",
    ]);
    assert.deepEqual(comparison.acceptedDifferences, [
      "Gunicorn workers: 4 in the Baseline, 2 in this run",
    ]);
  });

  it("refuses a different Arrival Rate even when told to accept a different setup", () => {
    const run = withWorkers(savedRun("targets-met"), 2);
    run.arrivalRate = 14;
    const comparison = compareWithBaseline(withWorkers(savedRun("targets-met"), 4), run, {
      acceptDifferentSetup: true,
    });
    assert.equal(comparison.outcome, "incomparable");
    assert.deepEqual(comparison.problems, [
      "Arrival Rate: 10 Journeys/s in the Baseline, 14 Journeys/s in this run",
    ]);
  });

  it("refuses runs that differ in length, Workload, hardware, monitoring or the versions of other software", () => {
    const run = savedRun("targets-met");
    run.durationSeconds = 300;
    run.workload = { anonymousReader: 0.8, loggedInReader: 0.1, writer: 0.1 };
    run.setup.hardware.memoryGiB = 62.5;
    run.setup.monitoring = true;
    run.setup.versions["postgres"] = "postgres:18.8";
    const comparison = compareWithBaseline(savedRun("targets-met"), run);
    assert.equal(comparison.outcome, "incomparable");
    assert.deepEqual(comparison.problems, [
      "length: 600 s in the Baseline, 300 s in this run",
      "Workload: anonymousReader 70%, loggedInReader 20%, writer 10% in the Baseline, anonymousReader 80%, loggedInReader 10%, writer 10% in this run",
      "memory: 30.5 GiB in the Baseline, 62.5 GiB in this run",
      "monitoring: not recorded in the Baseline, on in this run",
      "postgres version: postgres:18.7 in the Baseline, postgres:18.8 in this run",
    ]);
  });

  it("compares runs of different Backend versions, because that is what it compares", () => {
    const run = savedRun("targets-met");
    run.setup.versions["backend"] = "1234567890ab";
    run.setup.versions["repository"] = "fedcba987654-dirty";
    const comparison = compareWithBaseline(savedRun("targets-met"), run);
    assert.equal(comparison.outcome, "passed");
    assert.deepEqual(comparison.acceptedDifferences, []);
  });

  it("doesn't compare a run in which k6 couldn't keep up, because it says nothing about the Backend", () => {
    const run = withGroup(savedRun("targets-met"), "write", { p95: 950 });
    const writer = run.measured.journeyResults?.writer;
    assert.ok(writer, "The saved run has no results for the writer");
    // Its slowest Journeys took 3 s, enough to keep 3 of its 10 VUs busy, so k6 fell behind.
    Object.assign(writer, { droppedJourneys: 5, p99Seconds: 3 });
    run.measured.droppedJourneys = 5;
    const comparison = compareWithBaseline(savedRun("targets-met"), run);
    assert.equal(comparison.outcome, "invalid");
    assert.deepEqual(comparison.problems, [
      "This run: k6 couldn't keep up with the Arrival Rate: 5 writer Journeys didn't start on time, although their slowest took 3 s, short enough for 3 of its 10 VUs",
    ]);
  });
});

/** The 5 load tests of an unchanged Backend that measured normal variation, see README.md. */
const unchangedBackendRuns = [1, 2, 3, 4, 5].map((run) => `unchanged-backend-${String(run)}`);

describe("comparing load tests of an unchanged Backend", () => {
  it("passes each of them against each other, because they differ only by normal variation", () => {
    for (const baseline of unchangedBackendRuns) {
      for (const run of unchangedBackendRuns) {
        const comparison = compareWithBaseline(savedRun(baseline), savedRun(run));
        assert.equal(comparison.outcome, "passed", `${run} against ${baseline}`);
      }
    }
  });

  it("varies by less than half the allowed increase between them", () => {
    const largest = Math.max(
      ...normalVariation(unchangedBackendRuns.map(savedRun)).map(
        ({ largestIncrease }) => largestIncrease,
      ),
    );
    // simple-read's p95, from 20.27 ms to 22 ms.
    assert.equal(Math.round(largest * 1000) / 10, 8.5);
    assert.ok(largest < allowedIncrease / 2);
  });

  it("finds a Regression just above the allowed increase, but not just below it", () => {
    // simple-read's p95 is 20.61 ms in the 4th run.
    const baseline = savedRun("unchanged-backend-4");
    const below = withGroup(savedRun("unchanged-backend-4"), "simple-read", { p95: 24.7 });
    const above = withGroup(savedRun("unchanged-backend-4"), "simple-read", { p95: 24.8 });
    assert.equal(compareWithBaseline(baseline, below).outcome, "passed");
    assert.deepEqual(compareWithBaseline(baseline, above).problems, [
      "simple-read: p95 is 24.8 ms, 20.3% more than the Baseline's 20.6 ms",
    ]);
  });
});

describe("checking the unchanged Backend after the Baseline was chosen", () => {
  it("passes, within 3% of the Baseline", () => {
    const comparison = compareWithBaseline(
      savedRun("unchanged-backend-4"),
      savedRun("unchanged-backend-checked"),
    );
    assert.equal(comparison.outcome, "passed");
    const largest = Math.max(...comparison.changes.map(({ increase }) => increase));
    // write's p99, from 21.98 ms to 22.62 ms.
    assert.equal(Math.round(largest * 1000) / 10, 2.9);
  });
});

describe("comparing a load test of a Backend with 2 Gunicorn workers instead of 4", () => {
  it("refuses it without being told to accept a different setup", () => {
    const comparison = compareWithBaseline(
      savedRun("unchanged-backend-4"),
      savedRun("two-gunicorn-workers"),
    );
    assert.equal(comparison.outcome, "incomparable");
    assert.deepEqual(comparison.problems, ["Gunicorn workers: 4 in the Baseline, 2 in this run"]);
  });

  it("finds the Regression in writes when told to, although the run met every Target", () => {
    const comparison = compareWithBaseline(
      savedRun("unchanged-backend-4"),
      savedRun("two-gunicorn-workers"),
      { acceptDifferentSetup: true },
    );
    assert.equal(comparison.outcome, "regression");
    assert.deepEqual(comparison.problems, [
      "write: p95 is 59.8 ms, 202.5% more than the Baseline's 19.8 ms",
      "write: p99 is 66.1 ms, 200.5% more than the Baseline's 22 ms",
    ]);
  });
});

describe("measuring normal variation", () => {
  it("gives each percentile's range, and the most it rose between any two runs", () => {
    const runs = [40, 50, 44].map((p95) =>
      withGroup(savedRun("targets-met"), "simple-read", { p95 }),
    );
    const simpleReadP95 = normalVariation(runs).find(
      ({ group, percentile }) => group === "simple-read" && percentile === "p95",
    );
    // From the fastest run, 40 ms, to the slowest, 50 ms.
    assert.deepEqual(simpleReadP95, {
      group: "simple-read",
      percentile: "p95",
      lowest: 40,
      highest: 50,
      largestIncrease: 0.25,
    });
  });
});

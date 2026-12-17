import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { decideCapacity } from "./capacity.ts";
import { decideLoginRate } from "./login.ts";
import type {
  CapacityResults,
  LoadResults,
  LoginResults,
  SoakResults,
  SpikeResults,
} from "./results.ts";
import { judgeSoak, soakChanges } from "./soak.ts";
import { decideSpike } from "./spike.ts";
import { judge } from "./verdict.ts";

// The README publishes results measured on the reference machine. These tests check that its main
// figures match the saved runs, and that the verdict logic decides the same outcomes from them.

/** One of the runs the README publishes, committed in `docs/results/` under its saved name. */
function published(name: string): unknown {
  const url = new URL(`../docs/results/${name}`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8"));
}

const capacityRuns = [
  "capacity-2026-12-16T16-05-47Z.json",
  "capacity-2026-12-16T16-22-08Z.json",
  "capacity-2026-12-16T16-38-30Z.json",
];

const loginRuns = [
  "login-2026-12-16T23-02-46Z.json",
  "login-2026-12-16T23-08-21Z.json",
  "login-2026-12-16T23-14-12Z.json",
  "login-2026-12-16T23-19-21Z.json",
];

/** Each spike test run and how many seconds after the burst it recovered. */
const spikeRuns = [
  { run: "spike-2026-12-17T00-56-37Z.json", recoverySeconds: 10 },
  { run: "spike-2026-12-17T01-06-22Z.json", recoverySeconds: 20 },
  { run: "spike-2026-12-17T02-19-34Z.json", recoverySeconds: 10 },
];

describe("the results published in the README", () => {
  it("Capacity is 28 Journeys per second, and each of the three runs first missed a Target at 30", () => {
    for (const run of capacityRuns) {
      const decision = decideCapacity(published(run) as CapacityResults);
      assert.equal(decision.outcome, "found", run);
      assert.equal(decision.lastPassed, 28, run);
      assert.equal(decision.firstFailed.rate, 30, run);
    }
  });

  it("the load test at Normal Load, 14 Journeys per second, met every Target, with the p95s the README gives", () => {
    const results = published("load-2026-12-16T17-06-35Z.json") as LoadResults;
    assert.equal(results.arrivalRate, 14);
    assert.deepEqual(judge(results), { outcome: "met", problems: [] });
    const p95 = Object.entries(results.measured.groups).map(
      ([group, measured]) => `${group} ${measured.p95.toFixed(1)} ms`,
    );
    assert.deepEqual(p95, ["article-list 72.6 ms", "simple-read 20.3 ms", "write 19.9 ms"]);
  });

  it("the Backend handles 12 logins per second within the login Target, and each of the four runs missed it at 14", () => {
    for (const run of loginRuns) {
      const decision = decideLoginRate(published(run) as LoginResults);
      assert.equal(decision.outcome, "found", run);
      assert.equal(decision.lastPassed, 12, run);
      assert.equal(decision.firstFailed.rate, 14, run);
    }
  });

  it("the Backend recovered within 10 to 20 seconds of a burst at 3 times Normal Load", () => {
    for (const { run, recoverySeconds } of spikeRuns) {
      const decision = decideSpike(published(run) as SpikeResults);
      assert.equal(decision.outcome, "recovered", run);
      assert.equal(decision.recoverySeconds, recoverySeconds, run);
      assert.equal(decision.burst.outcome, "missed", run);
    }
  });

  it("the soak test failed because article lists got 22% slower in an hour, and nothing else did", () => {
    const results = published("soak-2026-12-17T02-06-39Z.json") as SoakResults;
    assert.equal(results.durationSeconds, 3600);
    assert.equal(results.measured.tokenRenewals, 838);
    const { outcome, problems } = judgeSoak(results);
    assert.equal(outcome, "missed");
    assert.deepEqual(problems, [
      "article-list: p95 rose from 74 ms at the start to 90.5 ms at the end, by 22.3%, more than the 20% allowed",
      "article-list: p99 rose from 78.4 ms at the start to 95 ms at the end, by 21.1%, more than the 20% allowed",
    ]);
    const changes = soakChanges(results).map(
      ({ group, percentile, increase }) => `${group} ${percentile} ${(increase * 100).toFixed(1)}%`,
    );
    assert.deepEqual(changes, [
      "article-list p95 22.3%",
      "article-list p99 21.1%",
      "simple-read p95 1.5%",
      "simple-read p99 3.6%",
      "write p95 11.4%",
      "write p99 12.9%",
    ]);
  });
});

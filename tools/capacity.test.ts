import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { decideCapacity, plannedRates } from "./capacity.ts";
import type { CapacityResults, Step } from "./results.ts";

/**
 * A capacity test whose steps at 10 and 20 Journeys/s met every Target, and whose step at 30
 * missed article-list's.
 */
function savedRun(): CapacityResults {
  const url = new URL("saved-results/capacity-missed-at-third-step.json", import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as CapacityResults;
}

/** The saved run's step at `arrivalRate`. */
function stepAt(results: CapacityResults, arrivalRate: number): Step {
  const step = results.steps.find((candidate) => candidate.arrivalRate === arrivalRate);
  assert.ok(step, `The saved run has no step at ${String(arrivalRate)} Journeys/s`);
  return step;
}

describe("deciding Capacity", () => {
  it("is the last step before the one that missed a Target, which it names", () => {
    assert.deepEqual(decideCapacity(savedRun()), {
      outcome: "found",
      capacity: 20,
      firstFailed: {
        arrivalRate: 30,
        problems: [
          "article-list: p95 is 612.7 ms, the Target is 400 ms",
          "article-list: p99 is 1450.1 ms, the Target is 1000 ms",
        ],
      },
    });
  });

  it("has no answer when the first step already missed a Target", () => {
    const results = savedRun();
    results.steps = results.steps.slice(0, 1);
    const write = stepAt(results, 10).measured.groups.write;
    assert.ok(write);
    write.failures = 5;
    assert.deepEqual(decideCapacity(results), {
      outcome: "none-passed",
      firstFailed: {
        arrivalRate: 10,
        problems: ["write: 0.806% of requests failed (5 of 620), the Target is below 0.1%"],
      },
    });
  });

  it("isn't reached when every step up to the maximum met the Targets", () => {
    const results = savedRun();
    results.plan.maximumRate = 25;
    results.steps = results.steps.slice(0, 2);
    assert.deepEqual(decideCapacity(results), { outcome: "not-reached", lastPassed: 20 });
  });

  it("has no answer when k6 couldn't keep up, rather than taking that step as the Backend's limit", () => {
    const results = savedRun();
    // The step also missed a Target, which might be k6's fault.
    stepAt(results, 30).measured.droppedJourneys = 40;
    assert.deepEqual(decideCapacity(results), {
      outcome: "invalid",
      lastPassed: 20,
      invalidStep: {
        arrivalRate: 30,
        problems: [
          "k6 couldn't keep up with the Arrival Rate: 40 Journeys didn't start on time, although only 88 of its 300 VUs were busy",
        ],
      },
    });
  });

  it("has no answer when the test stopped before a step missed a Target or the maximum was reached", () => {
    const results = savedRun();
    results.steps = results.steps.slice(0, 2);
    assert.deepEqual(decideCapacity(results), { outcome: "incomplete", lastPassed: 20 });
    results.steps = [];
    assert.deepEqual(decideCapacity(results), { outcome: "incomplete", lastPassed: null });
  });
});

describe("planning a capacity test's steps", () => {
  it("raises the Arrival Rate from the first step by the increase, up to the maximum", () => {
    const plan = { firstRate: 10, increase: 15, maximumRate: 50, stepSeconds: 120 };
    assert.deepEqual(plannedRates(plan), [10, 25, 40]);
  });

  it("keeps a maximum that a fractional increase reaches exactly", () => {
    // 0.1 + 3 × 0.2 is a little above 0.7 in floating point.
    const plan = { firstRate: 0.1, increase: 0.2, maximumRate: 0.7, stepSeconds: 120 };
    assert.deepEqual(plannedRates(plan), [0.1, 0.3, 0.5, 0.7]);
  });
});

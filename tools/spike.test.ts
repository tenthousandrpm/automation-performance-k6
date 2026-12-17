import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { SpikeResults, SpikeWindow } from "./results.ts";
import { decideSpike } from "./spike.ts";

/**
 * A spike test at 14 Journeys/s, with a burst at 42 between 60 and 120 s. The Backend met every
 * Target before the burst, missed them all during it, and met them again from the window that
 * starts 10 s after it.
 */
function savedRun(): SpikeResults {
  const url = new URL("saved-results/spike-recovered-after-ten-seconds.json", import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as SpikeResults;
}

/** The saved run's window that starts `startSeconds` after the load started. */
function windowAt(results: SpikeResults, startSeconds: number): SpikeWindow {
  const window = results.windows.find((candidate) => candidate.startSeconds === startSeconds);
  assert.ok(window, `The saved run has no window at ${String(startSeconds)} s`);
  return window;
}

describe("deciding whether the Backend recovered from a spike", () => {
  it("says how soon after the burst the Backend met every Target again, and what the burst missed", () => {
    assert.deepEqual(decideSpike(savedRun()), {
      outcome: "recovered",
      recoverySeconds: 10,
      burst: {
        outcome: "missed",
        problems: [
          "article-list: p95 is 4246.7 ms, the Target is 400 ms",
          "article-list: p99 is 4321.6 ms, the Target is 1000 ms",
          "simple-read: p95 is 4164.1 ms, the Target is 200 ms",
          "simple-read: p99 is 4237.8 ms, the Target is 500 ms",
          "write: p95 is 4171.5 ms, the Target is 500 ms",
          "write: p99 is 4239.7 ms, the Target is 1000 ms",
          "373 anonymousReader Journeys didn't start on time, because the Backend was slow enough to keep all 294 of its VUs busy",
          "106 loggedInReader Journeys didn't start on time, because the Backend was slow enough to keep all 84 of its VUs busy",
          "13 writer Journeys didn't start on time, because the Backend was slow enough to keep all 42 of its VUs busy",
        ],
      },
    });
  });

  it("counts recovery from the last window that missed a Target, not the first that met them", () => {
    const results = savedRun();
    const { write } = windowAt(results, 200).groups;
    assert.ok(write);
    write.p99 = 1500;
    const decision = decideSpike(results);
    assert.equal(decision.outcome, "recovered");
    assert.equal("recoverySeconds" in decision && decision.recoverySeconds, 90);
  });

  it("says the Backend didn't recover when the last window missed a Target, which it names", () => {
    const results = savedRun();
    const { write } = windowAt(results, 290).groups;
    assert.ok(write);
    write.p99 = 1200;
    const { outcome, ...decision } = decideSpike(results);
    assert.equal(outcome, "not-recovered");
    assert.deepEqual("problems" in decision && decision.problems, [
      "write: p99 is 1200 ms, the Target is 1000 ms",
    ]);
  });

  it("gives no answer when the Backend already missed a Target before the burst", () => {
    const results = savedRun();
    const articleList = results.phases.before.measured.groups["article-list"];
    assert.ok(articleList);
    articleList.p95 = 450;
    assert.deepEqual(decideSpike(results), {
      outcome: "missed-before",
      problems: ["article-list: p95 is 450 ms, the Target is 400 ms"],
    });
  });

  it("is invalid when k6 couldn't keep up during a phase, which it names", () => {
    const results = savedRun();
    const anonymousReader = results.phases.burst.measured.journeyResults?.anonymousReader;
    assert.ok(anonymousReader);
    // 294 VUs at 29.4 Journeys/s: Journeys of 1 s keep only about 30 of them busy.
    anonymousReader.p99Seconds = 1;
    assert.deepEqual(decideSpike(results), {
      outcome: "invalid",
      phase: "burst",
      problems: [
        "k6 couldn't keep up with the Arrival Rate: 373 anonymousReader Journeys didn't start on time, although their slowest took 1 s, short enough for 30 of its 294 VUs",
      ],
    });
  });

  it("doesn't take a window without requests as one that met the Targets", () => {
    const results = savedRun();
    delete windowAt(results, 290).groups.write;
    const { outcome, ...decision } = decideSpike(results);
    assert.equal(outcome, "not-recovered");
    assert.deepEqual("problems" in decision && decision.problems, [
      "write: no requests were measured",
    ]);
  });
});

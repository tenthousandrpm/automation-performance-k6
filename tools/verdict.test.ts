import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { JudgedGroup } from "../src/targets.ts";
import type { JourneyName } from "../src/workload.ts";
import type { GroupResult, JourneyResult, LoadResults } from "./results.ts";
import { judge } from "./verdict.ts";

function savedRun(name: string): LoadResults {
  const url = new URL(`saved-results/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as LoadResults;
}

/** The run in `targets-met.json`, with one request group measured differently. */
function withGroup(group: JudgedGroup, changes: Partial<GroupResult>): LoadResults {
  const results = savedRun("targets-met");
  const measured = results.measured.groups[group];
  assert.ok(measured, `targets-met.json has no ${group} group`);
  results.measured.groups[group] = { ...measured, ...changes };
  return results;
}

/**
 * `results` where k6 dropped `droppedJourneys` of one Journey's starts, and that Journey's slowest
 * 1% took at least `p99Seconds`. Busy VUs are counted only for all Journeys together.
 */
function withDroppedJourneys(
  results: LoadResults,
  journey: JourneyName,
  changes: Partial<JourneyResult>,
  mostBusyVirtualUsers: number,
): LoadResults {
  const journeyResults = results.measured.journeyResults;
  assert.ok(journeyResults?.[journey], `The saved run has no results for ${journey}`);
  journeyResults[journey] = { ...journeyResults[journey], ...changes };
  results.measured.droppedJourneys = changes.droppedJourneys ?? 0;
  results.measured.mostBusyVirtualUsers = mostBusyVirtualUsers;
  return results;
}

/** `results` as saved before each Journey's figures were recorded. */
function withoutJourneyResults(results: LoadResults): LoadResults {
  delete results.measured.journeyResults;
  return results;
}

describe("judging a load test", () => {
  it("meets the Targets when every group is fast enough and almost nothing failed", () => {
    const verdict = judge(savedRun("targets-met"));
    assert.equal(verdict.outcome, "met");
    assert.deepEqual(verdict.problems, []);
  });

  it("misses the Targets when one group's p95 is too slow, and names that group", () => {
    // Article lists may take 400 ms at p95.
    const verdict = judge(withGroup("article-list", { p95: 401 }));
    assert.equal(verdict.outcome, "missed");
    assert.deepEqual(verdict.problems, ["article-list: p95 is 401 ms, the Target is 400 ms"]);
  });

  it("misses the Targets when one group's p99 is too slow", () => {
    // A single article, comments, tags and profiles may take 500 ms at p99.
    const verdict = judge(withGroup("simple-read", { p99: 612.34 }));
    assert.equal(verdict.outcome, "missed");
    assert.deepEqual(verdict.problems, ["simple-read: p99 is 612.3 ms, the Target is 500 ms"]);
  });

  it("misses the Targets when 0.1% of a group's requests failed", () => {
    // 3 of the 3,000 writes is exactly 0.1%, and fewer than that may fail.
    const verdict = judge(withGroup("write", { requests: 3000, failures: 3 }));
    assert.equal(verdict.outcome, "missed");
    assert.deepEqual(verdict.problems, [
      "write: 0.1% of requests failed (3 of 3000), the Target is below 0.1%",
    ]);
  });

  it("accepts failures just below 0.1%", () => {
    const verdict = judge(withGroup("write", { requests: 3001, failures: 3 }));
    assert.equal(verdict.outcome, "met");
  });

  it("is invalid when k6 dropped Journeys while it had VUs free, in results without each Journey's figures", () => {
    const results = withoutJourneyResults(withGroup("article-list", { p95: 950 }));
    results.measured.droppedJourneys = 12;
    results.measured.mostBusyVirtualUsers = 40;
    const verdict = judge(results);
    assert.equal(verdict.outcome, "invalid");
    assert.deepEqual(verdict.problems, [
      "k6 couldn't keep up with the Arrival Rate: 12 Journeys didn't start on time, although only 40 of its 100 VUs were busy",
    ]);
  });

  it("misses the Targets when the Backend kept every VU busy, in results without each Journey's figures", () => {
    const results = withoutJourneyResults(withGroup("article-list", { p95: 950 }));
    results.measured.droppedJourneys = 12;
    results.measured.mostBusyVirtualUsers = 100;
    const verdict = judge(results);
    assert.equal(verdict.outcome, "missed");
    assert.deepEqual(verdict.problems, [
      "article-list: p95 is 950 ms, the Target is 400 ms",
      "12 Journeys didn't start on time, because the Backend was slow enough to keep all 100 VUs busy",
    ]);
  });

  it("misses the Targets when a slow Backend kept all of one Journey's VUs busy, although other Journeys had VUs free", () => {
    // The anonymous reader starts 7 Journeys/s with 70 VUs. Its slowest Journeys took 11 s, so
    // 7 a second would have needed 77 VUs. The other Journeys' 30 VUs were mostly free.
    const results = withDroppedJourneys(
      withGroup("simple-read", { p95: 2700 }),
      "anonymousReader",
      { droppedJourneys: 12, p99Seconds: 11 },
      74,
    );
    const verdict = judge(results);
    assert.equal(verdict.outcome, "missed");
    assert.deepEqual(verdict.problems, [
      "simple-read: p95 is 2700 ms, the Target is 200 ms",
      "12 anonymousReader Journeys didn't start on time, because the Backend was slow enough to keep all 70 of its VUs busy",
    ]);
  });

  it("is invalid when one Journey's slowest Journeys took long, but fewer VUs were busy in all than that Journey has", () => {
    // A few slow anonymous readers, but at most 40 VUs busy at once: its 70 can't all have been.
    const results = withDroppedJourneys(
      withGroup("simple-read", { p95: 2700 }),
      "anonymousReader",
      { droppedJourneys: 12, p99Seconds: 11 },
      40,
    );
    const verdict = judge(results);
    assert.equal(verdict.outcome, "invalid");
    assert.deepEqual(verdict.problems, [
      "k6 couldn't keep up with the Arrival Rate: 12 anonymousReader Journeys didn't start on time, although at most 40 VUs were busy in all, fewer than the 70 of the Journeys that couldn't start",
    ]);
  });

  it("is invalid when one Journey's starts were dropped although its Journeys were too fast to keep its VUs busy", () => {
    // The writer starts 1 Journey/s with 10 VUs. Its slowest Journeys took 3 s, so 3 VUs at most
    // were busy: k6 itself fell behind.
    const results = withDroppedJourneys(
      withGroup("write", { p95: 950 }),
      "writer",
      { droppedJourneys: 5, p99Seconds: 3 },
      20,
    );
    const verdict = judge(results);
    assert.equal(verdict.outcome, "invalid");
    assert.deepEqual(verdict.problems, [
      "k6 couldn't keep up with the Arrival Rate: 5 writer Journeys didn't start on time, although their slowest took 3 s, short enough for 3 of its 10 VUs",
    ]);
  });

  it("is invalid when Journeys slow enough to keep one Journey's VUs busy were dropped, but every Target was met", () => {
    const results = withDroppedJourneys(
      savedRun("targets-met"),
      "loggedInReader",
      { droppedJourneys: 4, p99Seconds: 10 },
      30,
    );
    const verdict = judge(results);
    assert.equal(verdict.outcome, "invalid");
    assert.deepEqual(verdict.problems, [
      "k6 couldn't keep up with the Arrival Rate: 4 Journeys didn't start on time, although every Target was met",
    ]);
  });

  it("is invalid when every VU was busy and Journeys were dropped, but no Target was missed, in results without each Journey's figures", () => {
    const results = withoutJourneyResults(savedRun("targets-met"));
    results.measured.droppedJourneys = 12;
    results.measured.mostBusyVirtualUsers = 100;
    const verdict = judge(results);
    assert.equal(verdict.outcome, "invalid");
    assert.deepEqual(verdict.problems, [
      "k6 couldn't keep up with the Arrival Rate: 12 Journeys didn't start on time, although every Target was met",
    ]);
  });

  it("is invalid when a group has no requests, because its Targets couldn't be judged", () => {
    const results = savedRun("targets-met");
    delete results.measured.groups.write;
    const verdict = judge(results);
    assert.equal(verdict.outcome, "invalid");
    assert.deepEqual(verdict.problems, ["write: no requests were measured"]);
  });
});

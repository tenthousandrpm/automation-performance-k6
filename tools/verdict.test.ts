import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { JudgedGroup } from "../src/targets.ts";
import type { GroupResult, SavedResults } from "./results.ts";
import { judge } from "./verdict.ts";

function savedRun(name: string): SavedResults {
  const url = new URL(`saved-results/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as SavedResults;
}

/** The run in `targets-met.json`, with one request group measured differently. */
function withGroup(group: JudgedGroup, changes: Partial<GroupResult>): SavedResults {
  const results = savedRun("targets-met");
  const measured = results.measured.groups[group];
  assert.ok(measured, `targets-met.json has no ${group} group`);
  results.measured.groups[group] = { ...measured, ...changes };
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

  it("is invalid when k6 dropped Journeys while it had VUs free, even if a Target was missed", () => {
    const results = withGroup("article-list", { p95: 950 });
    results.measured.droppedJourneys = 12;
    results.measured.mostBusyVirtualUsers = 40;
    const verdict = judge(results);
    assert.equal(verdict.outcome, "invalid");
    assert.deepEqual(verdict.problems, [
      "k6 couldn't keep up with the Arrival Rate: 12 Journeys didn't start on time, although only 40 of its 100 VUs were busy",
    ]);
  });

  it("misses the Targets when Journeys were dropped because the Backend kept every VU busy", () => {
    const results = withGroup("article-list", { p95: 950 });
    results.measured.droppedJourneys = 12;
    results.measured.mostBusyVirtualUsers = 100;
    const verdict = judge(results);
    assert.equal(verdict.outcome, "missed");
    assert.deepEqual(verdict.problems, [
      "article-list: p95 is 950 ms, the Target is 400 ms",
      "12 Journeys didn't start on time, because the Backend was slow enough to keep all 100 VUs busy",
    ]);
  });

  it("is invalid when every VU was busy and Journeys were dropped, but no Target was missed", () => {
    const results = savedRun("targets-met");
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

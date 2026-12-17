import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { SoakResults } from "./results.ts";
import { judgeSoak, memoryChanges } from "./soak.ts";

/**
 * A soak test of 2 minutes at 14 Journeys/s, whose first and last 20 seconds are compared. It met
 * every Target, with no failed requests, and its end was about as fast as its start.
 */
function savedRun(): SoakResults {
  const url = new URL("saved-results/soak-two-minutes-steady.json", import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as SoakResults;
}

describe("judging a soak test", () => {
  it("passes a run that met the Targets and was as fast at its end as at its start", () => {
    const { outcome, problems } = judgeSoak(savedRun());
    assert.deepEqual({ outcome, problems }, { outcome: "met", problems: [] });
  });

  it("fails a run whose end was more than 20% slower than its start, naming the group and percentile", () => {
    const results = savedRun();
    // 70.72 ms at the start.
    assert.ok(results.end["article-list"]);
    results.end["article-list"].p95 = 90;
    const { outcome, problems } = judgeSoak(results);
    assert.deepEqual(
      { outcome, problems },
      {
        outcome: "missed",
        problems: [
          "article-list: p95 rose from 70.7 ms at the start to 90 ms at the end, by 27.3%, more than the 20% allowed",
        ],
      },
    );
  });

  it("fails a run in which users didn't stay logged in", () => {
    const results = savedRun();
    results.authentication = { refused: 3, failedLogins: 0, failedRenewals: 1 };
    const { outcome, problems } = judgeSoak(results);
    assert.deepEqual(
      { outcome, problems },
      {
        outcome: "missed",
        problems: [
          "Authentication failed: 3 responses refused a token, 0 logins and 1 token renewal failed",
        ],
      },
    );
  });

  it("compares each container's memory at the start with that at the end", () => {
    // Samples at 19 s for the start, at 109 and 120 s for the end. k6's container had stopped by
    // 120 s, and the sample at -11 s was taken while users logged in.
    const changes = memoryChanges(savedRun()).map(({ increase, ...change }) => ({
      ...change,
      increase: Math.round(increase * 1000) / 1000,
    }));
    assert.deepEqual(changes, [
      { container: "backend", start: 218208666, end: 217527091, increase: -0.003 },
      { container: "db", start: 109051904, end: 106535322, increase: -0.023 },
      { container: "k6", start: 153930957, end: 193567130, increase: 0.257 },
    ]);
  });

  it("doesn't judge memory, which has no Target", () => {
    const results = savedRun();
    for (const sample of results.memory) {
      sample.bytes.backend = 100_000_000 + sample.seconds * 1_000_000;
    }
    assert.equal(judgeSoak(results).outcome, "met");
  });

  it("is invalid when k6 couldn't keep up, whatever the start and end were", () => {
    const results = savedRun();
    const { measured } = results;
    assert.ok(measured.journeyResults && results.end.write);
    // 98 VUs, and the slowest anonymous readers took 0.12 s: about 2 of them were busy.
    measured.droppedJourneys = 5;
    measured.journeyResults.anonymousReader.droppedJourneys = 5;
    results.end.write.p99 = 100;
    assert.deepEqual(judgeSoak(results), {
      outcome: "invalid",
      problems: [
        "k6 couldn't keep up with the Arrival Rate: 5 anonymousReader Journeys didn't start on time, although their slowest took 0.12 s, short enough for 2 of its 98 VUs",
      ],
    });
  });

  it("fails a run longer than a token lasts in which no token was renewed", () => {
    const results = savedRun();
    // Tokens last 5 minutes, so a run of 6 must renew them.
    results.durationSeconds = 360;
    results.measured.tokenRenewals = 0;
    const { outcome, problems } = judgeSoak(results);
    assert.deepEqual(
      { outcome, problems },
      {
        outcome: "missed",
        problems: [
          "No token was renewed, although the load lasted 360 s and tokens last 300 s: the run doesn't show that users stay logged in",
        ],
      },
    );
  });
});

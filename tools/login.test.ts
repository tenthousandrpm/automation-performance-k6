import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { decideLoginRate } from "./login.ts";
import type { LoginResults, LoginStep } from "./results.ts";

/**
 * A login test from 2 to 20 logins/s, whose Steps up to 10 logins/s met the login Target and whose
 * Step at 12 missed its p95.
 */
function savedRun(): LoginResults {
  const url = new URL("saved-results/login-missed-at-sixth-step.json", import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as LoginResults;
}

/** The saved run's Step at `loginRate`. */
function stepAt(results: LoginResults, loginRate: number): LoginStep {
  const step = results.steps.find((candidate) => candidate.loginRate === loginRate);
  assert.ok(step, `The saved run has no Step at ${String(loginRate)} logins/s`);
  return step;
}

/** The saved run, where every Step was as fast as the Step at 2 logins/s. */
function everyStepMet(): LoginResults {
  const results = savedRun();
  const { login, p99Seconds } = stepAt(results, 2).measured;
  assert.ok(login, "The saved run measured no logins at 2 logins/s");
  for (const step of results.steps) {
    step.measured = {
      ...step.measured,
      droppedLogins: 0,
      p99Seconds,
      login: { ...login, requests: step.loginRate * 30 },
    };
  }
  return results;
}

describe("deciding the login test's highest rate", () => {
  it("is the last Step before the one that missed the login Target, which it names", () => {
    assert.deepEqual(decideLoginRate(savedRun()), {
      outcome: "found",
      lastPassed: 10,
      firstFailed: {
        rate: 12,
        problems: ["login: p95 is 1183.6 ms, the Target is 1000 ms"],
      },
    });
  });

  it("says the limit wasn't reached when every Step met the login Target", () => {
    assert.deepEqual(decideLoginRate(everyStepMet()), { outcome: "not-reached", lastPassed: 20 });
  });

  it("is invalid when logins didn't start on time although the slowest left VUs free", () => {
    const results = savedRun();
    // 60 VUs at 12 logins/s, and the slowest logins took 1.66 s: about 20 of them were busy.
    stepAt(results, 12).measured.droppedLogins = 7;
    assert.deepEqual(decideLoginRate(results), {
      outcome: "invalid",
      lastPassed: 10,
      invalidStep: {
        rate: 12,
        problems: [
          "k6 couldn't keep up with the login rate: 7 logins didn't start on time, although their slowest took 1.66 s, short enough for 20 of the Step's 60 VUs",
        ],
      },
    });
  });

  it("blames the Backend for logins that didn't start on time when the slowest kept every VU busy", () => {
    const results = savedRun();
    // 60 VUs at 12 logins/s: logins of 5 s or longer keep them all busy.
    Object.assign(stepAt(results, 12).measured, { droppedLogins: 10, p99Seconds: 5.2 });
    assert.deepEqual(decideLoginRate(results), {
      outcome: "found",
      lastPassed: 10,
      firstFailed: {
        rate: 12,
        problems: [
          "login: p95 is 1183.6 ms, the Target is 1000 ms",
          "10 logins didn't start on time, because the Backend was slow enough to keep all 60 of the Step's VUs busy",
        ],
      },
    });
  });

  it("is invalid when a Step measured no logins", () => {
    const results = savedRun();
    delete stepAt(results, 4).measured.login;
    assert.deepEqual(decideLoginRate(results), {
      outcome: "invalid",
      lastPassed: 2,
      invalidStep: { rate: 4, problems: ["login: no requests were measured"] },
    });
  });
});

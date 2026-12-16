import type { Options } from "k6/options";
import { anonymousReader } from "../journeys/anonymous-reader.ts";
import { loggedInReader } from "../journeys/logged-in-reader.ts";
import { logInVirtualUsers } from "../journeys/sessions.ts";
import { writer } from "../journeys/writer.ts";
import { targetThresholds, workloadGroups } from "../targets.ts";
import { journeyThresholds, workloadScenarios } from "../workload.ts";

// Journeys per second. Normal Load isn't known until Capacity has been measured, so it is a setting.
const arrivalRate = Number(__ENV["RATE"]);
if (!(arrivalRate > 0)) {
  throw new Error(
    `RATE must be a number of Journeys per second above 0, not "${__ENV["RATE"] ?? ""}".`,
  );
}
const duration = __ENV["DURATION"] ?? "10m";

// The verdict on the saved results decides the run's outcome. The thresholds show the same
// Targets at the end of the run, and make k6 report each request group's figures.
export const options: Options = {
  scenarios: workloadScenarios(arrivalRate, duration),
  thresholds: { ...targetThresholds(workloadGroups), ...journeyThresholds() },
  summaryTrendStats: ["avg", "med", "p(95)", "p(99)", "max"],
  // Every VU's user logs in first, and checking a password is slow on purpose.
  setupTimeout: "10m",
};

// Logs users in before the load starts, because checking a password is slow on purpose.
export function setup() {
  return logInVirtualUsers();
}

export { anonymousReader, loggedInReader, writer };

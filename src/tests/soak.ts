import type { Options } from "k6/options";
import { anonymousReader } from "../journeys/anonymous-reader.ts";
import { loggedInReader } from "../journeys/logged-in-reader.ts";
import { inWindows, logInAndStartLoad } from "../journeys/windows.ts";
import { writer } from "../journeys/writer.ts";
import { soakThresholds, soakWindowAt } from "../soak.ts";
import { workloadScenarios } from "../workload.ts";

// Journeys per second, and how long the load lasts in seconds. `make soak` sets them to Normal
// Load for an hour unless told otherwise.
const arrivalRate = Number(__ENV["RATE"]);
if (!(arrivalRate > 0)) {
  throw new Error(
    `RATE must be a number of Journeys per second above 0, not "${__ENV["RATE"] ?? ""}".`,
  );
}
const durationSeconds = Number(__ENV["DURATION_SECONDS"]);
if (!(durationSeconds > 0)) {
  throw new Error(
    `DURATION_SECONDS must be a number of seconds above 0, not "${__ENV["DURATION_SECONDS"] ?? ""}".`,
  );
}

// The verdict on the saved results decides the run's outcome. The thresholds show the Targets at
// the end of the run, and make k6 report the figures of the run's start and end.
export const options: Options = {
  scenarios: workloadScenarios(arrivalRate, `${String(durationSeconds)}s`),
  thresholds: soakThresholds(),
  summaryTrendStats: ["avg", "med", "p(95)", "p(99)", "max"],
  // Every VU's user logs in first, and checking a password is slow on purpose.
  setupTimeout: "10m",
};

// Logs users in before the load starts, because checking a password is slow on purpose.
export function setup() {
  return logInAndStartLoad();
}

const windowAt = (seconds: number) => soakWindowAt(durationSeconds, seconds);
const anonymousReaderInWindows = inWindows(anonymousReader, windowAt);
const loggedInReaderInWindows = inWindows(loggedInReader, windowAt);
const writerInWindows = inWindows(writer, windowAt);

export {
  anonymousReaderInWindows as anonymousReader,
  loggedInReaderInWindows as loggedInReader,
  writerInWindows as writer,
};

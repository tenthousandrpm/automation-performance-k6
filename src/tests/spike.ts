import type { Options } from "k6/options";
import { anonymousReader } from "../journeys/anonymous-reader.ts";
import { loggedInReader } from "../journeys/logged-in-reader.ts";
import { inWindows, logInAndStartLoad } from "../journeys/windows.ts";
import { writer } from "../journeys/writer.ts";
import { spikePlan, spikeScenarios, spikeThresholds, spikeWindowAt } from "../spike.ts";

// Journeys per second before and after the burst. `make spike` sets it to Normal Load unless told
// otherwise.
const normalLoad = Number(__ENV["RATE"]);
if (!(normalLoad > 0)) {
  throw new Error(
    `RATE must be a number of Journeys per second above 0, not "${__ENV["RATE"] ?? ""}".`,
  );
}
const plan = spikePlan(normalLoad);

// The verdict on the saved results decides the run's outcome. The thresholds show each phase's
// Targets at the end of the run, and make k6 report the figures of each phase and window.
export const options: Options = {
  scenarios: spikeScenarios(plan),
  thresholds: spikeThresholds(plan),
  summaryTrendStats: ["avg", "med", "p(95)", "p(99)", "max"],
  // Every VU's user logs in first, and checking a password is slow on purpose.
  setupTimeout: "10m",
};

// Logs users in before the load starts, because checking a password is slow on purpose.
export function setup() {
  return logInAndStartLoad();
}

const windowAt = (seconds: number) => spikeWindowAt(plan, seconds);
const anonymousReaderInWindows = inWindows(anonymousReader, windowAt);
const loggedInReaderInWindows = inWindows(loggedInReader, windowAt);
const writerInWindows = inWindows(writer, windowAt);

export {
  anonymousReaderInWindows as anonymousReader,
  loggedInReaderInWindows as loggedInReader,
  writerInWindows as writer,
};

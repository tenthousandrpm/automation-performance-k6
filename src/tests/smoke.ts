import type { Options } from "k6/options";
import { anonymousReader } from "../journeys/anonymous-reader.ts";
import { loggedInReader } from "../journeys/logged-in-reader.ts";
import { logInVirtualUsers } from "../journeys/sessions.ts";
import { writer } from "../journeys/writer.ts";

// One minute by default. A run longer than 5 minutes, such as `make smoke DURATION=6m`, also checks
// that tokens are renewed before they expire.
const duration = __ENV["DURATION"] ?? "1m";

// Checks correctness only, not speed, so the only threshold is that every check passes.
export const options: Options = {
  scenarios: {
    anonymous_reader: {
      executor: "constant-arrival-rate",
      exec: "anonymousReader",
      rate: 1,
      timeUnit: "1s",
      duration,
      preAllocatedVUs: 5,
    },
    logged_in_reader: {
      executor: "constant-arrival-rate",
      exec: "loggedInReader",
      rate: 1,
      timeUnit: "1s",
      duration,
      preAllocatedVUs: 5,
    },
    writer: {
      executor: "constant-arrival-rate",
      exec: "writer",
      rate: 1,
      timeUnit: "1s",
      duration,
      preAllocatedVUs: 5,
    },
  },
  thresholds: {
    checks: ["rate==1"],
  },
};

// Logs users in before the load starts, because checking a password is slow on purpose.
export function setup() {
  return logInVirtualUsers();
}

export { anonymousReader, loggedInReader, writer };

import type { Options } from "k6/options";
import { anonymousReader } from "../journeys/anonymous-reader.ts";

// Checks correctness only, not speed, so the only threshold is that every check passes.
export const options: Options = {
  scenarios: {
    anonymous_reader: {
      executor: "constant-arrival-rate",
      exec: "anonymousReader",
      rate: 1,
      timeUnit: "1s",
      duration: "1m",
      preAllocatedVUs: 5,
    },
  },
  thresholds: {
    checks: ["rate==1"],
  },
};

export { anonymousReader };

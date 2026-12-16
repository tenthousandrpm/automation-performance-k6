# Compare one run with the Baseline, allowing a fixed increase

The Regression check compares one new load test with one saved Baseline run. A request group has a Regression when its p95 or p99 rose more than a fixed share, 20%, above the Baseline's. The share is set above the normal variation between repeated runs of an unchanged Backend, measured first: at most 8.5% over five runs. A check then takes one 10-minute run, and its outcome is easy to explain: which group, which percentile, how much slower.

## Considered Options

- **Several runs on each side and a statistical test**: detects smaller changes and says how sure it is, but five runs before and after a change take almost two hours, and the outcome is harder to explain than "20% slower".
- **An allowed difference in milliseconds**: one value doesn't suit both 20 ms reads and 75 ms article lists, and each group would need its own.
- **Comparing averages**: the Targets are p95 and p99, and an average hides slow responses that a visitor notices.

## Consequences

- A Regression smaller than 20% isn't detected. Repeating the check, or repeating the variation runs to find a smaller allowed share, are the ways to look closer.
- One unlucky run can still fail the check. The allowed share is more than twice the variation measured, because five runs show only part of it.
- The Baseline must be replaced deliberately, with `make baseline`, when the Backend gets faster and the new speed should be kept, or when the load test itself changes. The check compares the Workload but not the Journeys' code, so a changed Journey needs a new Baseline.
- The share is only valid for the Arrival Rate and setup the variation was measured on.

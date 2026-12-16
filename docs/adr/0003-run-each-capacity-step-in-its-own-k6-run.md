# Run each capacity step in its own k6 run

The capacity test runs k6 once per step, at that step's Arrival Rate, rather than once with a rising rate. Each step must be judged on its own requests, and the test must stop soon after a step misses a Target. A separate run gives each step its own summary, which the load test's verdict already judges, including whether k6 kept up. The test then stops after the step that missed, without asking k6 to judge Targets part-way through a step.

## Considered Options

- **One k6 run with a scenario per step**: keeps the load rising without a pause, and logs users in once. Each step's response times can be told apart by tagging them, but not how many VUs were busy, which tells a slow Backend from k6 not keeping up. Stopping early would need thresholds that abort the run, judged on part of a step while it runs.

## Consequences

- Before each step, `setup()` logs users in again, so the Backend checks passwords between steps. This takes longer as the rate grows, and isn't measured.
- The Dataset is restored once, before the first step. Later steps start from what the earlier ones wrote, as they would under a load that keeps rising.

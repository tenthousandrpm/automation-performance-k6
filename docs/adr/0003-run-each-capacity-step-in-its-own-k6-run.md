# Run each capacity step in its own k6 run

The capacity test runs k6 once per Step, at that Step's Arrival Rate, rather than once with a rising rate. Each Step must be judged on its own requests, and the test must stop soon after a Step misses a Target. A separate run gives each Step its own summary, which the load test's verdict already judges, including whether k6 kept up. The test then stops after the Step that missed, without asking k6 to judge Targets part-way through a Step.

## Considered Options

- **One k6 run with a scenario per Step**: keeps the load rising without a pause, and logs users in once. Each Step's response times can be told apart by tagging them, but not how many VUs were busy, which tells a slow Backend from k6 not keeping up. Stopping early would need thresholds that abort the run, judged on part of a Step while it runs.

## Consequences

- Before each Step, `setup()` logs users in again, so the Backend checks passwords between Steps. This takes longer as the rate grows, and isn't measured.
- The Dataset is restored once, before the first Step. Later Steps start from what the earlier ones wrote, as they would under a load that keeps rising.

# Run the login test's Steps in one k6 run

The login test runs all its Steps in one k6 run, as one scenario per Step that starts when the one before it ends, although the capacity test runs each Step in a k6 run of its own ([ADR 0003](0003-run-each-capacity-step-in-its-own-k6-run.md)). The reasons for separate runs don't apply here. The login test always runs its 10 Steps of 30 seconds, about 5 minutes, so it never has to stop early. It logs nobody in during `setup()`, so there is nothing to repeat between Steps. And because each scenario has its own VUs, the verdict can tell a slow Backend from k6 not keeping up per Step, from how long that Step's slowest logins took, as it already does per Journey. Separate runs would add k6's start-up between Steps, and the load would drop to nothing at each one.

## Consequences

- Logins still running when a Step ends may finish during the next one, for up to 5 seconds. They are counted in the Step that started them, but they add to the next Step's load. Logins still running after that are interrupted and not measured, which happens only far beyond the Target.
- The test can't stop after the first Step that misses the Target. The Steps after it run anyway, and are shown, but don't count.

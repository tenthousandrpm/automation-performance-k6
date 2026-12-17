# Judge the spike test's recovery in windows of one k6 run

The spike test runs its three phases, Normal Load, the burst and Normal Load again, in one k6 run, as one scenario per Journey and phase that starts when the phase before it ends. Each request is also tagged with the 10-second window in which its Journey started, and recovery is judged per window: the Backend recovered from the start of the first window after the burst from which every window to the end of the run met every Target.

A burst has to arrive suddenly and leave suddenly, so the load can't drop to nothing between phases, which separate k6 runs would do ([ADR 0003](0003-run-each-capacity-step-in-its-own-k6-run.md)). Each phase still needs scenarios of its own, because k6 counts dropped Journeys only per scenario, and the verdict needs them per phase to tell a slow Backend from k6 not keeping up. Each phase is then judged exactly like a load test at its Arrival Rate. How quickly the Backend recovered needs a finer measure than a phase, which is what the windows give.

## Considered Options

- **One scenario per Journey with a rising and falling Arrival Rate**: the simplest load shape, but dropped Journeys can't be told apart by phase, so a burst that k6 couldn't deliver wouldn't be noticed.
- **Every request saved with k6's JSON output, and the windows worked out afterwards**: any window length could be chosen later, but the file holds about ten values per request, and writing it is extra work for k6 during the burst. The soak test, an hour long, couldn't use it.

## Consequences

- A window holds about 100 requests of each request group at a Normal Load of 14 Journeys per second, so its p99 rests on its slowest one or two, and a single failed request is more than the 0.1% that may fail. One slow or failed request late in the run pushes recovery later, which errs on the side of not calling the Backend recovered. The Targets are the same as everywhere else, only judged on fewer requests.
- A Journey's requests count in the window where the Journey started, even if it finished in a later one. During the burst, Journeys took up to 14 seconds, and their slow requests stay in the burst's windows.
- k6 counts busy VUs for the whole run, not per phase, so a phase is judged with the most VUs busy at any time, up to its own number. The burst's VUs make that reach every phase's number, so the load test's check that enough VUs were busy in all says nothing here. Whether a phase's dropped Journeys mean k6 couldn't keep up rests on the other check alone: whether each Journey's slowest 1% kept all its VUs busy.
- Each phase has VUs of its own, and `setup()` logs in a user for every VU of every phase, about 700 at a Normal Load of 14, which takes about a minute before the load starts.

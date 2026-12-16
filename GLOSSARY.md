# Performance Test Framework

A load test suite that finds how much load a RealWorld backend can take on a fixed setup, and whether a change made it slower.

## Language

**Backend**:
The RealWorld API implementation being tested, together with its database.
_Avoid_: SUT, server, app

**Capacity**:
The highest load the **Backend** sustains while still meeting every **Target**. It is only valid for the setup it was measured on.
_Avoid_: Max throughput, limit, breaking point

**Regression**:
A **Backend** version performing worse than an earlier version under the same load, data and setup.
_Avoid_: Slowdown, degradation

**Journey**:
A sequence of requests that one kind of visitor makes to reach a goal, such as reading an article or publishing one.
_Avoid_: User flow, script, transaction

**Workload**:
The mix of **Journeys** sent to the **Backend**, and the share each one has. It is an assumption, because there is no real traffic to copy.
_Avoid_: Traffic, load profile

**Arrival Rate**:
How many **Journeys** start per second, however quickly the **Backend** answers.
_Avoid_: Virtual users, concurrency, throughput

**Step**:
One rate in a test whose rate rises: an **Arrival Rate** held for 2 minutes in a capacity test, or a rate of logins held for 30 seconds in the login test. Each is judged against the **Targets** on its own requests. **Capacity** is the last **Step** of a capacity test that met every **Target**.
_Avoid_: Stage, level

**Dataset**:
The fixed set of users, articles and activity that the **Backend** holds at the start of every measured run.
_Avoid_: Test data, fixtures

**Finding**:
A performance problem in the **Backend** that we measured and explained. Findings are reported, not fixed.
_Avoid_: Bug, issue, bottleneck

**Target**:
The slowest response time or highest failure rate we accept for a group of requests, chosen before measuring and based on what feels fast to a visitor.
_Avoid_: SLO, SLA, threshold

**Normal Load**:
Half of the measured **Capacity**. It stands in for everyday traffic, because there are no real traffic figures.
_Avoid_: Average load, expected load

**Baseline**:
The saved results of a load test that later runs are compared with to detect a **Regression**.
_Avoid_: Benchmark, reference run

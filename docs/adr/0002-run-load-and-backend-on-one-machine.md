# Run the load generator and the Backend on one machine

k6 and the Backend run in containers on the same machine, each pinned to its own CPU cores. This is free, and anyone can repeat it with Docker alone. The price is that results only compare runs on the same setup: they cannot predict how the Backend would perform in production.

## Considered Options

- **Separate cloud machines**: isolates k6 from the Backend and includes a real network, but costs money and adds setup for everyone who wants to repeat a run.
- **GitHub Actions runners**: free, but shared and too variable to judge speed. They only run the smoke test.

## Consequences

- Published results always state the hardware, the CPU pinning and the versions used.
- The containers still share memory bandwidth, CPU cache and disk, which pinning does not isolate.
- A run where k6 could not keep up with its Arrival Rate is invalid. It says nothing about the Backend's Capacity.

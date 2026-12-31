# automation-performance-k6

[![Checks](https://github.com/tenthousandrpm/automation-performance-k6/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/tenthousandrpm/automation-performance-k6/actions/workflows/checks.yml)

Performance tests in TypeScript and [k6](https://k6.io/) for a [RealWorld](https://github.com/realworld-apps/realworld) Backend. The goal is to find how much load the Backend can take on a fixed setup, what limits it, and whether a change made it slower.

There are a smoke test, a [load test](#the-load-test), a [capacity test](#the-capacity-test), a [login test](#the-login-test), a [spike test](#the-spike-test), a [soak test](#the-soak-test), a [Regression check](#the-regression-check) and [monitoring](#monitoring). The [spec](https://github.com/tenthousandrpm/automation-performance-k6/issues/1) describes what they were built for.

## Results

**The Backend meets every Target up to 28 Journeys per second, about 109 requests per second.** At 30, PostgreSQL's single core runs out, every request queues, and responses of every kind take nearly 3 seconds. Three separate runs of the capacity test agree. The chart shows the first, as the p95 of article lists, the slowest request group, against their Target of 400 ms:

```mermaid
xychart-beta
    title "Article lists, p95 (ms), at each Step of the capacity test"
    x-axis "Arrival Rate (Journeys/s)" [18, 20, 22, 24, 26, 28, 30]
    y-axis "p95 (ms)" 0 --> 3000
    line [71.26, 73.67, 81.33, 83.79, 102.18, 114.86, 2879.81]
    line [400, 400, 400, 400, 400, 400, 400]
```

The rising line is the measured p95, and the flat one the Target. Up to 28 Journeys per second, response times grow slowly and stay far within the Target. The first Step above it misses by a factor of 7.

| Test                                                | Result on the reference machine                                                                                                                   | Targets                                                                      |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [Capacity test](#capacity-on-the-reference-machine) | Capacity is 28 Journeys/s. PostgreSQL's core is what runs out                                                                                     | Met up to 28, all missed at 30                                               |
| [Load test](#capacity-on-the-reference-machine)     | At Normal Load, 14 Journeys/s for 10 minutes: p95 72.6 ms for article lists, 20.3 ms for simple reads, 19.9 ms for writes                         | Met                                                                          |
| [Login test](#logins-on-the-reference-machine)      | 12 logins/s. Each costs about 0.2 s of a CPU on purpose, to slow down password guessing                                                           | Met up to 12, missed at 14                                                   |
| [Spike test](#spikes-on-the-reference-machine)      | After a minute at 3 times Normal Load, the Backend met every Target again within 10 to 20 seconds                                                 | Missed during the burst, as expected, and up to 20 s after; met from then on |
| [Soak test](#an-hour-on-the-reference-machine)      | Article lists got 22% slower in an hour, because the Workload's writers add articles. Users stayed logged in, and the Backend's memory was steady | Met, but the test fails because article lists got slower                     |
| [Regression check](#the-regression-check)           | Repeated runs varied by up to 8.5%, so a rise above 20% is a Regression. Half the Gunicorn workers tripled the p95 of writes                      | Met by both, only the comparison caught it                                   |

No request failed in any of these runs. The smoke test checks correctness, not speed, on every pull request.

### Findings

Each Finding is an issue with its evidence and how to repeat it:

- [#25](https://github.com/tenthousandrpm/automation-performance-k6/issues/25) Article lists count the favorites of every article to show 20
- [#26](https://github.com/tenthousandrpm/automation-performance-k6/issues/26) Article lists count their articles by joining every favorite
- [#27](https://github.com/tenthousandrpm/automation-performance-k6/issues/27) Every request opens a new database connection
- [#31](https://github.com/tenthousandrpm/automation-performance-k6/issues/31) Article lists get slower as articles are added, by 22% in an hour at Normal Load

The first three are why PostgreSQL's core runs out first, and the fourth is how #25 and #26 get worse as the data grows. The login test's answer, 12 logins per second, isn't a Finding: it is the cost of the Backend's password hashing, which is Django's default.

### How far to trust them

The results hold for one setup, and only for it:

- **Hardware**: an AMD Ryzen 7 7800X3D with 8 cores and 16 hardware threads, 30.5 GiB of memory, Linux kernel `7.0.0-48-generic`. k6 runs on the same machine as the Backend ([ADR 0002](docs/adr/0002-run-load-and-backend-on-one-machine.md)), so there is no network between them.
- **CPU pinning**: 2 cores for the Backend, 1 for PostgreSQL, 2 for k6 and 3 for monitoring and the system, see [CPU pinning](#cpu-pinning).
- **Versions**: Backend `576276fe0d2a` under Gunicorn with 4 workers (the capacity and load test results don't record the number, but it was already fixed at 4), PostgreSQL 18.7, k6 2.4.0 and Docker 29.1.3. Monitoring was on.
- **Dataset**: `3ba2059a41f0`, generated data of 1,000 users, 10,000 articles, 50,000 comments and 100,000 favorites, see [the Dataset](#the-dataset).

**The results don't predict production.** A production Backend runs on other hardware, with other data, behind a network and a proxy, and with real visitors. The numbers say how this Backend behaves on this setup, what limits it first and whether a change made it slower, not how many visitors it would serve elsewhere.

**The Workload is an assumption.** There is no real traffic to copy, so the share of each Journey, 70% anonymous readers, 20% logged-in readers and 10% writers, is a guess at a typical blog. Another mix would give another Capacity. **The Targets were chosen before measuring**, and they were never relaxed because the Backend missed them.

The runs behind these results are committed in [`docs/results/`](docs/results/), and the Regression check's in [`baseline/`](baseline/) and [`tools/saved-results/`](tools/saved-results/). Next to each run in `docs/results/` are the database queries that took the most time (`-queries.csv`) and how many CPUs each container used, every 15 seconds during the run, from Prometheus (`-cpu.csv`). `make judge RESULTS=docs/results/...` reports any of the runs again, and `make test` checks the main figures against them: Capacity, the login rate, each spike run's recovery, the soak test's changes, and that the load test at Normal Load met every Target with the p95s above. A few supporting figures were measured separately and aren't saved, such as the time to restore the Dataset and the load on the soak test's grown database. Those behind a Finding are in its issue, with how to repeat them.

## Getting started

To run the smoke test, you need only Git, Make and Docker with Docker Compose. k6 runs in Docker, so you don't need to install it.

```bash
git clone https://github.com/tenthousandrpm/automation-performance-k6.git
cd automation-performance-k6
make smoke
```

`make smoke` fetches and starts the Backend, then runs the smoke test for a minute. It works on any number of CPUs without configuration; the tests that measure speed need [CPU pinning](#cpu-pinning) that fits your machine. The first time, it also downloads and builds the Docker images. `make down` stops the Backend again.

Node.js is only needed for the other tests, including `make up` and `make monitor`, and for development: 20.19 or later in version 20, 22.13 or later in version 22, or 24 and later. With it installed, run `make setup` once before them.

Don't clone with `--recurse-submodules`: it also downloads the Backend's bundled frontends, which the tests don't need.

## Commands

| Command           | What it does                                                                                                                                   |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `make setup`      | Fetches the Backend and installs the development dependencies                                                                                  |
| `make up`         | Starts the Backend and waits until it is ready                                                                                                 |
| `make down`       | Stops the Backend and monitoring, and keeps their data                                                                                         |
| `make monitor`    | Starts Prometheus and Grafana, and sends them the metrics of the tests that follow                                                             |
| `make restore`    | Puts the Backend's database back to the Dataset                                                                                                |
| `make snapshot`   | Generates the Dataset again and saves it                                                                                                       |
| `make smoke`      | Fetches the Backend if it is missing, starts it, restores the Dataset, and checks that the tests and the Backend work. `DURATION=6m` is longer |
| `make load`       | Restores the Dataset, runs the Workload at Normal Load (`RATE`, 14 Journeys per second) for `DURATION` (10m), and judges the run               |
| `make capacity`   | Restores the Dataset, raises the Arrival Rate every 2 minutes until a Target is missed, and reports Capacity                                   |
| `make login`      | Restores the Dataset, starts logins alone at a rate that rises every 30 seconds for 5 minutes, and reports the highest within the login Target |
| `make spike`      | Restores the Dataset, jumps from Normal Load to 3 times that and back in 5 minutes, and says whether and how soon the Backend recovered        |
| `make soak`       | Restores the Dataset, runs Normal Load for an hour (`DURATION`), and says whether the Backend got slower over time                             |
| `make judge`      | Judges saved results again: `make judge RESULTS=docs/results/load-2026-12-16T17-06-35Z.json`                                                   |
| `make regression` | Restores the Dataset, runs a load test like the Baseline's, and says whether the Backend got slower, where and by how much                     |
| `make compare`    | Compares saved load test results with the Baseline again: `make compare RESULTS=tools/saved-results/unchanged-backend-checked.json`            |
| `make baseline`   | Replaces the Baseline with saved load test results: `make baseline RESULTS=results/load-<time>.json`                                           |
| `make variation`  | Shows how much repeated load tests varied: `make variation RESULTS="tools/saved-results/unchanged-backend-[1-5].json"`                         |
| `make queries`    | Shows the database queries that took the most time since the last restore                                                                      |
| `make test`       | Tests the verdict logic on saved results, and the README's main figures on the published ones, without Docker                                  |
| `make lint`       | Checks lint rules, formatting and types                                                                                                        |
| `make format`     | Fixes lint problems and formats the code                                                                                                       |

`make` on its own lists the commands.

## Configuration

The Backend is published on port 8002 of your machine, Grafana on 3002 and Prometheus on 9092, and only there: other machines can't reach them. To use other ports, copy `.env.example` to `.env` and change `BACKEND_PORT`, `GRAFANA_PORT` or `PROMETHEUS_PORT`, or set them as environment variables. The tests reach the Backend through Docker's network, so they work with any port.

### CPU pinning

k6 and the Backend share one machine ([ADR 0002](docs/adr/0002-run-load-and-backend-on-one-machine.md)), so each container is pinned to its own CPU cores. On the 8-core reference machine, where CPUs `n` and `n+8` are the two hardware threads of one core:

| Container                 | Cores   | CPUs            |
| ------------------------- | ------- | --------------- |
| Backend (Gunicorn)        | 1, 2    | `1,2,9,10`      |
| PostgreSQL                | 3       | `3,11`          |
| k6                        | 4, 5    | `4,5,12,13`     |
| Monitoring and the system | 0, 6, 7 | `0,6,7,8,14,15` |

The system itself isn't pinned, so it may also use the other cores. Machines with fewer cores, or that number their hardware threads differently, set `BACKEND_CPUSET`, `DB_CPUSET`, `K6_CPUSET` and `MONITORING_CPUSET` in `.env` (see `lscpu --extended`). An empty value leaves a container unpinned. `make up` refuses a pinning that gives a CPU to two containers, or splits a core's hardware threads between them. `make monitor`, and `make up` while monitoring runs, also check monitoring's, so `MONITORING_CPUSET` only matters if you use it. Results measured with another pinning aren't comparable.

Which commands need a pinning that fits your machine:

| Commands                                                                                            | Pinning                                                                |
| --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `make load`, `make capacity`, `make login`, `make spike`, `make soak`, `make regression`, `make up` | Needed and checked: they stop if it can't be used                      |
| `make monitor`                                                                                      | Needed and checked, including monitoring's                             |
| `make restore`, `make snapshot`                                                                     | Needed but not checked: Docker refuses CPUs that don't exist           |
| `make smoke`                                                                                        | Not needed: it always runs unpinned, whatever the variables are set to |
| All others                                                                                          | Not needed: they start no containers                                   |

The smoke test checks correctness and not speed, so it works on any number of CPUs without configuration. It leaves the Backend unpinned, but every test that measures speed first starts it again with its pinning.

The pinning was reviewed after the first capacity runs, and has been fixed since. PostgreSQL's core runs out first, at about 28 Journeys per second, while the Backend uses about a quarter of its CPUs and k6 under 2% of its own. Moving a core from k6 to PostgreSQL would probably raise Capacity, though that wasn't measured, but not change what limits it, and would leave k6 less room for the spike test.

## The Backend

The Backend is [`realworld-django-ninja`](https://github.com/tenthousandrpm/realworld-django-ninja), an unmodified git submodule at a fixed commit. Its own setup runs a development server, so this repo builds its own image from [`docker/backend/`](docker/backend/): Gunicorn with 4 workers, debug mode off, and PostgreSQL. The 4 workers are part of the fixed setup. `GUNICORN_WORKERS` changes them only to show that [the Regression check](#the-regression-check) catches a slower Backend. It also writes errors to the container's log, which Django doesn't do with debug mode off. The versions of the images and Python packages are fixed, so results don't change because of an update nobody chose.

## The Dataset

Every measured run starts from the same data: 1,000 users, 10,000 articles, 50,000 comments, 100,000 favorites, 20,000 follows and 200 tags. Activity is concentrated, as on a real blog: the most popular 1% of articles have about a quarter of all favorites and comments, and the most popular 5% of authors have about a third of all articles and followers. The text is random words.

`make restore` deletes everything in the Backend's database and replaces it with a saved snapshot. The copy takes less than half a second, and the whole command about 2 seconds, measured on an 8-core machine. The first restore also generates the Dataset and saves the snapshot, which takes about 10 seconds. The same happens when the files in [`dataset/`](dataset/) or the Backend itself have changed.

Both commands print the Dataset's identifier, a hash of its contents. Results are only comparable if it is the same.

Users are called `user-1` to `user-1000`. They log in as `user-1@example.com` and so on, with the password `dataset-password`. Articles have the slugs `article-1` to `article-10000`. A lower number means more popular.

## How it fits together

| Layer       | Where                   | What it does                                                                               |
| ----------- | ----------------------- | ------------------------------------------------------------------------------------------ |
| API clients | `src/clients/`          | Know the endpoints and label each request with its group. They never judge it              |
| Journeys    | `src/journeys/`         | Combine client calls, and check each response's status and main content                    |
| Dataset     | `dataset/`, `src/data/` | Generates and restores the Dataset, and tells the Journeys which users and articles it has |
| Workload    | `src/workload.ts`       | Each Journey's share of the Arrival Rate, and the k6 scenarios and VUs that start it       |
| Targets     | `src/targets.ts`        | The Targets per request group, for k6's thresholds and the verdict                         |
| Test types  | `src/tests/`            | Combine Journeys with a load shape, and decide when a run fails                            |
| Verdict     | `tools/`                | Saves a run's results and decides its outcome, in Node without k6 or Docker                |

Each `make` command for a test type starts the Backend, restores the Dataset, and hands over to [`tools/cli.ts`](tools/cli.ts), which runs that test type's script from `src/tests/` in k6, saves the results and passes them to the verdict. k6 measures, and the verdict decides: k6's thresholds only show the Targets.

The terms, such as Journey, Arrival Rate, Capacity and Finding, are defined in [`GLOSSARY.md`](GLOSSARY.md). The main decisions and why they were made are in [`docs/adr/`](docs/adr/):

- [0001](docs/adr/0001-seed-the-database-directly.md): seed the Dataset straight into PostgreSQL, not through the API
- [0002](docs/adr/0002-run-load-and-backend-on-one-machine.md): run k6 and the Backend on one machine, on separate cores
- [0003](docs/adr/0003-run-each-capacity-step-in-its-own-k6-run.md): run each capacity Step in its own k6 run
- [0004](docs/adr/0004-compare-one-run-with-the-baseline-by-a-fixed-share.md): compare one run with the Baseline by a fixed share
- [0005](docs/adr/0005-run-the-login-tests-steps-in-one-k6-run.md): run the login test's Steps in one k6 run
- [0006](docs/adr/0006-judge-the-spike-tests-recovery-in-windows-of-one-k6-run.md): judge the spike test's recovery in windows of one k6 run

The smoke test checks correctness, not speed. One failed check fails the run. It runs every Journey at one Journey per second for a minute. `make smoke DURATION=6m` runs it for longer, which also shows that token renewal works, because tokens last only 5 minutes.

## Journeys

| Journey          | Steps                                                 |
| ---------------- | ----------------------------------------------------- |
| Anonymous reader | Article list, tags, open an article, its comments     |
| Logged-in reader | Feed, open an article, favorite it, follow its author |
| Writer           | Publish an article, edit it, comment on it            |

Favoriting an article or following an author twice is a known Backend Bug, so the logged-in reader does the opposite when the article is already favorited or the author already followed. It never follows its own user.

The writer edits and comments on the article it has just published, because only its author may edit an article. The Backend makes an article's slug from its title, so every title contains when the run started and the iteration's number. Articles from different VUs, or from repeated runs without `make restore`, then never share a slug. The edit changes only the body, so the slug stays the same. New articles get tags that the Dataset already has, so the tag list doesn't grow during a run.

Each k6 virtual user (VU) always uses the same Dataset user, and no other VU uses it at the same time. Checking a password is slow on purpose, so all of these users log in before the load starts, in `setup()`. They are taken from `user-1000` downwards, because the first users are the most popular authors. k6 doesn't say in advance which VU will run which Journey, so `setup()` logs in a user for every VU, including those that only run the anonymous reader. Tokens last 5 minutes. A VU renews its token through `GET /user`, which returns a fresh one without checking the password, when less than 2 minutes are left. A user whose token is about to expire or already has logs in again.

Logins and renewals are labelled with their own request groups, `login` and `token-renewal`, so that they don't count towards the other groups' Targets. Their load on the Backend is still real, so the `logins` and `token_renewals` counters show how many took place during the load. `setup_logins` counts the logins before it.

## The load test

`make load` starts the Backend if needed, restores the Dataset, and runs every Journey for 10 minutes at a fixed Arrival Rate, however slowly the Backend answers:

| Journey          | Share |
| ---------------- | ----- |
| Anonymous reader | 70%   |
| Logged-in reader | 20%   |
| Writer           | 10%   |

The Workload is an assumption, because there is no real traffic to copy. Normal Load is half of Capacity: 14 Journeys per second on the reference machine, see [the capacity test](#the-capacity-test). Another Arrival Rate is a setting, `make load RATE=20`, and so is another length, `make load DURATION=30m`. On another machine or pinning, measure Capacity first, because Normal Load only holds for the setup it was measured on.

Each request group is judged against its Targets:

| Request group  | Requests                                               | p95    | p99    |
| -------------- | ------------------------------------------------------ | ------ | ------ |
| `simple-read`  | Single article, comments, tags, profile                | 200 ms | 500 ms |
| `article-list` | Article lists and the feed                             | 400 ms | 1 s    |
| `write`        | Publishing, editing, commenting, favoriting, following | 500 ms | 1 s    |

Fewer than 0.1% of a group's requests may fail, and a response with the wrong status or without its main content counts as failed. Token renewals have no Target. Logins have one (p95 1 s, p99 2 s), but the load test doesn't judge them, because they happen mostly before the load, all at once. [The login test](#the-login-test) does. The Targets were chosen before measuring, and they are not relaxed because the Backend misses them.

A run has one of three outcomes:

- **Targets met**: `make load` succeeds.
- **Targets missed**: `make load` fails and names each request group that missed a Target, and by how much. If the Backend was so slow that all of a Journey's VUs were busy and its Journeys couldn't start on time, that is a missed Target too.
- **Run invalid**: k6 couldn't start every Journey on time although that Journey had VUs free, or every Target was met anyway. Then k6 itself couldn't keep up, the Backend didn't get the intended load, and slow responses might be k6's fault. It also fails `make load`. A judged request group without requests makes a run invalid too.

Each Journey has its own VUs, ten times its Arrival Rate, so one Journey can run out of them while the others have VUs free. k6 can't say how many of one Journey's VUs were busy, so the verdict works it out. The Backend kept them all busy if that Journey's slowest 1% took longer than its VUs allow, 10 seconds, and at least as many VUs were busy in all as the Journeys that couldn't start have. Otherwise k6 couldn't keep up.

k6 shows the Targets as thresholds at the end of a run. The outcome itself comes from the verdict logic in [`tools/`](tools/), which reads the saved results without k6 or Docker. `make test` tests it on saved results, in CI too.

Each run saves its results in `results/`: the Arrival Rate and Workload, Journeys and requests per second, the figures for each request group, the hardware, the CPU pinning, the number of Gunicorn workers, the versions of this repo, the Backend, k6, PostgreSQL and Docker, and the Dataset's identifier. They don't contain the machine's name or its user. Results are only comparable with results from the same setup and Dataset.

## The capacity test

`make capacity` finds Capacity: the highest Arrival Rate at which the Backend meets every Target. It starts the Backend if needed, restores the Dataset, and runs the Workload in Steps of 2 minutes, raising the Arrival Rate at each Step:

| Setting         | Default | What it is                           |
| --------------- | ------- | ------------------------------------ |
| `FIRST_RATE`    | 10      | The first Step, in Journeys/s        |
| `RATE_INCREASE` | 10      | How much each Step adds, Journeys/s  |
| `MAX_RATE`      | 100     | No Step goes above it, in Journeys/s |

For example `make capacity FIRST_RATE=20 RATE_INCREASE=5 MAX_RATE=60`. With the defaults, the test lasts at most about 20 minutes, plus the logins before each Step. To try it out quickly, run only two Steps, such as `FIRST_RATE=2 RATE_INCREASE=2 MAX_RATE=4`.

Each Step is a k6 run of its own, judged on its own requests exactly like a load test at that rate ([ADR 0003](docs/adr/0003-run-each-capacity-step-in-its-own-k6-run.md)). The test stops after the first Step that doesn't meet every Target. The report shows every Step, and then one of these:

- **Capacity found**: names the last Step that met every Target, which is Capacity, and the first Step that missed one, with the Targets it missed. `make capacity` succeeds.
- **No Step met the Targets**: even the first Step missed one. Start lower.
- **Capacity wasn't reached**: every Step up to `MAX_RATE` met every Target. Go higher.
- **Invalid**: k6 couldn't keep up at a Step, so that Step says nothing about the Backend's Capacity, and is never taken as it. The report still names the last Step that met every Target.
- **Incomplete**: the test stopped early, for example because k6 failed.

Each of these except the first fails `make capacity`. The results are saved after every Step in `results/capacity-....json`, with the same setup and versions as a load test's, and the top database queries of the whole test next to them. `make judge` reports them again. Capacity is only published once three separate runs agree.

### Capacity on the reference machine

**Capacity is 28 Journeys per second**, about 109 requests per second, on the 8-core reference machine with the default CPU pinning, Backend `576276fe0d2a` and Dataset `3ba2059a41f0`. Three separate runs of `make capacity FIRST_RATE=18 RATE_INCREASE=2 MAX_RATE=40` agree ([1](docs/results/capacity-2026-12-16T16-05-47Z.json), [2](docs/results/capacity-2026-12-16T16-22-08Z.json), [3](docs/results/capacity-2026-12-16T16-38-30Z.json)), with monitoring on, nothing else heavy running and the containers of a separate API test project stopped:

| Run | p95 at 28 Journeys/s: article-list, simple-read, write | First Step that missed |
| --- | ------------------------------------------------------ | ---------------------- |
| 1   | 114.9 ms, 40.1 ms, 36.2 ms                             | 30, p95 up to 2.9 s    |
| 2   | 114.9 ms, 38.9 ms, 36.4 ms                             | 30, p95 up to 2.8 s    |
| 3   | 107.8 ms, 36.1 ms, 34.2 ms                             | 30, p95 up to 2.8 s    |

The runs differ by up to 11% in p95 at 28 Journeys per second (simple-read: 36.1 to 40.1 ms), and in how many Journeys k6 couldn't start at 30: 116, 107 and 54. No request failed in any Step.

Normal Load is therefore 14 Journeys per second, and [the load test](docs/results/load-2026-12-16T17-06-35Z.json) met every Target there: p95 72.6 ms for article lists, 20.3 ms for simple reads and 19.9 ms for writes, with no failures.

What runs out first is PostgreSQL's single core, between 28 and 30 Journeys per second, while the Backend uses about a quarter of its CPUs. Then Gunicorn's workers all wait on it, and every request queues behind them, which is why all groups miss their Targets at once. The Findings, each with its evidence:

- [#25](https://github.com/tenthousandrpm/automation-performance-k6/issues/25) Article lists count the favorites of every article to show 20
- [#26](https://github.com/tenthousandrpm/automation-performance-k6/issues/26) Article lists count their articles by joining every favorite
- [#27](https://github.com/tenthousandrpm/automation-performance-k6/issues/27) Every request opens a new database connection

The spec's suspected causes, from reading the code, came out as follows:

| Suspected cause                                                                    | Outcome                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| List pages run extra queries for every article, for its tags and author            | Confirmed, small: 40 extra queries per list, but about 1.4% of the time taken by the 25 query shapes that took longest in all. Not a Finding                                                                                                  |
| Article lists count favorites on every request, and their sort column has no index | Confirmed as [#25](https://github.com/tenthousandrpm/automation-performance-k6/issues/25) and [#26](https://github.com/tenthousandrpm/automation-performance-k6/issues/26). The missing index alone is ruled out: one doesn't change the plan |
| Every request that uses the database opens a new connection                        | Confirmed as [#27](https://github.com/tenthousandrpm/automation-performance-k6/issues/27)                                                                                                                                                     |
| Reading the current user adds a session row each time                              | Confirmed: 274 rows after 142 logins and 132 renewals. An effect isn't shown, at one renewal every 5 seconds                                                                                                                                  |

## The login test

`make login` shows how many logins per second the Backend handles within the login Target: p95 1 s and p99 2 s, with fewer than 0.1% failed. Logins are tested alone, because they are slow on purpose and would hide everything else. The Backend checks each password with Django's default hasher, PBKDF2 with a million rounds, so that stolen password hashes are expensive to guess. One login takes about 0.2 seconds of a CPU. A low number is the cost of that protection, so it isn't a Finding by itself.

The test starts the Backend if needed, restores the Dataset, and starts logins of random users from the Dataset at a rate that rises in 10 Steps of 30 seconds, about 5 minutes in all:

| Setting               | Default | What it is                        |
| --------------------- | ------- | --------------------------------- |
| `LOGIN_FIRST_RATE`    | 2       | The first Step, in logins/s       |
| `LOGIN_RATE_INCREASE` | 2       | How much each Step adds, logins/s |

All the Steps run in one k6 run, one after another ([ADR 0005](docs/adr/0005-run-the-login-tests-steps-in-one-k6-run.md)), and each is judged on its own logins. The answer is the last Step that met the login Target before the first that missed it, as in the capacity test. Otherwise the report says that every Step met it, so the limit wasn't reached and the rate should go higher, or that even the first Step missed it. A Step is invalid if k6 couldn't start its logins on time although its slowest logins left VUs free: then k6 couldn't keep up, and if that happens before a Step missed the Target, the test gives no answer. An invalid Step after one that missed doesn't matter, because the answer was already decided, as in the capacity test. Each Step has a VU for every 5 seconds' worth of logins, more than twice the slowest login the Target accepts. The results are saved in `results/login-....json`, with the same setup and versions as a load test's, and `make judge` reports them again.

### Logins on the reference machine

**The Backend handles 12 logins per second within the login Target** on the 8-core reference machine with the default CPU pinning, Backend `576276fe0d2a` and Dataset `3ba2059a41f0`. Four runs of `make login` agree ([1](docs/results/login-2026-12-16T23-02-46Z.json), [2](docs/results/login-2026-12-16T23-08-21Z.json), [3](docs/results/login-2026-12-16T23-14-12Z.json), [4](docs/results/login-2026-12-16T23-19-21Z.json)). Monitoring was on, nothing else heavy was running and the containers of a separate API test project were stopped:

| Run | p95, p99 at 12 logins/s | p95, p99 at 14 logins/s |
| --- | ----------------------- | ----------------------- |
| 1   | 303.2 ms, 308.5 ms      | 2617.6 ms, 2698.9 ms    |
| 2   | 303.3 ms, 307.3 ms      | 2503.5 ms, 2618.2 ms    |
| 3   | 305.5 ms, 310.0 ms      | 2458.1 ms, 2551.3 ms    |
| 4   | 297.6 ms, 304.5 ms      | 2361.2 ms, 2462.4 ms    |

No login failed in any Step. Up to 12 logins per second, a login takes little more than hashing its password, 0.2 to 0.3 seconds. At 14, logins arrive faster than the Backend can hash them, so they queue and take about 2.5 seconds. From 16 on, the Backend is slow enough to keep all of a Step's VUs busy, and k6 can't start every login on time. That counts as a missed Target, not as k6 failing to keep up.

What runs out is the Backend's CPUs. In [the first run](docs/results/login-2026-12-16T23-02-46Z-cpu.csv), during the Step at 14 logins per second, the Backend used about 3.9 of its 4 CPUs, PostgreSQL 0.06 of a CPU and k6 0.01. In each run, all of the database's queries together took about 0.7 seconds, for about 2,850 logins.

This isn't a Finding. The cost of a login is Django's deliberate defence against password guessing, and the Backend uses Django's default. It only matters if many visitors log in at once, which the Workload doesn't assume: its users renew their tokens instead of logging in again.

## The spike test

`make spike` shows whether the Backend recovers after a sudden burst, and how quickly. It starts the Backend if needed, restores the Dataset, and runs the Workload for 5 minutes:

| Seconds | Phase  | Arrival Rate                        |
| ------- | ------ | ----------------------------------- |
| 0-60    | before | Normal Load, 14 Journeys/s (`RATE`) |
| 60-120  | burst  | 3 times Normal Load, 42 Journeys/s  |
| 120-300 | after  | Normal Load again                   |

The rate jumps at once, without a ramp. All three phases run in one k6 run, so the load never pauses. Each phase is judged like a load test at its own Arrival Rate, which also shows whether k6 kept up. Each request is also counted in the 10-second window in which its Journey started ([ADR 0006](docs/adr/0006-judge-the-spike-tests-recovery-in-windows-of-one-k6-run.md)). The report shows every phase and every window, and then one of these:

- **Recovered**: says how many seconds after the burst the Backend met every Target again, in every window to the end of the run. A window that met them between two that missed doesn't count. `make spike` succeeds.
- **Not recovered**: the last window still missed a Target. `make spike` fails.
- **No answer**: the Backend already missed a Target before the burst, at Normal Load, so there was nothing to recover to. It fails too.
- **Invalid**: k6 couldn't keep up during a phase, so the Backend didn't get the intended load. It fails too.

Missing the Targets during the burst is expected at 3 times Normal Load, above Capacity. The report lists what the burst missed, but it doesn't decide the outcome. A window holds about 100 requests of each request group, so one failed request in it is more than the 0.1% that may fail, and counts as a miss. A window without requests in a request group counts as missing its Targets too, because the Backend may have answered nothing. The results are saved in `results/spike-....json`, with the same setup and versions as a load test's, and `make judge` reports them again.

### Spikes on the reference machine

**The Backend recovers within 10 to 20 seconds of a burst at 3 times Normal Load**, on the 8-core reference machine with the default CPU pinning, Backend `576276fe0d2a` and Dataset `3ba2059a41f0`. Three runs of `make spike` ([1](docs/results/spike-2026-12-17T00-56-37Z.json), [2](docs/results/spike-2026-12-17T01-06-22Z.json), [3](docs/results/spike-2026-12-17T02-19-34Z.json)), with monitoring on, nothing else heavy running and the containers of a separate API test project stopped:

| Run | Burst: Journeys/s started of 42, dropped | Burst p95: article-list, simple-read, write | Recovered after |
| --- | ---------------------------------------- | ------------------------------------------- | --------------- |
| 1   | 33.9, 492                                | 4246.7 ms, 4164.1 ms, 4171.5 ms             | 10 s            |
| 2   | 33.7, 498                                | 4295.1 ms, 4197.9 ms, 4200.8 ms             | 20 s            |
| 3   | 34.5, 451                                | 4079.8 ms, 3990.2 ms, 3990.9 ms             | 10 s            |

42 Journeys per second is far above Capacity, 28. During [the burst of run 2](docs/results/spike-2026-12-17T01-06-22Z-cpu.csv) PostgreSQL's core ran out, at 1.9 of its 2 hardware threads, while the Backend used 1 of its 4 CPUs and k6 0.07. Every Journey's VUs were busy, so about 450 to 500 Journeys couldn't start on time, which counts against the Backend, not k6. No request failed in any run.

In the first 10 seconds after the burst, responses were still slow while the queue drained: article lists took about 3.8 s at p95. In the next 10 seconds they were back near the Target, at 399.9, 481.6 and 273.2 ms p95 in the three runs, which is why one run counted 20 seconds. From 20 seconds after the burst every window was about as fast as before it: 70 to 76 ms p95 for article lists, against 67 to 71 ms. The Backend kept no lasting harm from the burst, so it isn't a Finding: what runs out during it is the limit the capacity test already found.

Run 1 is the saved example the verdict is tested on, [`tools/saved-results/spike-recovered-after-ten-seconds.json`](tools/saved-results/spike-recovered-after-ten-seconds.json). It ran before the code was committed, and run 3 before this section was, so their results name the repository version as `-dirty`. The k6 scripts were tidied up between runs 2 and 3, without changing the load.

## The soak test

`make soak` shows whether the Backend gets slower over time. It starts the Backend if needed, restores the Dataset, and runs the Workload at Normal Load for an hour. `make soak DURATION=10m` runs it for less, to try it out, and `RATE` sets another Arrival Rate.

The whole run is judged against the Targets like a load test. Then its first and last sixth, 10 minutes each in an hour, are compared:

- **Response times**: each request group's p95 and p99 at the end against those at the start. If one rose more than 20% the run fails, which is the share that counts as a [Regression](#the-regression-check). That share was set above the variation between separate runs, not between two parts of one run. The Journeys that started in each part are counted in it.
- **Memory per container**: the Backend's, PostgreSQL's and k6's, as `docker stats` counts it, sampled every 30 seconds with or without monitoring. The report shows the average in each part and how much it changed. Memory has no Target, so a change is shown but doesn't fail the run: a steady rise is a reason to look closer, in Grafana for example, and becomes a Finding once explained.
- **Authentication**: tokens last 5 minutes, so during an hour every logged-in user renews its token about every 3 minutes. Any response that refused a token (status 401), and any failed login or token renewal, fails the run. So does a run longer than 5 minutes that renewed no token, because it wouldn't show that renewal works.

`make soak` succeeds if the Targets were met, the end wasn't slower than the start and users stayed logged in. It fails otherwise, and when k6 couldn't keep up the run is invalid. The results are saved in `results/soak-....json`, with the memory samples, and `make judge` reports them again.

### An hour on the reference machine

**Article lists got 22% slower in an hour**, so the soak test fails on the 8-core reference machine with the default CPU pinning, Backend `576276fe0d2a` and Dataset `3ba2059a41f0`, at 14 Journeys per second with monitoring on ([results](docs/results/soak-2026-12-17T02-06-39Z.json)). Every Target was met over the whole hour, with no failed request and no dropped Journey, and users stayed logged in: 838 token renewals, no failed one and no refused token. The first 10 minutes against the last 10:

| Request group | p95 start, end     | p99 start, end     | Change, p95 and p99 |
| ------------- | ------------------ | ------------------ | ------------------- |
| article-list  | 73.98 ms, 90.51 ms | 78.43 ms, 95.01 ms | +22.3%, +21.1%      |
| simple-read   | 20.68 ms, 20.99 ms | 40.43 ms, 41.89 ms | +1.5%, +3.6%        |
| write         | 20.14 ms, 22.43 ms | 22.24 ms, 25.1 ms  | +11.4%, +12.9%      |

| Container  | Memory at the start | At the end | Change |
| ---------- | ------------------- | ---------- | ------ |
| Backend    | 209 MiB             | 209 MiB    | +0%    |
| PostgreSQL | 104 MiB             | 107 MiB    | +3.4%  |
| k6         | 180 MiB             | 216 MiB    | +19.6% |

Article lists rose steadily through the hour, not in a jump. The Workload's writers published about 5,000 articles, half as many again as the Dataset has, and article lists join and count the favorites of every article to show 20 ([#25](https://github.com/tenthousandrpm/automation-performance-k6/issues/25), [#26](https://github.com/tenthousandrpm/automation-performance-k6/issues/26)), so they cost more with every article added. The same load on the grown database, with the Backend restarted, was as slow as the end of the hour, and only the list and feed queries had got slower. The Finding, with its evidence:

- [#31](https://github.com/tenthousandrpm/automation-performance-k6/issues/31) Article lists get slower as articles are added, by 22% in an hour at Normal Load

The Backend's memory didn't grow, and PostgreSQL's barely did. k6's own memory grew by a fifth, most likely the response times it keeps for its summary at the end. That is k6, not the Backend, and k6 kept up throughout. The rise of 11% to 13% in writes stayed within the allowed 20%.

## The Regression check

`make regression` answers whether a change made the Backend slower. It runs a load test with the Baseline's Arrival Rate and length, and compares each request group's p95 and p99 with the Baseline's. The Baseline is a load test result saved in [`baseline/load.json`](baseline/load.json): 14 Journeys per second for 10 minutes, Backend `576276fe0d2a`, on the reference machine with the default CPU pinning and monitoring on.

The outcome is one of these:

- **No Regression**: no group's p95 or p99 rose more than 20% above the Baseline's. `make regression` succeeds.
- **Regression**: names each group and percentile that rose more than 20%, and by how much. `make regression` fails.
- **Not compared**: the runs differ in more than the Backend, or one of them is invalid because k6 couldn't keep up. It fails too, and names each difference.

A different Backend version is what the check compares, so it is always allowed. A different Dataset, Arrival Rate, length or Workload never is. A different setup is refused too: the hardware, the CPU pinning, whether monitoring ran, the number of Gunicorn workers, and the versions of k6, PostgreSQL and Docker. `make regression` checks this before it starts, so it doesn't run for 10 minutes to be refused. To compare a deliberate change of setup anyway, add `ACCEPT_DIFFERENT_SETUP=1`: the report still lists what differs. The load test's own Journeys aren't compared, so a changed Journey needs a new Baseline.

`make compare RESULTS=...` compares saved results again, and `make baseline RESULTS=...` makes saved load test results the new Baseline, which is then committed. It refuses an invalid run. The Baseline is replaced on purpose, for example when the Backend got faster and that should be kept, never to make a failing check pass.

### Normal variation

Before choosing how much slower counts as a Regression, the load test ran 5 times in a row on the unchanged Backend, with the same setup as the Baseline. Each met every Target, with no failed requests and no dropped Journeys:

| Run          | article-list p95, p99 | simple-read p95, p99 | write p95, p99   |
| ------------ | --------------------- | -------------------- | ---------------- |
| 1            | 75.4 ms, 80.0 ms      | 22.0 ms, 41.9 ms     | 20.2 ms, 22.4 ms |
| 2            | 73.3 ms, 77.4 ms      | 21.7 ms, 40.6 ms     | 20.0 ms, 22.6 ms |
| 3            | 73.0 ms, 77.1 ms      | 20.8 ms, 39.8 ms     | 19.8 ms, 22.0 ms |
| 4 (Baseline) | 73.4 ms, 77.7 ms      | 20.6 ms, 39.9 ms     | 19.8 ms, 22.0 ms |
| 5            | 71.9 ms, 75.5 ms      | 20.3 ms, 40.1 ms     | 19.1 ms, 21.4 ms |

From the fastest run to the slowest, a percentile rose by at most 8.5% (simple-read p95), and by 4.8% to 5.9% for the others. `make variation` works this out from saved results. The Baseline may be any of these runs and a later run any other, so the allowed increase must be above the largest difference between two of them.

**The allowed increase is 20%**, more than twice that. Five runs show only part of the variation: the capacity runs, about five hours earlier and at twice the load, differed by up to 11%. A Backend a fifth slower is still caught, which on article lists is about 15 ms. Each of the 5 runs passes the check against each other, and [`tools/regression.test.ts`](tools/regression.test.ts) tests that on the saved runs, together with the two checks below. Why one run against one Baseline, with a fixed share, is in [ADR 0004](docs/adr/0004-compare-one-run-with-the-baseline-by-a-fixed-share.md). The 20% only holds for this Arrival Rate and setup.

### Proof that it catches a Regression

On the unchanged Backend, `make regression` passes: every percentile was within 3% of the Baseline's.

With half the Gunicorn workers, `make regression GUNICORN_WORKERS=2 ACCEPT_DIFFERENT_SETUP=1` fails, and names writes:

| Request group | Percentile | Baseline | 2 workers | Change  |
| ------------- | ---------- | -------- | --------- | ------- |
| article-list  | p95        | 73.4 ms  | 65.5 ms   | -10.8%  |
| article-list  | p99        | 77.7 ms  | 70.4 ms   | -9.5%   |
| simple-read   | p95        | 20.6 ms  | 22.9 ms   | +11.3%  |
| simple-read   | p99        | 39.9 ms  | 38.8 ms   | -2.8%   |
| write         | p95        | 19.8 ms  | 59.8 ms   | +202.5% |
| write         | p99        | 22.0 ms  | 66.1 ms   | +200.5% |

That run met every Target on its own, so only the comparison with the Baseline shows that the Backend got slower. Why writes in particular slowed, while article lists got a little faster, wasn't investigated. `make up` without `GUNICORN_WORKERS` goes back to 4 workers.

## Monitoring

`make monitor` starts Prometheus, Grafana and cAdvisor at fixed versions. Open Grafana at <http://localhost:3002>: the dashboard "Backend during a run" opens without logging in, and shows while a test runs:

- the p95 and p99 response times of each request group, over the last few seconds rather than since the start
- requests per second and the share of failed responses in each request group, also over the last few seconds
- Journeys started and dropped per second, and how many k6 VUs are busy
- the CPU and memory each container uses, from cAdvisor

Changing the dashboard needs Grafana's admin login, `admin`/`admin` by default. Saved changes don't survive a restart: the dashboard comes from [`docker/monitoring/`](docker/monitoring/).

While Prometheus runs, `make smoke`, `make load`, `make capacity`, `make login`, `make spike` and `make soak` tell k6 to send it their metrics. Without it, they run as before. Results record whether monitoring ran, because sending metrics is extra work for k6. Monitoring runs on the cores the system uses, not those of k6, the Backend or PostgreSQL. `make down` stops it, and Prometheus keeps its data for the next start.

PostgreSQL always collects statistics on its queries with `pg_stat_statements`, monitored or not. `make restore` resets them, so they cover only the run that follows, including the logins before the load. `make load`, `make capacity`, `make login`, `make spike` and `make soak` save the 25 queries that took the most time next to their results, as `results/load-...-queries.csv`, for example. `make queries` shows them at any time. Statistics are per query shape, with values replaced by `$1`, `$2` and so on, so a query that runs for every article on a list counts as one.

## Checks

Every pull request and every push to `main` runs `make lint`, `make test` and `make smoke` in [GitHub Actions](.github/workflows/checks.yml). CI never judges speed, because shared runners vary too much.

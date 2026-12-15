# automation-performance-k6

[![Checks](https://github.com/tenthousandrpm/automation-performance-k6/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/tenthousandrpm/automation-performance-k6/actions/workflows/checks.yml)

Performance tests in TypeScript and [k6](https://k6.io/) for a [RealWorld](https://github.com/realworld-apps/realworld) Backend. The goal is to find how much load the Backend can take on a fixed setup, what limits it, and whether a change made it slower.

This is work in progress. So far there are a smoke test and a load test, and the [spec](https://github.com/tenthousandrpm/automation-performance-k6/issues/1) describes what comes next.

## Getting started

You need Git, Make, Node.js (20.19 or later in version 20, 22.13 or later in version 22, or 24 and later) and Docker with Docker Compose. k6 runs in Docker, so you don't need to install it.

```bash
git clone https://github.com/tenthousandrpm/automation-performance-k6.git
cd automation-performance-k6
make setup
make up
make smoke
```

Don't clone with `--recurse-submodules`: it also downloads the Backend's bundled frontends, which the tests don't need.

## Commands

| Command         | What it does                                                                                                            |
| --------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `make setup`    | Fetches the Backend and installs the development dependencies                                                           |
| `make up`       | Starts the Backend and waits until it is ready                                                                          |
| `make down`     | Stops the Backend and keeps its data                                                                                    |
| `make restore`  | Puts the Backend's database back to the Dataset                                                                         |
| `make snapshot` | Generates the Dataset again and saves it                                                                                |
| `make smoke`    | Restores the Dataset, then checks that the tests and the Backend work, in about a minute. `DURATION=6m` makes it longer |
| `make load`     | Restores the Dataset, runs the Workload at `RATE` Journeys per second (10) for `DURATION` (10m), and judges the run     |
| `make judge`    | Judges saved results again: `make judge RESULTS=results/load-....json`                                                  |
| `make test`     | Tests the verdict logic on saved results, without Docker                                                                |
| `make lint`     | Checks lint rules, formatting and types                                                                                 |
| `make format`   | Fixes lint problems and formats the code                                                                                |

`make` on its own lists the commands.

## Configuration

The Backend is published on port 8002 of your machine, and only there. To use another port, copy `.env.example` to `.env` and change `BACKEND_PORT`, or set it as an environment variable. The tests reach the Backend through Docker's network, so they work with any port.

### CPU pinning

k6 and the Backend share one machine ([ADR 0002](docs/adr/0002-run-load-and-backend-on-one-machine.md)), so each container is pinned to its own CPU cores. On the 8-core reference machine, where CPUs `n` and `n+8` are the two hardware threads of one core:

| Container                 | Cores   | CPUs        |
| ------------------------- | ------- | ----------- |
| Backend (Gunicorn)        | 1, 2    | `1,2,9,10`  |
| PostgreSQL                | 3       | `3,11`      |
| k6                        | 4, 5    | `4,5,12,13` |
| Monitoring and the system | 0, 6, 7 | not pinned  |

Machines with fewer cores, or that number their hardware threads differently, set `BACKEND_CPUSET`, `DB_CPUSET` and `K6_CPUSET` in `.env` (see `lscpu --extended`). An empty value leaves a container unpinned, as CI does. `make up` refuses a pinning that gives a CPU to two containers, or splits a core's hardware threads between them. Results measured with another pinning aren't comparable.

## The Backend

The Backend is [`realworld-django-ninja`](https://github.com/tenthousandrpm/realworld-django-ninja), an unmodified git submodule at a fixed commit. Its own setup runs a development server, so this repo builds its own image from [`docker/backend/`](docker/backend/): Gunicorn with 4 workers, debug mode off, and PostgreSQL. It also writes errors to the container's log, which Django doesn't do with debug mode off. The versions of the images and Python packages are fixed, so results don't change because of an update nobody chose.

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
| Workload    | `src/workload.ts`       | Each Journey's share of the Arrival Rate                                                   |
| Targets     | `src/targets.ts`        | The Targets per request group, for k6's thresholds and the verdict                         |
| Test types  | `src/tests/`            | Combine Journeys with a load shape, and decide when a run fails                            |
| Verdict     | `tools/`                | Saves a run's results and decides its outcome, in Node without k6 or Docker                |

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

The Workload is an assumption, because there is no real traffic to copy. Normal Load is half of Capacity, which isn't measured yet, so the Arrival Rate is a setting for now: `make load RATE=20`.

Each request group is judged against its Targets:

| Request group  | Requests                                               | p95    | p99    |
| -------------- | ------------------------------------------------------ | ------ | ------ |
| `simple-read`  | Single article, comments, tags, profile                | 200 ms | 500 ms |
| `article-list` | Article lists and the feed                             | 400 ms | 1 s    |
| `write`        | Publishing, editing, commenting, favoriting, following | 500 ms | 1 s    |

Fewer than 0.1% of a group's requests may fail, and a response with the wrong status or without its main content counts as failed. Token renewals have no Target. Logins have one (p95 1 s, p99 2 s), but the load test doesn't judge them, because they happen mostly before the load, all at once. The login test will. The Targets were chosen before measuring, and they are not relaxed because the Backend misses them.

A run has one of three outcomes:

- **Targets met**: `make load` succeeds.
- **Targets missed**: `make load` fails and names each request group that missed a Target, and by how much. If the Backend was so slow that every VU was busy and Journeys couldn't start on time, that is a missed Target too.
- **Run invalid**: k6 couldn't start every Journey on time although it had VUs free, or every Target was met anyway. Then k6 itself couldn't keep up, the Backend didn't get the intended load, and slow responses might be k6's fault. It also fails `make load`. A judged request group without requests makes a run invalid too.

k6 shows the Targets as thresholds at the end of a run. The outcome itself comes from the verdict logic in [`tools/`](tools/), which reads the saved results without k6 or Docker. `make test` tests it on saved results, in CI too.

Each run saves its results in `results/`: the Arrival Rate and Workload, Journeys and requests per second, the figures for each request group, the hardware, the CPU pinning, the versions of this repo, the Backend, k6, PostgreSQL and Docker, and the Dataset's identifier. They don't contain the machine's name or its user. Results are only comparable with results from the same setup and Dataset.

Every pull request and every push to `main` runs `make lint`, `make test` and `make smoke` in [GitHub Actions](.github/workflows/checks.yml). CI never judges speed, because shared runners vary too much.

The terms are defined in [`GLOSSARY.md`](GLOSSARY.md), and the main decisions are in [`docs/adr/`](docs/adr/).

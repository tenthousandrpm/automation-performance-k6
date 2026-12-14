# automation-performance-k6

[![Checks](https://github.com/tenthousandrpm/automation-performance-k6/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/tenthousandrpm/automation-performance-k6/actions/workflows/checks.yml)

Performance tests in TypeScript and [k6](https://k6.io/) for a [RealWorld](https://github.com/realworld-apps/realworld) Backend. The goal is to find how much load the Backend can take on a fixed setup, what limits it, and whether a change made it slower.

This is work in progress. So far there is a smoke test, and the [spec](https://github.com/tenthousandrpm/automation-performance-k6/issues/1) describes what comes next.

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

| Command       | What it does                                                  |
| ------------- | ------------------------------------------------------------- |
| `make setup`  | Fetches the Backend and installs the development dependencies |
| `make up`     | Starts the Backend and waits until it is ready                |
| `make down`   | Stops the Backend and keeps its data                          |
| `make smoke`  | Checks that the tests and the Backend work, in about a minute |
| `make lint`   | Checks lint rules, formatting and types                       |
| `make format` | Fixes lint problems and formats the code                      |

`make` on its own lists the commands.

## Configuration

The Backend is published on port 8002 of your machine, and only there. To use another port, copy `.env.example` to `.env` and change `BACKEND_PORT`, or set it as an environment variable. The tests reach the Backend through Docker's network, so they work with any port.

## The Backend

The Backend is [`realworld-django-ninja`](https://github.com/tenthousandrpm/realworld-django-ninja), an unmodified git submodule at a fixed commit. Its own setup runs a development server, so this repo builds its own image from [`docker/backend/`](docker/backend/): Gunicorn with 4 workers, debug mode off, and PostgreSQL. It also writes errors to the container's log, which Django doesn't do with debug mode off. The versions of the images and Python packages are fixed, so results don't change because of an update nobody chose.

## How it fits together

| Layer       | Where           | What it does                                                                  |
| ----------- | --------------- | ----------------------------------------------------------------------------- |
| API clients | `src/clients/`  | Know the endpoints and label each request with its group. They never judge it |
| Journeys    | `src/journeys/` | Combine client calls, and check each response's status and main content       |
| Test types  | `src/tests/`    | Combine Journeys with a load shape, and decide when a run fails               |

The smoke test checks correctness, not speed. One failed check fails the run.

Every pull request and every push to `main` runs `make lint` and `make smoke` in [GitHub Actions](.github/workflows/checks.yml). CI never judges speed, because shared runners vary too much.

The terms are defined in [`GLOSSARY.md`](GLOSSARY.md), and the main decisions are in [`docs/adr/`](docs/adr/).

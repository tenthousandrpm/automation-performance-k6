.DEFAULT_GOAL := help
# Runs in the Backend's image, because it uses the Backend's migrations and password hashing.
DATASET := docker compose run --rm --env PYTHONPATH=/app --volume "$(CURDIR)/dataset:/dataset:ro" backend python /dataset/snapshot.py

# The load test's Arrival Rate in Journeys per second, and how long it lasts. The rate defaults to
# Normal Load: half of the Capacity of 28 Journeys/s measured on the reference machine with the
# default CPU pinning (see README.md). It only holds for that setup. DURATION also sets the smoke
# test's length, so the load test's default is kept apart.
NORMAL_LOAD := 14
RATE ?= $(NORMAL_LOAD)
LOAD_DURATION = $(or $(DURATION),10m)
SOAK_DURATION = $(or $(DURATION),1h)
# The capacity test's Steps, in Journeys per second.
FIRST_RATE ?= 10
RATE_INCREASE ?= 10
MAX_RATE ?= 100
# The login test's first Step and how much each of its 10 Steps of 30 s adds, in logins per second.
# A login takes about 0.2 s of one CPU, so the Backend's 4 CPUs on the reference machine handle
# about 20 at most.
LOGIN_FIRST_RATE ?= 2
LOGIN_RATE_INCREASE ?= 2
# The Regression check refuses a setup that differs from the Baseline's, unless ACCEPT_DIFFERENT_SETUP=1.
ACCEPT_SETUP = $(if $(ACCEPT_DIFFERENT_SETUP),--accept-different-setup)
# How every test that measures speed starts: the pinning is checked, the Backend runs with it, and the
# Dataset is restored. Not prerequisites, because make runs those only once: in `make load smoke spike`
# the spike test would measure the Backend that the smoke test left unpinned. The + makes `make -n` show these steps too.
START_MEASURED = +$(MAKE) --no-print-directory up restore
# While monitoring runs, k6 also sends its metrics to Prometheus, and its CPU pinning is checked
# with the others'. Tests run the same without it.
MONITORING = $(shell docker compose --profile monitoring ps --quiet --status running prometheus 2>/dev/null)
K6_OUT = $(if $(MONITORING),--out experimental-prometheus-rw)

.PHONY: help setup up down monitor restore snapshot smoke load capacity login spike soak judge regression compare baseline variation queries test lint format

help: ## Show the available commands
	@grep -E '^[a-z0-9-]+:.*## ' $(MAKEFILE_LIST) | awk -F ':.*## ' '{printf "  %-10s %s\n", $$1, $$2}'

setup: ## Fetch the Backend and install the development dependencies
	git submodule update --init backend
	npm ci

up: ## Start the Backend and wait until it is ready
	@npx tsx tools/cli.ts check-cpu-pinning $(if $(MONITORING),--with-monitoring)
	docker compose up --build --detach --wait

down: ## Stop the Backend and monitoring, and keep their data
	docker compose --profile monitoring down

monitor: ## Start Prometheus and Grafana, and send them the metrics of the tests that follow
	@npx tsx tools/cli.ts check-cpu-pinning --with-monitoring
	docker compose --profile monitoring up --detach --wait prometheus cadvisor grafana
	@echo "Grafana: http://$$(docker compose --profile monitoring port grafana 3000)"

restore: ## Put the Backend's database back to the Dataset
	@$(DATASET) restore

snapshot: ## Generate the Dataset again and save it
	@$(DATASET) save

# Only when it is missing, so that a Backend checked out at another commit stays as it is.
backend/manage.py:
	git submodule update --init backend

# Needs only Git, Docker and Make, so it doesn't use `up`, which checks the CPU pinning with Node.js.
# It doesn't judge speed, so it runs unpinned, which works on any number of CPUs. It leaves the
# Backend unpinned, and the tests that measure speed start it again with its pinning.
smoke: export BACKEND_CPUSET :=
smoke: export DB_CPUSET :=
smoke: export K6_CPUSET :=
smoke: backend/manage.py ## Fetch and start the Backend, and check that it and the tests work. Longer with DURATION=6m
	docker compose up --build --detach --wait
	@$(DATASET) restore
	docker compose run --rm k6 run $(K6_OUT) $(if $(DURATION),--env DURATION=$(DURATION)) /src/tests/smoke.ts

load: ## Run the Workload at Normal Load (RATE=14) for DURATION (10m), and judge it against the Targets
	@$(START_MEASURED)
	@dataset=$$($(DATASET) identify) || exit $$?; \
	npx tsx tools/cli.ts load --rate $(RATE) --duration $(LOAD_DURATION) --dataset "$$dataset" $(if $(K6_OUT),--monitoring)

# Restores the Dataset once: each Step starts where the one before it left off, as with a load that
# keeps rising.
capacity: ## Raise the Arrival Rate every 2 minutes until a Target is missed, and report Capacity
	@$(START_MEASURED)
	@dataset=$$($(DATASET) identify) || exit $$?; \
	npx tsx tools/cli.ts capacity --first-rate $(FIRST_RATE) --rate-increase $(RATE_INCREASE) --max-rate $(MAX_RATE) \
		--dataset "$$dataset" $(if $(K6_OUT),--monitoring)

# Restores the Dataset, so that the saved database queries cover only the logins.
login: ## Start logins alone at a rate that rises every 30 s for 5 minutes, and report the highest within the Target
	@$(START_MEASURED)
	@dataset=$$($(DATASET) identify) || exit $$?; \
	npx tsx tools/cli.ts login --first-rate $(LOGIN_FIRST_RATE) --rate-increase $(LOGIN_RATE_INCREASE) \
		--dataset "$$dataset" $(if $(K6_OUT),--monitoring)

spike: ## Jump from Normal Load (RATE=14) to 3 times that and back, in 5 minutes: does the Backend recover?
	@$(START_MEASURED)
	@dataset=$$($(DATASET) identify) || exit $$?; \
	npx tsx tools/cli.ts spike --rate $(RATE) --dataset "$$dataset" $(if $(K6_OUT),--monitoring)

soak: ## Run Normal Load (RATE=14) for DURATION (1h): does the Backend get slower over time?
	@$(START_MEASURED)
	@dataset=$$($(DATASET) identify) || exit $$?; \
	npx tsx tools/cli.ts soak --rate $(RATE) --duration $(SOAK_DURATION) --dataset "$$dataset" $(if $(K6_OUT),--monitoring)

judge: ## Judge saved results again: make judge RESULTS=results/load-....json
	@npx tsx tools/cli.ts judge $(RESULTS)

regression: ## Run a load test like the Baseline's and compare it: did the Backend get slower?
	@$(START_MEASURED)
	@dataset=$$($(DATASET) identify) || exit $$?; \
	npx tsx tools/cli.ts regression --dataset "$$dataset" $(if $(K6_OUT),--monitoring) $(ACCEPT_SETUP)

compare: ## Compare saved load test results with the Baseline again: make compare RESULTS=results/load-....json
	@npx tsx tools/cli.ts compare $(RESULTS) $(ACCEPT_SETUP)

baseline: ## Replace the Baseline with saved load test results: make baseline RESULTS=results/load-....json
	@npx tsx tools/cli.ts baseline $(RESULTS)

variation: ## Show how much repeated load tests varied: make variation RESULTS="results/load-1.json ..."
	@npx tsx tools/cli.ts variation $(RESULTS)

queries: ## Show the database queries that took the most time since the last restore
	@npx tsx tools/cli.ts queries

test: ## Test the verdict logic on saved results, and the README's main figures on the published ones, without Docker
	npx tsx --test tools/*.test.ts

lint: ## Check lint rules, formatting and types
	npx eslint .
	npx prettier --check .
	npx tsc
	npx tsc --project tools

format: ## Fix lint problems and format the code
	npx eslint --fix .
	npx prettier --write .

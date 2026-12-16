.DEFAULT_GOAL := help
# Runs in the Backend's image, because it uses the Backend's migrations and password hashing.
DATASET := docker compose run --rm --env PYTHONPATH=/app --volume "$(CURDIR)/dataset:/dataset:ro" backend python /dataset/snapshot.py

# The load test's Arrival Rate in Journeys per second, and how long it lasts. Normal Load isn't
# known until Capacity has been measured, so the rate is a setting for now. DURATION also sets the
# smoke test's length, so the load test's default is kept apart.
RATE ?= 10
LOAD_DURATION = $(or $(DURATION),10m)
# The capacity test's steps, in Journeys per second, and how long each lasts. A shorter step is
# only for trying the test out: Capacity is measured with 2-minute steps.
FIRST_RATE ?= 10
RATE_INCREASE ?= 10
MAX_RATE ?= 100
STEP_DURATION ?= 2m
# While monitoring runs, k6 also sends its metrics to Prometheus, and its CPU pinning is checked
# with the others'. Tests run the same without it.
MONITORING = $(shell docker compose --profile monitoring ps --quiet --status running prometheus 2>/dev/null)
K6_OUT = $(if $(MONITORING),--out experimental-prometheus-rw)

.PHONY: help setup up down monitor restore snapshot smoke load capacity judge queries test lint format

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

smoke: restore ## Check that the tests and the Backend work, in about a minute. Longer with DURATION=6m
	docker compose run --rm k6 run $(K6_OUT) $(if $(DURATION),--env DURATION=$(DURATION)) /src/tests/smoke.ts

# k6 exits with 99 when a threshold failed. The verdict decides the outcome then, as it does
# otherwise. k6 runs as the current user, so that it can write the summary into results/.
load: up restore ## Run the Workload at RATE Journeys/s for DURATION (10m), and judge it against the Targets
	@mkdir -p results
	@dataset=$$($(DATASET) identify) || exit $$?; \
	docker compose run --rm --user "$$(id -u):$$(id -g)" --volume "$(CURDIR)/results:/results" k6 \
		run $(K6_OUT) --env RATE=$(RATE) --env DURATION=$(LOAD_DURATION) --summary-export /results/k6-summary.json /src/tests/load.ts; \
	status=$$?; if [ $$status -ne 0 ] && [ $$status -ne 99 ]; then exit $$status; fi; \
	npx tsx tools/cli.ts record results/k6-summary.json --rate $(RATE) --duration $(LOAD_DURATION) --dataset "$$dataset" $(if $(K6_OUT),--monitoring)

# Restores the Dataset once: each step starts where the one before it left off, as with a load that
# keeps rising.
capacity: up restore ## Raise the Arrival Rate every 2 minutes until a Target is missed, and report Capacity
	@dataset=$$($(DATASET) identify) || exit $$?; \
	npx tsx tools/cli.ts capacity --first $(FIRST_RATE) --increase $(RATE_INCREASE) --maximum $(MAX_RATE) \
		--step-duration $(STEP_DURATION) --dataset "$$dataset" $(if $(K6_OUT),--monitoring)

judge: ## Judge saved results again: make judge RESULTS=results/load-....json
	@npx tsx tools/cli.ts judge $(RESULTS)

queries: ## Show the database queries that took the most time since the last restore
	@npx tsx tools/cli.ts queries

test: ## Test the verdict logic on saved results, without Docker
	npx tsx --test tools/*.test.ts

lint: ## Check lint rules, formatting and types
	npx eslint .
	npx prettier --check .
	npx tsc
	npx tsc --project tools

format: ## Fix lint problems and format the code
	npx eslint --fix .
	npx prettier --write .

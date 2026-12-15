.DEFAULT_GOAL := help
# Runs in the Backend's image, because it uses the Backend's migrations and password hashing.
DATASET := docker compose run --rm --env PYTHONPATH=/app --volume "$(CURDIR)/dataset:/dataset:ro" backend python /dataset/snapshot.py

# The load test's Arrival Rate in Journeys per second, and how long it lasts. Normal Load isn't
# known until Capacity has been measured, so the rate is a setting for now. DURATION also sets the
# smoke test's length, so the load test's default is kept apart.
RATE ?= 10
LOAD_DURATION = $(or $(DURATION),10m)

.PHONY: help setup up down restore snapshot smoke load judge test lint format

help: ## Show the available commands
	@grep -E '^[a-z0-9-]+:.*## ' $(MAKEFILE_LIST) | awk -F ':.*## ' '{printf "  %-10s %s\n", $$1, $$2}'

setup: ## Fetch the Backend and install the development dependencies
	git submodule update --init backend
	npm ci

up: ## Start the Backend and wait until it is ready
	@npx tsx tools/cli.ts check-cpu-pinning
	docker compose up --build --detach --wait

down: ## Stop the Backend and keep its data
	docker compose down

restore: ## Put the Backend's database back to the Dataset
	@$(DATASET) restore

snapshot: ## Generate the Dataset again and save it
	@$(DATASET) save

smoke: restore ## Check that the tests and the Backend work, in about a minute. Longer with DURATION=6m
	docker compose run --rm k6 run $(if $(DURATION),--env DURATION=$(DURATION)) /src/tests/smoke.ts

# k6 exits with 99 when a threshold failed. The verdict decides the outcome then, as it does
# otherwise. k6 runs as the current user, so that it can write the summary into results/.
load: up restore ## Run the Workload at RATE Journeys/s for DURATION (10m), and judge it against the Targets
	@mkdir -p results
	@dataset=$$($(DATASET) identify) || exit $$?; \
	docker compose run --rm --user "$$(id -u):$$(id -g)" --volume "$(CURDIR)/results:/results" k6 \
		run --env RATE=$(RATE) --env DURATION=$(LOAD_DURATION) --summary-export /results/k6-summary.json /src/tests/load.ts; \
	status=$$?; if [ $$status -ne 0 ] && [ $$status -ne 99 ]; then exit $$status; fi; \
	npx tsx tools/cli.ts record results/k6-summary.json --rate $(RATE) --duration $(LOAD_DURATION) --dataset "$$dataset"

judge: ## Judge saved results again: make judge RESULTS=results/load-....json
	@npx tsx tools/cli.ts judge $(RESULTS)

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

.DEFAULT_GOAL := help
# Runs in the Backend's image, because it uses the Backend's migrations and password hashing.
DATASET := docker compose run --rm --env PYTHONPATH=/app --volume "$(CURDIR)/dataset:/dataset:ro" backend python /dataset/snapshot.py

.PHONY: help setup up down restore snapshot smoke lint format

help: ## Show the available commands
	@grep -E '^[a-z0-9-]+:.*## ' $(MAKEFILE_LIST) | awk -F ':.*## ' '{printf "  %-9s %s\n", $$1, $$2}'

setup: ## Fetch the Backend and install the development dependencies
	git submodule update --init backend
	npm ci

up: ## Start the Backend and wait until it is ready
	docker compose up --build --detach --wait

down: ## Stop the Backend and keep its data
	docker compose down

restore: ## Put the Backend's database back to the Dataset
	@$(DATASET) restore

snapshot: ## Generate the Dataset again and save it
	@$(DATASET) save

smoke: restore ## Check that the tests and the Backend work, in about a minute. Longer with DURATION=6m
	docker compose run --rm k6 run $(if $(DURATION),--env DURATION=$(DURATION)) /src/tests/smoke.ts

lint: ## Check lint rules, formatting and types
	npx eslint .
	npx prettier --check .
	npx tsc

format: ## Fix lint problems and format the code
	npx eslint --fix .
	npx prettier --write .

.DEFAULT_GOAL := help
.PHONY: help setup up down smoke lint format

help: ## Show the available commands
	@grep -E '^[a-z0-9-]+:.*## ' $(MAKEFILE_LIST) | awk -F ':.*## ' '{printf "  %-8s %s\n", $$1, $$2}'

setup: ## Fetch the Backend and install the development dependencies
	git submodule update --init backend
	npm ci

up: ## Start the Backend and wait until it is ready
	docker compose up --build --detach --wait

down: ## Stop the Backend and keep its data
	docker compose down

smoke: ## Check that the tests and the Backend work, in about a minute
	docker compose run --rm k6 run /src/tests/smoke.ts

lint: ## Check lint rules, formatting and types
	npx eslint .
	npx prettier --check .
	npx tsc

format: ## Fix lint problems and format the code
	npx eslint --fix .
	npx prettier --write .

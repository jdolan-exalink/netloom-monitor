.PHONY: test test-go test-web test-worker test-integration build fmt vet up down logs smoke

test: test-go test-web test-worker

test-go:
	go test ./internal/... ./agent/... ./cmd/...

test-web:
	cd web && npm test

test-worker:
	cd workers/attackmap && python3 -m unittest discover -s tests -v

test-integration:
	@test -n "$$TEST_DATABASE_URL" || (echo "TEST_DATABASE_URL is required" && exit 1)
	go test ./tests/... -v

build:
	go build ./...
	cd web && npm run build

fmt:
	gofmt -w cmd internal agent tests

vet:
	go vet ./...

up:
	docker compose up --build -d

down:
	docker compose down

logs:
	docker compose logs -f --tail=100

smoke:
	./scripts/smoke.sh

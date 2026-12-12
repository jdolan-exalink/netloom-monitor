#!/usr/bin/env bash
# HTTP smoke test for a running MonitorLoom core.
# Works against a seeded demo database AND a fresh bootstrap-only deployment
# (no mock data). Identity comes from the environment:
#   CORE_URL, SMOKE_EMAIL, SMOKE_PASSWORD        primary administrator
#   SMOKE_EMAIL2, SMOKE_PASSWORD2                optional second tenant (isolation)
#   SMOKE_MIN_MAPS                               optional, default 1
set -euo pipefail

CORE_URL="${CORE_URL:-http://localhost:8080}"
EMAIL="${SMOKE_EMAIL:-admin@monitorloom.local}"
PASSWORD="${SMOKE_PASSWORD:-monitorloom-dev}"
MIN_MAPS="${SMOKE_MIN_MAPS:-1}"

json() {
  python3 -c "import sys,json; data=json.load(sys.stdin); print($1)"
}

fail() { echo "FAIL: $*" >&2; exit 1; }

echo "== health =="
health="$(curl -fsS "$CORE_URL/healthz")"
[[ "$(echo "$health" | json 'data["status"]')" == "ok" ]] || fail "health: $health"

echo "== login =="
login="$(curl -fsS -X POST "$CORE_URL/api/v1/auth/login" \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}")"
token="$(echo "$login" | json 'data["token"]')"
[[ -n "$token" ]] || fail "missing token"
echo "token: ${#token} chars"

auth=(-H "Authorization: Bearer $token")

echo "== tenant context =="
me="$(curl -fsS "$CORE_URL/api/v1/me" "${auth[@]}")"
echo "$me" | json 'data["tenant"]["name"] + " / " + data["user"]["email"] + " (" + data["user"]["role"] + ")"'

echo "== maps =="
maps="$(curl -fsS "$CORE_URL/api/v1/maps" "${auth[@]}")"
count="$(echo "$maps" | json 'len(data["items"])')"
(( count >= MIN_MAPS )) || fail "expected at least $MIN_MAPS maps, got $count"
echo "maps: $count"
map_id="$(echo "$maps" | json 'data["items"][0]["id"]' 2>/dev/null || true)"

if [[ -z "$map_id" || "$map_id" == "None" ]]; then
  echo "== map view (skipped: no maps yet — run the Dude import in the wizard) =="
else
  echo "== map view =="
  view="$(curl -fsS "$CORE_URL/api/v1/maps/$map_id" "${auth[@]}")"
  elements="$(echo "$view" | json 'len(data["elements"])')"
  links="$(echo "$view" | json 'len(data["links"])')"
  devices="$(echo "$view" | json 'len([e for e in data["elements"] if e["kind"]=="device"])')"
  (( elements >= 1 )) || fail "map has no elements: $elements"
  echo "elements: $elements devices: $devices links: $links"

  echo "== metric sources (no simulated data expected) =="
  metrics="$(curl -fsS "$CORE_URL/api/v1/maps/$map_id" "${auth[@]}")"
  sources="$(echo "$metrics" | json 'sorted({l.get("metrics",{}).get("source","") for l in data["links"] if l.get("metrics")})' || echo "[]")"
  echo "link sources: $sources"
  if [[ "${SMOKE_EXPECT_SIMULATED:-false}" == "true" ]]; then
    echo "$sources" | grep -q "simulated" || fail "expected simulated link source"
  else
    if echo "$sources" | grep -qi "simulat"; then
      fail "mock/simulated source found in a real-data deployment: $sources"
    fi
  fi
fi

echo "== security summary =="
summary="$(curl -fsS "$CORE_URL/api/v1/security/summary" "${auth[@]}")"
echo "$summary" | json '"total_24h=" + str(data["total_24h"]) + " kinds=" + str(data["by_kind"])'

if [[ -n "${SMOKE_EMAIL2:-}" ]]; then
  echo "== cross-tenant isolation =="
  second="$(curl -fsS -X POST "$CORE_URL/api/v1/auth/login" \
    -H 'Content-Type: application/json' \
    -d "{\"email\":\"$SMOKE_EMAIL2\",\"password\":\"$SMOKE_PASSWORD2\"}")"
  second_token="$(echo "$second" | json 'data["token"]')"
  status="$(curl -s -o /dev/null -w '%{http_code}' "$CORE_URL/api/v1/maps/$map_id" \
    -H "Authorization: Bearer $second_token")"
  [[ "$status" == "404" ]] || fail "expected 404 for cross-tenant map, got $status"
  echo "cross-tenant map: $status"
else
  echo "== cross-tenant isolation (skipped: SMOKE_EMAIL2 not set) =="
fi

echo "== websocket ticket =="
ticket="$(curl -fsS -X POST "$CORE_URL/api/v1/ws/ticket" "${auth[@]}" | json 'data["ticket"]')"
[[ -n "$ticket" ]] || fail "missing websocket ticket"
echo "ticket: ${#ticket} chars (single use)"

echo "== rbac: read-only role is denied writes =="
viewer_status="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$CORE_URL/api/v1/users" \
  "${auth[@]}" -H 'Content-Type: application/json' \
  -d '{"email":"smoke-viewer@monitorloom.local","password":"smoke-viewer-pass","role":"viewer","display_name":"Smoke Viewer"}')"
[[ "$viewer_status" == "201" || "$viewer_status" == "409" ]] || fail "create viewer: $viewer_status"
viewer_login="$(curl -fsS -X POST "$CORE_URL/api/v1/auth/login" \
  -H 'Content-Type: application/json' \
  -d '{"email":"smoke-viewer@monitorloom.local","password":"smoke-viewer-pass"}')"
viewer_token="$(echo "$viewer_login" | json 'data["token"]')"
viewer_auth=(-H "Authorization: Bearer $viewer_token")
status="$(curl -s -o /dev/null -w '%{http_code}' "$CORE_URL/api/v1/devices" "${viewer_auth[@]}")"
[[ "$status" == "200" ]] || fail "viewer read must be 200, got $status"
status="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$CORE_URL/api/v1/devices" \
  "${viewer_auth[@]}" -H 'Content-Type: application/json' -d '{"site_id":"20000000-0000-4000-8000-000000000001","name":"nope"}')"
[[ "$status" == "403" ]] || fail "viewer write must be 403, got $status"
status="$(curl -s -o /dev/null -w '%{http_code}' "$CORE_URL/api/v1/users" "${viewer_auth[@]}")"
[[ "$status" == "403" ]] || fail "viewer manage must be 403, got $status"
echo "viewer: read 200, write 403, manage 403"

echo "== credentials are stored sealed =="
cred_name="smoke-snmp-$(date +%s)"
cred="$(curl -fsS -X POST "$CORE_URL/api/v1/credentials" "${auth[@]}" \
  -H 'Content-Type: application/json' \
  -d "{\"name\":\"$cred_name\",\"kind\":\"snmp_community\",\"secret\":\"smoke-secret-value\"}")"
cred_id="$(echo "$cred" | json 'data["id"]')"
[[ -n "$cred_id" ]] || fail "missing credential id"
echo "$cred" | grep -q "smoke-secret-value" && fail "credential response leaks the secret"
echo "$cred" | grep -q "ciphertext" && fail "credential response leaks ciphertext"
creds="$(curl -fsS "$CORE_URL/api/v1/credentials" "${auth[@]}")"
echo "$creds" | grep -q "smoke-secret-value" && fail "credential list leaks the secret"
echo "credential: sealed on create, metadata only on list"

echo "== audit trail =="
audit="$(curl -fsS "$CORE_URL/api/v1/audit-log?limit=50" "${auth[@]}")"
echo "$audit" | grep -q '"authz.denied"' || fail "audit missing authz.denied"
echo "$audit" | grep -q '"credential.created"' || fail "audit missing credential.created"
echo "$audit" | grep -q "smoke-secret-value" && fail "audit leaks a secret"
entries="$(echo "$audit" | json 'len(data["items"])')"
echo "audit entries: $entries (includes authz.denied and credential.created)"
curl -fsS -X DELETE "$CORE_URL/api/v1/credentials/$cred_id" "${auth[@]}" >/dev/null || fail "credential cleanup failed"

echo "SMOKE OK"

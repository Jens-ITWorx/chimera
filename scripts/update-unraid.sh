#!/usr/bin/env bash
set -Eeuo pipefail

SOURCE_DIR="${CHIMERA_SOURCE_DIR:-/mnt/user/appdata/chimera/source}"
SERVICE="${CHIMERA_COMPOSE_SERVICE:-chimera}"
CONTAINER="${CHIMERA_CONTAINER_NAME:-Chimera}"
IMAGE="${CHIMERA_IMAGE:-chimera:local}"
ROLLBACK_IMAGE="${CHIMERA_ROLLBACK_IMAGE:-chimera:rollback}"
HEALTH_TIMEOUT="${CHIMERA_HEALTH_TIMEOUT:-120}"
READY_URL_OVERRIDE="${CHIMERA_READY_URL:-}"
LIVE_URL_OVERRIDE="${CHIMERA_LIVE_URL:-}"
# Tower has little memory headroom: an unbounded full build has frozen it.
# Build one Dockerfile stage at a time and only when enough memory is free.
STAGED_BUILD="${CHIMERA_STAGED_BUILD:-1}"
BUILD_MIN_MEMORY_GB="${CHIMERA_BUILD_MIN_MEMORY_GB:-14}"
BUILD_MEMORY_WAIT="${CHIMERA_BUILD_MEMORY_WAIT:-600}"
DEPLOY_KEY="${CHIMERA_DEPLOY_KEY:-/mnt/user/appdata/chimera/deploy/ssh/chimera_gitea_ed25519}"
DEPLOY_KNOWN_HOSTS="${CHIMERA_DEPLOY_KNOWN_HOSTS:-/mnt/user/appdata/chimera/deploy/ssh/known_hosts}"

# Use the read-only deploy key for origin and the payload repository unless
# the operator already chose a Git SSH command.
if [[ -z "${GIT_SSH_COMMAND:-}" && -f "$DEPLOY_KEY" && -f "$DEPLOY_KNOWN_HOSTS" ]]; then
  export GIT_SSH_COMMAND="ssh -i $DEPLOY_KEY -o IdentitiesOnly=yes -o UserKnownHostsFile=$DEPLOY_KNOWN_HOSTS -o StrictHostKeyChecking=yes"
fi

# The replication target is deliberately a separate Unraid share. An existing
# CHIMERA_REPLICATION_PATH always wins, so other installations keep full control.
if [[ -z "${CHIMERA_REPLICATION_PATH:-}" && -d /mnt/user/Backups ]]; then
  export CHIMERA_REPLICATION_PATH="/mnt/user/Backups/Chimera-Replica"
fi

cd "$SOURCE_DIR"

if [[ -n "$(git status --porcelain)" ]]; then
  echo "Update geweigerd: de Unraid-checkout bevat lokale wijzigingen." >&2
  exit 2
fi

previous_revision="$(git rev-parse HEAD)"
previous_tree="$(git rev-parse 'HEAD^{tree}')"

published_url() {
  local path="$1"
  local override="$2"
  if [[ -n "$override" ]]; then
    printf '%s\n' "$override"
    return 0
  fi
  local binding port
  binding="$(docker compose port "$SERVICE" 6967 2>/dev/null | tail -n 1)"
  port="${binding##*:}"
  if [[ ! "$port" =~ ^[0-9]+$ ]]; then
    echo "Kan de gepubliceerde Chimera-poort niet bepalen uit: $binding" >&2
    return 1
  fi
  printf 'http://127.0.0.1:%s%s\n' "$port" "$path"
}

wait_container_health() {
  local deadline health
  deadline=$((SECONDS + HEALTH_TIMEOUT))
  health="starting"
  while (( SECONDS < deadline )); do
    health="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$CONTAINER" 2>/dev/null || echo missing)"
    [[ "$health" == "healthy" ]] && return 0
    [[ "$health" == "unhealthy" || "$health" == "exited" || "$health" == "dead" || "$health" == "missing" ]] && break
    sleep 2
  done
  echo "Container health eindigde als: $health" >&2
  return 1
}

verify_readiness() {
  local url payload
  url="$(published_url '/health/ready' "$READY_URL_OVERRIDE")" || return 1
  if ! payload="$(curl --fail --silent --show-error --max-time 10 "$url")"; then
    echo "Readiness endpoint faalt: $url" >&2
    return 1
  fi
  if ! grep -q '"status":"ready"' <<<"$payload"; then
    echo "Applicatie is live maar niet ready: $payload" >&2
    return 1
  fi
}

verify_live_provenance() {
  local expected_revision="$1"
  local expected_tree="${2:-}"
  local url payload
  url="$(published_url '/health/live' "$LIVE_URL_OVERRIDE")" || return 1
  if ! payload="$(curl --fail --silent --show-error --max-time 10 "$url")"; then
    echo "Live health endpoint faalt tijdens provenancecontrole: $url" >&2
    return 1
  fi
  if ! grep -q "\"revision\":\"$expected_revision\"" <<<"$payload"; then
    echo "Live buildrevision komt niet overeen met $expected_revision: $payload" >&2
    return 1
  fi
  if [[ -n "$expected_tree" ]] && ! grep -q "\"tree\":\"$expected_tree\"" <<<"$payload"; then
    echo "Live buildtree komt niet overeen met $expected_tree: $payload" >&2
    return 1
  fi
}

had_previous_image=0
previous_image_revision=""
previous_image_tree=""
previous_image_build_date=""
if docker image inspect "$IMAGE" >/dev/null 2>&1; then
  previous_env="$(docker image inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$IMAGE")"
  previous_image_revision="$(sed -n 's/^CHIMERA_SOURCE_REVISION=//p' <<<"$previous_env" | tail -n 1)"
  previous_image_tree="$(sed -n 's/^CHIMERA_SOURCE_TREE=//p' <<<"$previous_env" | tail -n 1)"
  previous_image_build_date="$(sed -n 's/^CHIMERA_BUILD_DATE=//p' <<<"$previous_env" | tail -n 1)"
  if [[ -n "$previous_image_revision" && "$previous_image_revision" != "development" && "$previous_image_revision" != "$previous_revision" ]]; then
    echo "Update geweigerd: checkout $previous_revision en rollback-image $previous_image_revision lopen uiteen." >&2
    exit 8
  fi
  docker image tag "$IMAGE" "$ROLLBACK_IMAGE"
  had_previous_image=1
fi

git fetch --prune origin main
target_revision="$(git rev-parse origin/main)"
git merge --ff-only origin/main

export CHIMERA_BUILD_ID="${target_revision:0:12}"
export CHIMERA_SOURCE_REPOSITORY="${CHIMERA_SOURCE_REPOSITORY:-Jens/chimera}"
export CHIMERA_SOURCE_REVISION="$target_revision"
export CHIMERA_SOURCE_TREE="$(git rev-parse "${target_revision}^{tree}")"
export CHIMERA_BUILD_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

rollback_container() {
  if [[ "$had_previous_image" -ne 1 ]]; then
    echo "Rollback niet beschikbaar: er was geen vorig image." >&2
    return 1
  fi

  echo "Nieuwe release faalde; vorig image wordt teruggezet en geverifieerd." >&2
  docker image tag "$ROLLBACK_IMAGE" "$IMAGE"

  # Compose labels should describe the restored source rather than the failed
  # candidate. Runtime build metadata itself remains baked into the old image.
  export CHIMERA_BUILD_ID="${previous_revision:0:12}"
  export CHIMERA_SOURCE_REVISION="${previous_image_revision:-$previous_revision}"
  export CHIMERA_SOURCE_TREE="${previous_image_tree:-$previous_tree}"
  export CHIMERA_BUILD_DATE="${previous_image_build_date:-}"

  if ! docker compose up -d --force-recreate "$SERVICE"; then
    echo "Rollback-container kon niet opnieuw worden aangemaakt." >&2
    return 1
  fi
  if ! wait_container_health; then
    docker logs --tail 80 "$CONTAINER" >&2 || true
    echo "Rollback-container werd niet healthy." >&2
    return 1
  fi
  if ! verify_readiness; then
    echo "Rollback-container werd niet application-ready." >&2
    return 1
  fi
  if ! verify_live_provenance "${previous_image_revision:-$previous_revision}" "${previous_image_tree:-}"; then
    echo "Rollback-provenance kon niet worden bewezen." >&2
    return 1
  fi
  echo "Rollback naar ${previous_image_revision:-$previous_revision} is healthy en ready." >&2
}

fail_with_rollback() {
  local code="$1"
  if ! rollback_container; then
    echo "CRITICAL: nieuwe deployment én automatische rollback zijn niet bewezen." >&2
    exit 90
  fi
  exit "$code"
}

# Third-party payloads come from the private chimera-payloads repository; the
# image build checks their hashes. The same read-only deploy key needs access
# to that repository.
# Nothing has changed in Docker yet: put the checkout back on the running
# revision, so the next run starts from a consistent checkout and rollback image.
abort_before_switch() {
  local message="$1"
  echo "$message; de bestaande container blijft actief." >&2
  git checkout -q --detach "$previous_revision" || true
  exit 3
}

available_memory_gb() {
  awk '/^MemAvailable:/ { gb = int($2 / 1048576) } END { print gb + 0 }' /proc/meminfo
}

wait_for_build_memory() {
  local deadline available
  deadline=$((SECONDS + BUILD_MEMORY_WAIT))
  while :; do
    available="$(available_memory_gb)"
    if (( available >= BUILD_MIN_MEMORY_GB )); then
      return 0
    fi
    if (( SECONDS >= deadline )); then
      echo "Te weinig vrij geheugen: ${available} GB, minstens ${BUILD_MIN_MEMORY_GB} GB nodig." >&2
      return 1
    fi
    echo "Wacht op vrij geheugen: ${available} GB van ${BUILD_MIN_MEMORY_GB} GB vrij." >&2
    sleep 20
  done
}

# Every named stage except the last one, which Compose builds as the image.
build_stages() {
  awk 'toupper($1) == "FROM" && toupper($(NF - 1)) == "AS" { print $NF }' Dockerfile | sed '$d'
}

if [[ -f scripts/fetch-payloads.sh ]] && ! bash scripts/fetch-payloads.sh; then
  abort_before_switch "Payloads ophalen mislukt"
fi

built_stages=()
if [[ "$STAGED_BUILD" == "1" ]]; then
  for stage in $(build_stages); do
    wait_for_build_memory || abort_before_switch "Build-stage $stage niet gestart"
    echo "Build-stage $stage ($(available_memory_gb) GB vrij)."
    if ! nice -n 10 docker build --target "$stage" --tag "chimera-stage:$stage" .; then
      abort_before_switch "Build-stage $stage mislukt"
    fi
    built_stages+=("$stage")
  done
  wait_for_build_memory || abort_before_switch "Runtime-build niet gestart"
fi

if ! nice -n 10 docker compose build "$SERVICE"; then
  abort_before_switch "Docker-build mislukt"
fi

# The stage tags only kept the layers alive for this build; the build cache stays.
for stage in "${built_stages[@]:-}"; do
  [[ -n "$stage" ]] && docker image rm "chimera-stage:$stage" >/dev/null 2>&1 || true
done

if ! docker compose up -d --force-recreate "$SERVICE"; then
  fail_with_rollback 4
fi

if ! wait_container_health; then
  docker logs --tail 80 "$CONTAINER" >&2 || true
  fail_with_rollback 5
fi

if ! verify_readiness; then
  fail_with_rollback 6
fi

if ! verify_live_provenance "$target_revision" "$CHIMERA_SOURCE_TREE"; then
  fail_with_rollback 7
fi

echo "Chimera gezond, ready en provenance-verified gedeployed."
echo "Vorige revision: $previous_revision"
echo "Huidige revision: $target_revision"
echo "Build: $CHIMERA_BUILD_ID ($CHIMERA_BUILD_DATE)"
echo "Source: $CHIMERA_SOURCE_REPOSITORY @ $CHIMERA_SOURCE_REVISION"
echo "Tree: $CHIMERA_SOURCE_TREE"

#!/usr/bin/env bash
# Prepare a release tree outside the live MagicMirror module.
# Does not stop PM2 and does not activate the release.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=release-common.sh
source "$SCRIPT_DIR/release-common.sh"

unset IR53_TEST_MODE
unset IR53_INJECT_FAILPOINT

REF=""
REPO=""
STAGING_ROOT=""
EXPECTED_REMOTE="https://github.com/homer05/MMM-SynPhotoSlideshow.git"
DRY_RUN=0
DO_FETCH=1
REQUIRE_NODE=22
REQUIRE_OS=""
REQUIRE_ARCH=""
MIN_FREE_MB=2048
TIMEOUT_CI=1800
TIMEOUT_LINT=600
TIMEOUT_TYPECHECK=600
TIMEOUT_TEST=1800
TIMEOUT_BUILD=600
TIMEOUT_NATIVE=120

usage() {
  cat <<'EOF'
usage: prepare-release.sh --ref REF --repo DIR --staging-root DIR
         [--expected-remote URL] [--dry-run] [--no-fetch]
         [--require-node N] [--require-os NAME] [--require-arch NAME]
         [--min-free-mb N]
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ref) REF=${2:-}; shift 2 ;;
    --repo) REPO=${2:-}; shift 2 ;;
    --staging-root) STAGING_ROOT=${2:-}; shift 2 ;;
    --expected-remote) EXPECTED_REMOTE=${2:-}; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --no-fetch) DO_FETCH=0; shift ;;
    --fetch) DO_FETCH=1; shift ;;
    --require-node) REQUIRE_NODE=${2:-}; shift 2 ;;
    --require-os) REQUIRE_OS=${2:-}; shift 2 ;;
    --require-arch) REQUIRE_ARCH=${2:-}; shift 2 ;;
    --min-free-mb) MIN_FREE_MB=${2:-}; shift 2 ;;
    --timeout-ci) TIMEOUT_CI=${2:-}; shift 2 ;;
    --timeout-test) TIMEOUT_TEST=${2:-}; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) ir53_die "unknown argument: $1" ;;
  esac
done

[[ -n "$REF" && -n "$REPO" && -n "$STAGING_ROOT" ]] || ir53_die "ref, repo and staging-root are required"
[[ -d "$REPO" ]] || ir53_die "repo is not a directory"
[[ -d "$STAGING_ROOT" ]] || ir53_die "staging root is not a directory"
ir53_reject_symlink_components "$REPO"
ir53_reject_symlink_components "$STAGING_ROOT"

ACTUAL_REMOTE="$(git -C "$REPO" remote get-url origin)"
ir53_validate_remote "$ACTUAL_REMOTE" "$EXPECTED_REMOTE"

if (( DO_FETCH == 1 )); then
  if (( DRY_RUN == 1 )); then
    ir53_log "dry-run: skip fetch"
  else
    git -C "$REPO" fetch --prune origin
  fi
fi

SHA="$(git -C "$REPO" rev-parse --verify "${REF}^{commit}")"
SHA="$(ir53_full_sha "$SHA")"
TAG=""
if TAG="$(git -C "$REPO" describe --exact-match --tags "$SHA" 2>/dev/null)"; then
  :
else
  TAG=""
fi

OS_NAME="$(uname -s)"
ARCH_NAME="$(uname -m)"
[[ -n "$OS_NAME" && -n "$ARCH_NAME" ]] || ir53_die "could not determine os or architecture"
if [[ -n "$REQUIRE_OS" && "$OS_NAME" != "$REQUIRE_OS" ]]; then
  ir53_die "os $OS_NAME does not match required $REQUIRE_OS"
fi
if [[ -n "$REQUIRE_ARCH" && "$ARCH_NAME" != "$REQUIRE_ARCH" ]]; then
  ir53_die "arch $ARCH_NAME does not match required $REQUIRE_ARCH"
fi
ir53_require_node_major "$REQUIRE_NODE"
ir53_require_free_mb "$STAGING_ROOT" "$MIN_FREE_MB"
NODE_VERSION="$("$(ir53_node)" -v)"

RELEASE_DIR="$STAGING_ROOT/$SHA"
TREE="$RELEASE_DIR/tree"
MANIFEST="$RELEASE_DIR/manifest.json"

if (( DRY_RUN == 1 )); then
  ir53_log "dry-run prepared plan for $SHA"
  printf 'dry-run %s\n' "$SHA"
  exit 0
fi

if [[ -e "$RELEASE_DIR" || -L "$RELEASE_DIR" ]]; then
  ir53_die "staging directory already exists: $RELEASE_DIR"
fi

LOCK_DIR="$STAGING_ROOT/.prepare.lock"
ir53_lock_acquire "$LOCK_DIR"
trap 'ir53_lock_release "$LOCK_DIR"' EXIT

mkdir -p "$TREE"
chmod 700 "$RELEASE_DIR"
IR53_LOG_FILE="$RELEASE_DIR/prepare.log"
touch "$IR53_LOG_FILE"
chmod 600 "$IR53_LOG_FILE"
ir53_log "preparing $SHA from $REF"

git -C "$REPO" archive --format=tar "$SHA" | tar -x -C "$TREE"
if ir53_staging_contaminated "$TREE"; then
  ir53_die "staging archive contains runtime data"
fi

(
  cd "$TREE" || exit 1
  export HUSKY=0
  ir53_run_timeout "$TIMEOUT_CI" npm ci
  ir53_run_timeout "$TIMEOUT_LINT" npm run lint:js
  ir53_run_timeout "$TIMEOUT_LINT" npm run lint:prettier
  ir53_run_timeout "$TIMEOUT_TYPECHECK" npm run typecheck
  ir53_run_timeout "$TIMEOUT_TEST" npm run test:unit
  ir53_run_timeout "$TIMEOUT_BUILD" npm run build
  [[ -f MMM-SynPhotoSlideshow.js && -f node_helper.js ]]
  ir53_run_timeout "$TIMEOUT_NATIVE" "$(ir53_node)" -e "require('sharp')"
)

if ir53_staging_contaminated "$TREE"; then
  ir53_die "staging tree contains runtime data after build"
fi
rm -f "$TREE/junit.xml"
INTEGRITY="$RELEASE_DIR/tree.integrity.json"
"$(ir53_node)" "$SCRIPT_DIR/release-integrity.mjs" "$TREE" >"$INTEGRITY"
chmod 600 "$INTEGRITY"
INTEGRITY_SHA="$("$(ir53_node)" "$SCRIPT_DIR/release-integrity.mjs" --sha256 "$INTEGRITY")"

PLAYBACK_SCHEMA="$(sed -n 's/^export const PLAYBACK_STATE_SCHEMA = \([0-9][0-9]*\).*/\1/p' "$TREE/src/backend/playback/types.ts" | head -n 1)"
CATALOG_SCHEMA="$(sed -n 's/^export const CATALOG_SCHEMA = \([0-9][0-9]*\).*/\1/p' "$TREE/src/backend/playback/types.ts" | head -n 1)"
[[ -n "$PLAYBACK_SCHEMA" && -n "$CATALOG_SCHEMA" ]] || ir53_die "could not read persistence schema"

MANIFEST_BODY=$(cat <<EOF
{
  "schemaVersion": 1,
  "state": "PREPARED",
  "commit": "$SHA",
  "ref": "$(ir53_json_escape "$REF")",
  "tag": "$(ir53_json_escape "$TAG")",
  "remote": "$(ir53_json_escape "$(ir53_normalize_remote "$ACTUAL_REMOTE")")",
  "preparedAt": "$(ir53_utc_now)",
  "node": "$NODE_VERSION",
  "os": "$OS_NAME",
  "arch": "$ARCH_NAME",
  "persistenceSchema": {"playback": $PLAYBACK_SCHEMA, "catalog": $CATALOG_SCHEMA},
  "integritySha256": "$INTEGRITY_SHA",
  "integrityTrust": "sha256 detects modification; it is not a signature",
  "gates": {"npmCi": "pass", "eslint": "pass", "prettier": "pass", "typecheck": "pass", "unitTests": "pass", "build": "pass", "native": "pass"}
}
EOF
)
printf '%s\n' "$MANIFEST_BODY" | ir53_durable atomic-write "$MANIFEST" >/dev/null
grep -q '"state": "PREPARED"' "$MANIFEST"
grep -q "\"commit\": \"$SHA\"" "$MANIFEST"
ir53_log "PREPARED $SHA"
printf '%s\n' "$SHA"

#!/usr/bin/env bash
# IR53 Phase 2 failure-mode tests. No PM2, no live module, no network deploy.
# shellcheck disable=SC2030,SC2031
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=release-common.sh
source "$ROOT/scripts/release-common.sh"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

if command -v cygpath >/dev/null 2>&1; then
  NODE_PATH="$(cygpath -w "$ROOT/node_modules")"
else
  NODE_PATH="$ROOT/node_modules"
fi
export NODE_PATH

fail() {
  printf 'FAIL %s\n' "$1" >&2
  exit 1
}

ok() {
  printf 'PASS %s\n' "$1"
}

not_tested() {
  printf 'NOT TESTED: %s\n' "$1"
}

expect_fail() {
  set +e
  (
    set -euo pipefail
    "$@"
  )
  local status=$?
  set -e
  if [[ "$status" -eq 0 ]]; then
    fail "expected non-zero: $*"
  fi
}

GIT_BIN="$(command -v git)"
BIN="$WORK/bin"
mkdir -p "$BIN"
PM2_FLAG="$WORK/pm2-invoked"
FETCH_FLAG="$WORK/git-fetch"

cat >"$BIN/npm" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == ci && -n "${IR53_SLEEP_CI:-}" ]]; then
  sleep "$IR53_SLEEP_CI"
fi
if [[ "${1:-}" == ci && "${IR53_FAIL:-}" == ci ]]; then
  exit 1
fi
if [[ "${1:-}" == ci ]]; then
  exit 0
fi
if [[ "${1:-}" == run ]]; then
  case "${2:-}" in
    lint:js|lint:prettier|typecheck|test:unit|build) ;;
    *)
      printf 'npm error Missing script: "%s"\n' "${2:-}" >&2
      exit 1
      ;;
  esac
  if [[ "${2:-}" == "${IR53_FAIL:-}" ]]; then
    exit 1
  fi
  if [[ "${2:-}" == build ]]; then
    printf 'built\n' >MMM-SynPhotoSlideshow.js
    printf 'built\n' >node_helper.js
  fi
  exit 0
fi
printf 'npm error Unknown npm invocation\n' >&2
exit 1
EOF

cat >"$BIN/pm2" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" >>"$PM2_FLAG"
exit 0
EOF

cat >"$BIN/git" <<EOF
#!/usr/bin/env bash
for arg in "\$@"; do
  if [[ "\$arg" == fetch ]]; then
    printf 'fetch\n' >>"$FETCH_FLAG"
    exit 99
  fi
done
exec "$GIT_BIN" "\$@"
EOF

cat >"$BIN/node18" <<'EOF'
#!/usr/bin/env bash
if [[ "${1:-}" == -v ]]; then
  printf 'v18.20.0\n'
  exit 0
fi
exit 1
EOF
chmod +x "$BIN/npm" "$BIN/pm2" "$BIN/git" "$BIN/node18"

prepare() {
  rm -f "$PM2_FLAG" "$FETCH_FLAG"
  PATH="$BIN:$PATH" "$ROOT/scripts/prepare-release.sh" "$@"
}

prepare_with() {
  local key=$1
  local value=$2
  shift 2
  case "$key" in
    IR53_NODE) IR53_NODE="$value" prepare "$@" ;;
    IR53_FAIL) IR53_FAIL="$value" prepare "$@" ;;
    IR53_SLEEP_CI) IR53_SLEEP_CI="$value" prepare "$@" ;;
    *) fail "unknown prepare override $key" ;;
  esac
}

init_repo() {
  local repo=$1
  git init -b main "$repo"
  git -C "$repo" remote add origin "https://github.com/homer05/MMM-SynPhotoSlideshow.git"
  mkdir -p "$repo/src/backend/playback"
  printf '%s\n' '{"name":"ir53-fixture","private":true}' >"$repo/package.json"
  printf '%s\n' \
    'export const PLAYBACK_STATE_SCHEMA = 1;' \
    'export const CATALOG_SCHEMA = 1;' \
    >"$repo/src/backend/playback/types.ts"
  git -C "$repo" add package.json src
  GIT_AUTHOR_NAME=ir53 \
    GIT_AUTHOR_EMAIL=ir53@example.invalid \
    GIT_COMMITTER_NAME=ir53 \
    GIT_COMMITTER_EMAIL=ir53@example.invalid \
    git -C "$repo" commit -m "fixture"
  git -C "$repo" checkout -b runtime-bad
  printf '%s\n' 'runtime-marker' >"$repo/.env"
  git -C "$repo" add -f .env
  GIT_AUTHOR_NAME=ir53 \
    GIT_AUTHOR_EMAIL=ir53@example.invalid \
    GIT_COMMITTER_NAME=ir53 \
    GIT_COMMITTER_EMAIL=ir53@example.invalid \
    git -C "$repo" commit -m "runtime"
  git -C "$repo" checkout main
}

REPO="$WORK/repo"
init_repo "$REPO"
SHA="$(git -C "$REPO" rev-parse HEAD)"

grep -q 'unset IR53_TEST_MODE' "$ROOT/scripts/prepare-release.sh"
grep -q 'unset IR53_TEST_MODE' "$ROOT/scripts/deploy-release.sh"
grep -q 'unset IR53_TEST_MODE' "$ROOT/scripts/rollback-release.sh"
if grep -n -- '--accept-schema-reset' \
  "$ROOT/scripts/prepare-release.sh" \
  "$ROOT/scripts/deploy-release.sh" \
  "$ROOT/scripts/rollback-release.sh" \
  "$ROOT/scripts/release-common.sh" \
  "$ROOT/scripts/pm2-mm-guard.sh" \
  "$ROOT/scripts/"*.mjs; then
  fail "schema reset flag is present"
fi
[[ -f "$ROOT/scripts/deploy-release.sh" ]]
[[ -f "$ROOT/scripts/rollback-release.sh" ]]
if grep -n -- '--update-env' "$ROOT/scripts/deploy-release.sh" "$ROOT/scripts/rollback-release.sh"; then
  fail "a release script updates the pm2 environment"
fi
if grep -n -- '--forceExit' \
  "$ROOT/scripts/prepare-release.sh" \
  "$ROOT/scripts/deploy-release.sh" \
  "$ROOT/scripts/rollback-release.sh" \
  "$ROOT/package.json" \
  "$ROOT/jest.config.js" \
  "$ROOT/.github/workflows/pr-checks.yml"; then
  fail "forceExit is a project default"
fi
ok "scope"

stage="$WORK/stage-ok"
mkdir -p "$stage"
unset IR53_FAIL IR53_SLEEP_CI IR53_NODE || true
produced="$(prepare --ref main --repo "$REPO" --staging-root "$stage" --no-fetch --min-free-mb 1)"
[[ "$produced" == "$SHA" ]]
[[ -f "$stage/$SHA/manifest.json" ]]
grep -q '"state": "PREPARED"' "$stage/$SHA/manifest.json"
[[ ! -e "$stage/$SHA/tree/.env" ]]
[[ ! -e "$stage/.prepare.lock" ]]
[[ ! -e "$PM2_FLAG" ]]
[[ ! -e "$FETCH_FLAG" ]]
if grep -q 'runtime-marker' "$stage/$SHA/manifest.json"; then
  fail "manifest contains runtime marker"
fi
expect_fail prepare --ref main --repo "$REPO" --staging-root "$stage" --no-fetch --min-free-mb 1
ok "prepare-success"

dry="$WORK/stage-dry"
mkdir -p "$dry"
dry_out="$(prepare --ref main --repo "$REPO" --staging-root "$dry" --dry-run --min-free-mb 1)"
[[ "$dry_out" == "dry-run $SHA" ]]
[[ -z "$(find "$dry" -mindepth 1 -print -quit)" ]]
[[ ! -e "$PM2_FLAG" ]]
[[ ! -e "$FETCH_FLAG" ]]
ok "dry-run"

fetch_stage="$WORK/stage-fetch"
mkdir -p "$fetch_stage"
expect_fail prepare --ref main --repo "$REPO" --staging-root "$fetch_stage" --fetch --min-free-mb 1
[[ -f "$FETCH_FLAG" ]]
[[ -z "$(find "$fetch_stage" -mindepth 1 -print -quit)" ]]
ok "fetch-not-in-dry-run-and-blocked-when-requested"

mkdir -p "$WORK/stage-ref"
expect_fail prepare --ref missing-ref --repo "$REPO" --staging-root "$WORK/stage-ref" --no-fetch --min-free-mb 1
ok "invalid-ref"

bad="$WORK/repo-bad-remote"
git clone "$REPO" "$bad"
git -C "$bad" remote set-url origin "https://example.invalid/other.git"
mkdir -p "$WORK/stage-remote"
expect_fail prepare --ref main --repo "$bad" --staging-root "$WORK/stage-remote" --no-fetch --min-free-mb 1
ok "bad-remote"

disk="$WORK/stage-disk"
mkdir -p "$disk"
expect_fail prepare --ref main --repo "$REPO" --staging-root "$disk" --no-fetch --min-free-mb 99999999
[[ -z "$(find "$disk" -mindepth 1 -print -quit)" ]]
ok "disk"

node_stage="$WORK/stage-node"
mkdir -p "$node_stage"
expect_fail prepare_with IR53_NODE "$BIN/node18" --ref main --repo "$REPO" --staging-root "$node_stage" --no-fetch --min-free-mb 1
[[ -z "$(find "$node_stage" -mindepth 1 -print -quit)" ]]
ok "node-major"

os_stage="$WORK/stage-os"
mkdir -p "$os_stage"
expect_fail prepare --ref main --repo "$REPO" --staging-root "$os_stage" --no-fetch --min-free-mb 1 --require-os NotARealOs
ok "os"

arch_stage="$WORK/stage-arch"
mkdir -p "$arch_stage"
expect_fail prepare --ref main --repo "$REPO" --staging-root "$arch_stage" --no-fetch --min-free-mb 1 --require-arch not-a-real-arch
ok "arch"

link_target="$WORK/stage-link-target"
mkdir -p "$link_target"
ln -s "$link_target" "$WORK/stage-link"
if [[ -L "$WORK/stage-link" ]]; then
  expect_fail prepare --ref main --repo "$REPO" --staging-root "$WORK/stage-link" --no-fetch --min-free-mb 1
  ok "symlink-staging"
else
  rm -rf "$WORK/stage-link"
  if ir53_path_has_symlink "$link_target"; then
    fail "plain directory reported as symlink"
  fi
  ok "symlink-staging-requires-unix-symlink"
fi

lock_stage="$WORK/stage-lock"
mkdir -p "$lock_stage/.prepare.lock"
printf '%s\n' "$$" >"$lock_stage/.prepare.lock/pid"
expect_fail prepare --ref main --repo "$REPO" --staging-root "$lock_stage" --no-fetch --min-free-mb 1
ok "lock"

ci_stage="$WORK/stage-ci"
mkdir -p "$ci_stage"
expect_fail prepare_with IR53_FAIL ci --ref main --repo "$REPO" --staging-root "$ci_stage" --no-fetch --min-free-mb 1
[[ ! -f "$ci_stage/$SHA/manifest.json" ]]
expect_fail prepare --ref main --repo "$REPO" --staging-root "$ci_stage" --no-fetch --min-free-mb 1
ok "npm-ci-failure-kept"

build_stage="$WORK/stage-build"
mkdir -p "$build_stage"
expect_fail prepare_with IR53_FAIL build --ref main --repo "$REPO" --staging-root "$build_stage" --no-fetch --min-free-mb 1
[[ ! -f "$build_stage/$SHA/manifest.json" ]]
ok "build-failure"

test_stage="$WORK/stage-unit"
mkdir -p "$test_stage"
expect_fail prepare_with IR53_FAIL test:unit --ref main --repo "$REPO" --staging-root "$test_stage" --no-fetch --min-free-mb 1
[[ ! -f "$test_stage/$SHA/manifest.json" ]]
ok "unit-failure"

cont="$WORK/stage-cont"
mkdir -p "$cont"
BAD_SHA="$(git -C "$REPO" rev-parse runtime-bad)"
expect_fail prepare --ref runtime-bad --repo "$REPO" --staging-root "$cont" --no-fetch --min-free-mb 1
[[ ! -f "$cont/$BAD_SHA/manifest.json" ]]
ok "contamination"

timeout_stage="$WORK/stage-timeout"
mkdir -p "$timeout_stage"
expect_fail prepare_with IR53_SLEEP_CI 30 --ref main --repo "$REPO" --staging-root "$timeout_stage" --no-fetch --min-free-mb 1 --timeout-ci 1
[[ ! -f "$timeout_stage/$SHA/manifest.json" ]]
ok "timeout"

mkdir -p "$WORK/lock-live" "$WORK/locks"
ir53_deploy_lock_acquire "$WORK/locks/rename" "$WORK/lock-live"

left="$WORK/left"
right="$WORK/right"
mkdir -p "$left" "$right"
printf 'payload\n' >"$left/item"
ir53_journal_init "$WORK/journal-ok.json"
ir53_rename_journaled "$left/item" "$right/item" op-ok
[[ ! -e "$left/item" && -f "$right/item" ]]
[[ "$(ir53_reconcile_rename op-ok)" == consistent ]]
ok "rename-consistent"

src="$WORK/before-src"
dst="$WORK/before-dst"
mkdir -p "$src" "$dst"
printf 'keep\n' >"$src/item"
set +e
(
  # shellcheck disable=SC2034
  export IR53_TEST_MODE=1
  # shellcheck disable=SC2034
  export IR53_INJECT_FAILPOINT="before-rename"
  ir53_deploy_lock_acquire "$WORK/locks/before" "$WORK/lock-live"
  ir53_journal_init "$WORK/journal-before.json"
  ir53_rename_journaled "$src/item" "$dst/item" op-before
)
before_status=$?
set -e
[[ "$before_status" -ne 0 ]]
[[ -f "$src/item" && ! -e "$dst/item" ]]
ir53_journal_init "$WORK/journal-before.json"
[[ "$(ir53_reconcile_rename op-before)" == pending-intent ]]
ok "abort-before-rename"

src2="$WORK/after-src"
dst2="$WORK/after-dst"
mkdir -p "$src2" "$dst2"
printf 'moved\n' >"$src2/item"
set +e
(
  # shellcheck disable=SC2034
  export IR53_TEST_MODE=1
  # shellcheck disable=SC2034
  export IR53_INJECT_FAILPOINT="after-rename"
  ir53_deploy_lock_acquire "$WORK/locks/after" "$WORK/lock-live"
  ir53_journal_init "$WORK/journal-after.json"
  ir53_rename_journaled "$src2/item" "$dst2/item" op-after
)
after_status=$?
set -e
[[ "$after_status" -ne 0 ]]
[[ ! -e "$src2/item" && -f "$dst2/item" ]]
ir53_journal_init "$WORK/journal-after.json"
[[ "$(ir53_reconcile_rename op-after)" == recovered-done ]]
[[ "$(ir53_journal_last_phase op-after)" == DONE ]]
ok "abort-after-rename"

amb_src="$WORK/amb-src"
amb_dst="$WORK/amb-dst"
mkdir -p "$amb_src" "$amb_dst"
printf 'a\n' >"$amb_src/item"
printf 'b\n' >"$amb_dst/item"
ir53_journal_init "$WORK/journal-amb.json"
ir53_journal_append INTENT rename "$amb_src/item" "$amb_dst/item" op-amb
set +e
amb_out="$(ir53_reconcile_rename op-amb)"
amb_status=$?
set -e
[[ "$amb_status" -eq 2 && "$amb_out" == ambiguous ]]
[[ "$(cat "$amb_dst/item")" == b ]]
ok "ambiguous-both"

none_src="$WORK/none-src"
none_dst="$WORK/none-dst"
mkdir -p "$none_src" "$none_dst"
ir53_journal_init "$WORK/journal-none.json"
ir53_journal_append INTENT rename "$none_src/missing" "$none_dst/missing" op-none
set +e
none_out="$(ir53_reconcile_rename op-none)"
none_status=$?
set -e
[[ "$none_status" -eq 2 && "$none_out" == ambiguous ]]
ok "ambiguous-neither"

foreign="$WORK/foreign"
mkdir -p "$foreign"
printf 'orig\n' >"$foreign/src"
if ln "$foreign/src" "$foreign/holder" 2>/dev/null; then
  foreign_dev="$(stat -c '%d' "$foreign/src")"
  foreign_ino="$(stat -c '%i' "$foreign/src")"
  rm -f "$foreign/src"
  printf 'other\n' >"$foreign/dst"
  ir53_journal_init "$WORK/journal-foreign.json"
  ir53_journal_append INTENT rename "$foreign/src" "$foreign/dst" op-foreign "$foreign_dev" "$foreign_ino"
  set +e
  foreign_out="$(ir53_reconcile_rename op-foreign)"
  foreign_status=$?
  set -e
  [[ "$foreign_status" -eq 2 && "$foreign_out" == ambiguous ]]
  [[ "$(cat "$foreign/dst")" == other ]]
  [[ "$(ir53_journal_last_phase op-foreign)" == INTENT ]]
  ok "foreign-destination-rejected"
else
  not_tested "hardlink identity fixture on $(uname -s)"
fi

fsync_src="$WORK/fsync-src"
fsync_dst="$WORK/fsync-dst"
mkdir -p "$fsync_src" "$fsync_dst"
printf 'fsync-file\n' >"$fsync_src/item"
fsync_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$fsync_src/item")"
set +e
(
  export IR53_TEST_MODE=1
  export IR53_INJECT_FAILPOINT="fsync-file"
  ir53_deploy_lock_acquire "$WORK/locks/fsync-file" "$WORK/lock-live"
  ir53_journal_init "$WORK/journal-fsync-file.json"
  ir53_rename_journaled "$fsync_src/item" "$fsync_dst/item" op-fsync-file
)
fsync_file_status=$?
set -e
[[ "$fsync_file_status" -ne 0 ]]
[[ ! -e "$fsync_src/item" && -f "$fsync_dst/item" ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$fsync_dst/item")" == "$fsync_hash" ]]
ir53_journal_init "$WORK/journal-fsync-file.json"
[[ "$(ir53_journal_last_phase op-fsync-file)" == INTENT ]]
ok "rename-file-fsync-stops-before-done"

dir_src="$WORK/dirsync-src"
dir_dst="$WORK/dirsync-dst"
mkdir -p "$dir_src" "$dir_dst"
printf 'fsync-dir\n' >"$dir_src/item"
dir_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$dir_src/item")"
set +e
(
  export IR53_TEST_MODE=1
  export IR53_INJECT_FAILPOINT="fsync-dir"
  ir53_deploy_lock_acquire "$WORK/locks/fsync-dir" "$WORK/lock-live"
  ir53_journal_init "$WORK/journal-fsync-dir.json"
  ir53_rename_journaled "$dir_src/item" "$dir_dst/item" op-fsync-dir
)
fsync_dir_status=$?
set -e
[[ "$fsync_dir_status" -ne 0 ]]
[[ ! -e "$dir_src/item" && -f "$dir_dst/item" ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$dir_dst/item")" == "$dir_hash" ]]
ir53_journal_init "$WORK/journal-fsync-dir.json"
[[ "$(ir53_journal_last_phase op-fsync-dir)" == INTENT ]]
ok "rename-directory-fsync-stops-before-done"

late_src="$WORK/late-src"
late_dst="$WORK/late-dst"
mkdir -p "$late_src" "$late_dst"
printf 'late\n' >"$late_src/item"
set +e
(
  export IR53_TEST_MODE=1
  export IR53_INJECT_FAILPOINT="after-dir-fsync"
  ir53_deploy_lock_acquire "$WORK/locks/late" "$WORK/lock-live"
  ir53_journal_init "$WORK/journal-late.json"
  ir53_rename_journaled "$late_src/item" "$late_dst/item" op-late
)
late_status=$?
set -e
[[ "$late_status" -ne 0 ]]
[[ ! -e "$late_src/item" && -f "$late_dst/item" ]]
ir53_journal_init "$WORK/journal-late.json"
[[ "$(ir53_journal_last_phase op-late)" == INTENT ]]
ir53_rename_journaled "$late_src/item" "$late_dst/item" op-late
[[ "$(ir53_journal_last_phase op-late)" == DONE ]]
[[ "$(cat "$late_dst/item")" == late ]]
ok "resume-after-directory-fsync"

ov_src="$WORK/ov-src"
ov_dst="$WORK/ov-dst"
mkdir -p "$ov_src" "$ov_dst"
printf 'source\n' >"$ov_src/item"
printf 'dest\n' >"$ov_dst/item"
ir53_journal_init "$WORK/journal-ov.json"
expect_fail ir53_rename_journaled "$ov_src/item" "$ov_dst/item" op-ov
[[ "$(cat "$ov_src/item")" == source ]]
[[ "$(cat "$ov_dst/item")" == dest ]]
ok "no-overwrite"

x_left="$WORK/x-left"
x_right="$WORK/x-right"
mkdir -p "$x_left" "$x_right"
printf 'x\n' >"$x_left/item"
set +e
(
  # shellcheck disable=SC2317
  ir53_device_id() {
    case "$1" in
      *x-left*) printf '1\n' ;;
      *) printf '2\n' ;;
    esac
  }
  ir53_deploy_lock_acquire "$WORK/locks/cross" "$WORK/lock-live"
  ir53_journal_init "$WORK/journal-x.json"
  ir53_rename_journaled "$x_left/item" "$x_right/item" op-x
)
x_status=$?
set -e
[[ "$x_status" -ne 0 ]]
[[ -f "$x_left/item" && ! -e "$x_right/item" ]]
ok "cross-device"

ln -s "$x_left/item" "$WORK/link-item"
if [[ -L "$WORK/link-item" ]]; then
  ir53_journal_init "$WORK/journal-link.json"
  expect_fail ir53_rename_journaled "$WORK/link-item" "$x_right/linked" op-link
  [[ ! -e "$x_right/linked" ]]
  ok "symlink-rename"
else
  rm -f "$WORK/link-item"
  not_tested "symlink rename on $(uname -s)"
fi

module_root="$WORK/module"
outside="$WORK/outside-data"
mkdir -p "$module_root" "$outside"
printf 'marker\n' >"$outside/marker"
printf 'DATA_DIR=%s\n' "$outside" >"$WORK/pm2.env"
printf 'DATA_DIR=%s\n' "$module_root/from-dotenv" >"$WORK/app.env"
resolved="$(ir53_resolve_data_dir "$module_root" "$WORK/pm2.env" "$WORK/app.env")"
[[ "$resolved" == "$outside" ]]
ir53_runtime_is_external "$resolved" "$module_root"
[[ "$(cat "$outside/marker")" == marker ]]
printf 'IMAGE_CACHE_PATH=img_cache\n' >"$WORK/cache.env"
cache="$(ir53_resolve_cache_dir "$module_root" "$WORK/empty.env" "$WORK/cache.env")"
[[ "$cache" == "$module_root/img_cache" ]]
default_cache="$(ir53_resolve_cache_dir "$module_root" "$WORK/empty.env" "$WORK/empty.env")"
[[ "$default_cache" == "$(dirname "$(dirname "$module_root")")/.image-cache" ]]
expect_fail ir53_effective_env_value NOT_A_KEY "$WORK/pm2.env" "$WORK/app.env"
ok "runtime-paths"

[[ "$(ir53_classify_pid_change sonos 10 10 no)" == unchanged ]]
[[ "$(ir53_classify_pid_change sonos 10 11 no)" == anomaly ]]
set +e
fault="$(ir53_classify_pid_change mm 10 11 yes)"
fault_status=$?
set -e
[[ "$fault_status" -ne 0 && "$fault" == deployment-fault ]]
ok "pid-class"

log="$WORK/mm.log"
printf 'historical success DISPLAYED\n' >"$log"
offset="$(ir53_log_offset "$log")"
printf 'new DISPLAYED\n' >>"$log"
ir53_log_has_new_marker "$log" "$offset" "new DISPLAYED"
if ir53_log_has_new_marker "$log" "$offset" "historical success"; then
  fail "historical log line counted"
fi
printf 'x\n' >"$log"
if ir53_log_has_new_marker "$log" "$offset" "new DISPLAYED"; then
  fail "truncated log counted"
fi
ok "log-cursor"

live="$WORK/live"
state_dir="$WORK/state"
mkdir -p "$live" "$state_dir"
[[ "$(ir53_read_installed_version "$live")" == UNKNOWN ]]
expect_fail ir53_write_identity "$live" "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" dep-1 "$state_dir"
ir53_write_state "$state_dir" HEALTHCHECK_PASSED
expect_fail ir53_write_identity "$live" "not-a-commit" dep-1 "$state_dir"
[[ ! -f "$live/.release-identity.json" ]]
ir53_write_identity "$live" "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" dep-1 "$state_dir"
[[ "$(ir53_read_state "$state_dir")" == IDENTITY_WRITTEN ]]
[[ "$(ir53_read_installed_version "$live")" == aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa ]]
expect_fail ir53_mark_committed "$WORK/state-early" "$live" "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
ir53_mark_committed "$state_dir" "$live" "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
[[ "$(ir53_read_state "$state_dir")" == COMMITTED ]]
ok "identity-order"

guard_live="$WORK/guard-live"
mkdir -p "$guard_live"
printf 'ELECTRON_ENABLE_GPU=1\n' >"$guard_live/.env"
marker="$WORK/no-marker"
decision="$(bash "$ROOT/scripts/pm2-mm-guard.sh" --live "$guard_live" --blocking "$marker")"
[[ "$decision" == allow ]]
printf 'block\n' >"$WORK/block-marker"
set +e
blocked="$(bash "$ROOT/scripts/pm2-mm-guard.sh" --live "$guard_live" --blocking "$WORK/block-marker")"
blocked_status=$?
set -e
[[ "$blocked_status" -ne 0 && "$blocked" == blocked-journal ]]
set +e
missing="$(bash "$ROOT/scripts/pm2-mm-guard.sh" --live "$WORK/missing-live" --blocking "$marker")"
set -e
[[ "$missing" == live-missing ]]
rm "$guard_live/.env"
set +e
noenv="$(bash "$ROOT/scripts/pm2-mm-guard.sh" --live "$guard_live" --blocking "$marker")"
set -e
[[ "$noenv" == env-missing ]]
ok "guard"
printf 'ELECTRON_ENABLE_GPU=1\n' >"$guard_live/.env"
ln -s "$guard_live" "$WORK/guard-link"
if [[ -L "$WORK/guard-link" ]]; then
  set +e
  linked="$(bash "$ROOT/scripts/pm2-mm-guard.sh" --live "$WORK/guard-link" --blocking "$marker")"
  set -e
  [[ "$linked" == live-symlink ]]
  ok "guard-symlink"
else
  rm -rf "$WORK/guard-link"
  ok "guard-symlink-requires-unix-symlink"
fi

health_dir="$WORK/health"
mkdir -p "$health_dir"
cat >"$health_dir/before.json" <<'EOF'
{
  "instanceKey": "inst",
  "sourceFingerprint": "src",
  "schemaVersion": 1,
  "schemaStatus": "ok",
  "cycleId": 3,
  "catalogFingerprint": "cat",
  "displayedCount": 4,
  "unexpectedRepeats": 0,
  "newcomerCount": 2,
  "quarantineKeys": ["q1"],
  "displayedKeys": ["d1"],
  "completedCycles": 2
}
EOF
cp "$health_dir/before.json" "$health_dir/same.json"
node "$ROOT/scripts/evaluate-health.mjs" "$health_dir/before.json" "$health_dir/same.json" >/dev/null
python_or_node_write() {
  node -e "const fs=require('fs'); const b=JSON.parse(fs.readFileSync(process.argv[1],'utf8')); const p=JSON.parse(process.argv[2]); Object.assign(b,p); fs.writeFileSync(process.argv[3], JSON.stringify(b));" "$@"
}
python_or_node_write "$health_dir/before.json" '{"cycleId":4,"completedCycles":3,"displayedCount":0,"newcomerCount":9,"quarantineKeys":[],"displayedKeys":[],"journalWatermark":5,"cycleEvents":[{"seq":5,"cycleId":4,"sourceFingerprint":"src"}]}' "$health_dir/cycle.json"
node "$ROOT/scripts/evaluate-health.mjs" "$health_dir/before.json" "$health_dir/cycle.json" >/dev/null
python_or_node_write "$health_dir/before.json" '{"displayedCount":5,"newcomerCount":1}' "$health_dir/progress.json"
node "$ROOT/scripts/evaluate-health.mjs" "$health_dir/before.json" "$health_dir/progress.json" >/dev/null
python_or_node_write "$health_dir/before.json" '{"newcomerCount":3,"catalogFingerprint":"cat-2"}' "$health_dir/catalog.json"
node "$ROOT/scripts/evaluate-health.mjs" "$health_dir/before.json" "$health_dir/catalog.json" >/dev/null
python_or_node_write "$health_dir/before.json" '{"quarantineKeys":[],"displayedKeys":["d1","q1"]}' "$health_dir/quar-ok.json"
node "$ROOT/scripts/evaluate-health.mjs" "$health_dir/before.json" "$health_dir/quar-ok.json" >/dev/null
python_or_node_write "$health_dir/before.json" '{"newcomerCount":3}' "$health_dir/newcomer.json"
expect_fail node "$ROOT/scripts/evaluate-health.mjs" "$health_dir/before.json" "$health_dir/newcomer.json"
python_or_node_write "$health_dir/before.json" '{"cycleId":2}' "$health_dir/rewind.json"
expect_fail node "$ROOT/scripts/evaluate-health.mjs" "$health_dir/before.json" "$health_dir/rewind.json"
python_or_node_write "$health_dir/before.json" '{"cycleId":5,"completedCycles":4}' "$health_dir/skip.json"
expect_fail node "$ROOT/scripts/evaluate-health.mjs" "$health_dir/before.json" "$health_dir/skip.json"
python_or_node_write "$health_dir/before.json" '{"displayedCount":3}' "$health_dir/loss.json"
expect_fail node "$ROOT/scripts/evaluate-health.mjs" "$health_dir/before.json" "$health_dir/loss.json"
python_or_node_write "$health_dir/before.json" '{"unexpectedRepeats":1}' "$health_dir/repeat.json"
expect_fail node "$ROOT/scripts/evaluate-health.mjs" "$health_dir/before.json" "$health_dir/repeat.json"
python_or_node_write "$health_dir/before.json" '{"quarantineKeys":[],"displayedKeys":["d1"]}' "$health_dir/qdrop.json"
expect_fail node "$ROOT/scripts/evaluate-health.mjs" "$health_dir/before.json" "$health_dir/qdrop.json"
python_or_node_write "$health_dir/before.json" '{"cycleId":4,"completedCycles":1}' "$health_dir/cycles.json"
expect_fail node "$ROOT/scripts/evaluate-health.mjs" "$health_dir/before.json" "$health_dir/cycles.json"
python_or_node_write "$health_dir/before.json" '{"instanceKey":"other"}' "$health_dir/instance.json"
expect_fail node "$ROOT/scripts/evaluate-health.mjs" "$health_dir/before.json" "$health_dir/instance.json"
python_or_node_write "$health_dir/before.json" '{"sourceFingerprint":"other"}' "$health_dir/source.json"
expect_fail node "$ROOT/scripts/evaluate-health.mjs" "$health_dir/before.json" "$health_dir/source.json"
python_or_node_write "$health_dir/before.json" '{"schemaVersion":2}' "$health_dir/schema.json"
expect_fail node "$ROOT/scripts/evaluate-health.mjs" "$health_dir/before.json" "$health_dir/schema.json"
python_or_node_write "$health_dir/before.json" '{"schemaStatus":"incompatible"}' "$health_dir/status.json"
expect_fail node "$ROOT/scripts/evaluate-health.mjs" "$health_dir/before.json" "$health_dir/status.json"
printf '%s\n' '{"instances":[]}' >"$health_dir/empty-before.json"
printf '%s\n' '{"instances":[]}' >"$health_dir/empty-after.json"
set +e
empty_out="$(node "$ROOT/scripts/evaluate-health.mjs" "$health_dir/empty-before.json" "$health_dir/empty-after.json" 2>/dev/null)"
empty_status=$?
set -e
[[ "$empty_status" -ne 0 ]]
printf '%s\n' "$empty_out" | grep -q empty-instances
ok "health-invariants"

data="$WORK/capture-data"
inst="$data/instances/inst_a"
mkdir -p "$inst"
cat >"$inst/playback-state.json" <<'EOF'
{
  "schemaVersion": 1,
  "fingerprint": "cat-snap",
  "sourceFingerprint": "abc123def456",
  "cycleId": 2,
  "journalWatermark": 1,
  "pending": ["ns:1:2"],
  "displayed": ["ns:1:1"],
  "retries": {},
  "quarantined": {},
  "history": ["ns:1:1"],
  "newcomerKeys": ["ns:1:2"],
  "unexpectedRepeats": 0,
  "completedCycles": 1
}
EOF
printf '%s\n' '{"seq":2,"at":1700000000000,"kind":"ack","key":"ns:1:2","token":"t","cycleId":2,"sourceFingerprint":"abc123def456"}' >"$inst/playback-journal.log"
cat >"$inst/catalog.json" <<'EOF'
{"schemaVersion":1,"sourceFingerprint":"abc123def456","fingerprint":"cat-live","entries":[]}
EOF
before_list="$(find "$data" -type f | sort)"
before_mtime="$(stat -c %Y "$inst/playback-state.json")"
before_sha="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$inst/playback-state.json")"
before_journal="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$inst/playback-journal.log")"
capture_out="$(node "$ROOT/scripts/capture-playback-state.mjs" --module-root "$ROOT" --data-dir "$data" --instance-key inst_a)"
after_sha="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$inst/playback-state.json")"
after_journal="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$inst/playback-journal.log")"
after_list="$(find "$data" -type f | sort)"
after_mtime="$(stat -c %Y "$inst/playback-state.json")"
[[ "$before_sha" == "$after_sha" ]]
[[ "$before_journal" == "$after_journal" ]]
[[ "$before_list" == "$after_list" ]]
[[ "$before_mtime" == "$after_mtime" ]]
printf '%s\n' "$capture_out" | grep -q '"displayedCount":2'
printf '%s\n' "$capture_out" | grep -q '"newcomerCount":0'
printf '%s\n' "$capture_out" | grep -q '"journalWatermark":2'
printf '%s\n' "$capture_out" | grep -q '"catalogFingerprint":"cat-live"'
ok "capture-replay"

bad_data="$WORK/capture-bad"
bad_inst="$bad_data/instances/inst_b"
mkdir -p "$bad_inst"
printf '%s\n' '{"schemaVersion":2}' >"$bad_inst/playback-state.json"
bad_mtime="$(stat -c %Y "$bad_inst/playback-state.json")"
bad_out="$(node "$ROOT/scripts/capture-playback-state.mjs" --module-root "$ROOT" --data-dir "$bad_data" --instance-key inst_b)"
[[ "$(stat -c %Y "$bad_inst/playback-state.json")" == "$bad_mtime" ]]
printf '%s\n' "$bad_out" | grep -q '"schemaStatus":"incompatible"'
ok "capture-incompatible"

missing="$WORK/does-not-exist"
missing_out="$(node "$ROOT/scripts/capture-playback-state.mjs" --module-root "$ROOT" --data-dir "$missing" --instance-key missing)"
[[ ! -e "$missing" ]]
printf '%s\n' "$missing_out" | grep -q '"schemaStatus":"missing"'
ok "capture-missing"

stale="$WORK/stale-lock"
mkdir -p "$stale/pid-lock"
printf '%s\n' 999999 >"$stale/pid-lock/pid"
expect_fail ir53_lock_acquire "$stale/pid-lock"
[[ -d "$stale/pid-lock" ]]
[[ "$(cat "$stale/pid-lock/pid")" == 999999 ]]
ok "stale-lock-not-stolen"

mount_canary="$WORK/mount-canary/modules"
mkdir -p "$mount_canary"
printf '1 2 0:1 /home/pi/MagicMirror %s rw - ext4 /dev/sda1 rw\n' "$WORK/mount-canary" >"$WORK/mountinfo"
ir53_mountinfo_binds_production "$mount_canary" "$WORK/mountinfo"
printf '1 2 0:1 /var/lib/other %s rw - ext4 /dev/sda1 rw\n' "$WORK/mount-canary" >"$WORK/mountinfo-other"
if ir53_mountinfo_binds_production "$mount_canary" "$WORK/mountinfo-other"; then
  fail "unrelated mount was treated as production"
fi
ok "bind-mount-parser"
if [[ "$(uname -s)" == Linux ]]; then
  not_tested "creating a Linux bind mount; the parser is tested, mount --bind is not"
else
  not_tested "live Linux mountinfo on $(uname -s)"
fi

bash "$ROOT/scripts/tests/test-linux-lock.sh"
bash "$ROOT/scripts/tests/test-deploy.sh"
ok "deploy-suite"
bash "$ROOT/scripts/tests/test-rollback.sh"
ok "rollback-suite"

printf 'IR53 phase 4 tests passed\n'

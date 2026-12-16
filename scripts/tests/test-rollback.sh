#!/usr/bin/env bash
# IR53 Phase 4 rollback matrix. Isolated directories and synthetic data only.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=release-common.sh
source "$ROOT/scripts/release-common.sh"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

fail() {
  printf 'FAIL %s\n' "$1" >&2
  exit 1
}

ok() {
  printf 'PASS %s\n' "$1"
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

COMMIT="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
ROLLBACK="$ROOT/scripts/rollback-release.sh"

write_playback() {
  local inst=$1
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
  "unexpectedRepeats": 0
}
EOF
  printf '%s\n' '{"seq":2,"at":1700000000000,"kind":"ack","key":"ns:1:2","token":"t","cycleId":2,"sourceFingerprint":"abc123def456"}' >"$inst/playback-journal.log"
  printf '%s\n' '{"schemaVersion":1,"sourceFingerprint":"abc123def456","fingerprint":"cat-live","entries":[{"id":"ns:1:3"}]}' >"$inst/catalog.json"
}

write_pm2() {
  local sandbox=$1
  cat >"$sandbox/pm2" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf '%s %s\n' "$1" "${2:-}" >>"$PM2_LOG"
case "$1" in
  pid)
    case "${2:-}" in
      mm)
        if [[ -f "$PM2_LOG.pid" ]]; then
          tr -d '[:space:]' <"$PM2_LOG.pid"
          printf '\n'
        else
          printf '%s\n' "${PM2_MM_PID:-0}"
        fi
        ;;
      sonos) printf '%s\n' "${PM2_SONOS_PID:-4242}" ;;
      *) exit 1 ;;
    esac
    ;;
  jlist)
    printf '[{"name":"mm","pm2_env":{"pm_exec_path":"%s","env":{"ELECTRON_ENABLE_GPU":"1"}}}]\n' "$PM2_SCRIPT"
    ;;
  describe)
    [[ "${2:-}" == mm ]] || exit 1
    printf 'script=%s\n' "$PM2_SCRIPT"
    printf 'gpu=1\n'
    ;;
  stop)
    [[ "${2:-}" == mm ]] || exit 1
    if [[ "${PM2_KEEP_WRITERS:-}" == 1 ]]; then
      printf '%s\n' "${PM2_MM_PID:-77}" >"$PM2_LOG.pid"
    else
      printf '0\n' >"$PM2_LOG.pid"
    fi
    exit 0
    ;;
  start)
    [[ "${2:-}" == mm ]] || exit 1
    if [[ "${PM2_START_FAIL:-}" == 1 ]]; then
      exit 1
    fi
    printf '%s\n' "${PM2_MM_PID:-4243}" >"$PM2_LOG.pid"
    if [[ "${PM2_NO_DISPLAY:-}" == 1 ]]; then
      exit 0
    fi
    if [[ -n "${PM2_DELAY_DISPLAY:-}" ]]; then
      (
        sleep "$PM2_DELAY_DISPLAY"
        printf 'new [PLAYBACK] Displayed\n' >>"$DISPLAY_LOG"
      ) &
      exit 0
    fi
    printf 'new [PLAYBACK] Displayed\n' >>"$DISPLAY_LOG"
    exit 0
    ;;
  *) exit 1 ;;
esac
EOF
  chmod 755 "$sandbox/pm2"
}

write_proof() {
  local sandbox=$1
  local guard="$ROOT/scripts/pm2-mm-guard.sh"
  local script="$sandbox/opt/pm2-mm.sh"
  mkdir -p "$sandbox/opt"
  printf '%s\n' "$guard" >"$script"
  chmod 644 "$script"
  local gsha ssha
  gsha="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$guard")"
  ssha="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$script")"
  printf 'boot-a\n' >"$sandbox/boot-id"
  printf 'script=%s\nPM2_SECRET=do-not-log\n' "$script" >"$sandbox/resurrect.pm2"
  printf 'GUARD_PATH=%s\nPM2_SCRIPT=%s\nGUARD_SHA256=%s\nWRAPPER_SHA256=%s\nRESURRECT_PATH=%s\n' \
    "$guard" "$script" "$gsha" "$ssha" "$sandbox/resurrect.pm2" >"$sandbox/proof"
}

write_record() {
  local sandbox=$1
  local state=$2
  mkdir -p "$sandbox/tx/state"
  printf '%s\n' "$state" >"$sandbox/tx/state/deployment-state"
  node -e 'const fs=require("fs"); fs.writeFileSync(process.argv[1], JSON.stringify({deploymentId:"dep-1",commit:process.argv[2],transactionId:"txn-rollback-1",previousIdentity:"UNKNOWN"}));' \
    "$sandbox/tx/state/deployment.json" "$COMMIT"
}

layout_committed() {
  local sandbox=$1
  mkdir -p "$sandbox/live/img_cache" "$sandbox/outside" "$sandbox/backups/dep-1/src/backend/playback" "$sandbox/tx/state"
  printf 'old-code\n' >"$sandbox/backups/dep-1/canary.txt"
  printf 'export const PLAYBACK_STATE_SCHEMA = 1\n' >"$sandbox/backups/dep-1/src/backend/playback/types.ts"
  printf 'new-code\n' >"$sandbox/live/keep-me.txt"
  printf 'do-not-delete\n' >"$sandbox/live/notes.txt"
  printf 'cache-marker\n' >"$sandbox/live/img_cache/marker"
  printf 'meta\n' >"$sandbox/live/photo_metadata.json"
  printf 'tmp\n' >"$sandbox/live/photo_metadata.json.tmp"
  printf 'debug\n' >"$sandbox/live/image_display_debug.log"
  printf 'ELECTRON_ENABLE_GPU=1\nDATA_DIR=data\nSLIDESHOW_SPEED=1000\n' >"$sandbox/live/.env"
  printf 'external-marker\n' >"$sandbox/outside/marker"
  write_playback "$sandbox/live/data/instances/inst_a"
  write_pm2 "$sandbox"
  write_proof "$sandbox"
  write_record "$sandbox" COMMITTED
  printf 'old [PLAYBACK] Displayed\n' >"$sandbox/mm.log"
  ir53_chain_run "$sandbox/backups" open \
    "$(ir53_canonical "$sandbox/live")" \
    dep-1 txn-rollback-1 UNKNOWN \
    "$(ir53_canonical "$sandbox/backups/dep-1")"
  ir53_chain_run "$sandbox/backups" commit dep-1 UNKNOWN
}

run_rollback() {
  local sandbox=$1
  shift
  IR53_BOOT_ID_FILE="$sandbox/boot-id" \
    PM2_LOG="$sandbox/pm2.log" \
    DISPLAY_LOG="$sandbox/mm.log" \
    IR53_PM2_BIN="$sandbox/pm2" \
    IR53_TEST_ROOT="$sandbox" \
    IR53_HEALTH_DEADLINE_SECONDS="${IR53_HEALTH_DEADLINE_SECONDS:-8}" \
    PM2_SCRIPT="$sandbox/opt/pm2-mm.sh" \
    bash "$ROLLBACK" \
      --live "$sandbox/live" \
      --backup-root "$sandbox/backups" \
      --state-dir "$sandbox/tx/state" \
      --lock-file "$sandbox/tx/deploy.lock" \
      --deployment-id dep-1 \
      --guard-proof "$sandbox/proof" \
      --log-file "$sandbox/mm.log" \
      --isolated-mock \
      "$@"
}

state_is() {
  [[ "$(tr -d '[:space:]' <"$1/tx/state/deployment-state")" == "$2" ]]
}

IR53_LOCK_MODE="flock"
IR53_LOCK_COPROC_PID=999999
[[ "$IR53_LOCK_COPROC_PID" == 999999 ]]
expect_fail ir53_lock_assert
IR53_LOCK_MODE=""
expect_fail ir53_lock_assert
IR53_LOCK_MODE="unknown"
expect_fail ir53_lock_assert
unset IR53_LOCK_MODE IR53_LOCK_COPROC_PID
ok "lock-loss-detected"
if ! ir53_flock_supported; then
  printf 'NOT TESTED: native Linux flock exclusion on %s\n' "$(uname -s)"
fi

auth="$WORK/auth"
mkdir -p "$auth/live" "$auth/state"
printf 'ELECTRON_ENABLE_GPU=1\n' >"$auth/live/.env"
node -e 'const fs=require("fs"); fs.writeFileSync(process.argv[1], JSON.stringify({deploymentId:"dep-1",transactionId:"txn-auth",previousIdentity:"UNKNOWN"}));' \
  "$auth/state/deployment.json"
printf 'SERVICE_STARTED\n' >"$auth/state/deployment-state"
printf 'dep-1\n' >"$auth/state/blocking"
guard_auth() {
  bash "$ROOT/scripts/pm2-mm-guard.sh" \
    --live "$auth/live" \
    --blocking "$auth/state/blocking" \
    --health-auth "$1" \
    --deployment-id dep-1 \
    --state-dir "$auth/state" || true
}
mutate_auth() {
  node -e 'const fs=require("fs"); const file=process.argv[1]; const auth=JSON.parse(fs.readFileSync(file,"utf8")); const key=process.argv[2]; auth[key]=JSON.parse(process.argv[3]); fs.writeFileSync(file, JSON.stringify(auth));' \
    "$auth/state/health-auth" "$1" "$2"
}
if [[ "$(uname -s)" == Linux ]]; then
  [[ -r /proc/sys/kernel/random/boot_id ]] || fail "mandatory linux boot id is unavailable"
  boot_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 /proc/sys/kernel/random/boot_id)"
  unset IR53_BOOT_ID_FILE
  ir53_publish_pid_stamp "$auth/state"
  ir53_write_health_auth "$auth/state/health-auth" dep-1 txn-auth SERVICE_STARTED "$auth/live" "$auth/state"
  [[ "$(guard_auth "$auth/state/health-auth")" == allow-health ]] || fail "linux boot id did not authorize"
  mutate_auth bootId '"00000000-0000-0000-0000-000000000000"'
  [[ "$(guard_auth "$auth/state/health-auth")" == blocked-journal ]] || fail "previous boot id was accepted"
  printf 'dep-1\n' >"$auth/state/bare-auth"
  [[ "$(guard_auth "$auth/state/bare-auth")" == blocked-journal ]]
  ir53_write_health_auth "$auth/state/health-auth" dep-1 txn-auth SERVICE_STARTED "$auth/live" "$auth/state"
  mutate_auth expiresAt 1
  [[ "$(guard_auth "$auth/state/health-auth")" == blocked-journal ]] || fail "expired auth was accepted"
  ir53_write_health_auth "$auth/state/health-auth" dep-1 txn-auth SERVICE_STARTED "$auth/live" "$auth/state"
  mutate_auth pidStamp '"reused"'
  [[ "$(guard_auth "$auth/state/health-auth")" == blocked-journal ]] || fail "wrong pid stamp was accepted"
  ir53_write_health_auth "$auth/state/health-auth" dep-1 txn-auth SERVICE_STARTED "$auth/live" "$auth/state"
  mutate_auth pid 999999
  [[ "$(guard_auth "$auth/state/health-auth")" == blocked-journal ]] || fail "dead pid was accepted"
  ir53_write_health_auth "$auth/state/health-auth" dep-1 txn-auth SERVICE_STARTED "$auth/live" "$auth/state"
  mutate_auth transactionId '"other-transaction"'
  [[ "$(guard_auth "$auth/state/health-auth")" == blocked-journal ]] || fail "other transaction was accepted"
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 /proc/sys/kernel/random/boot_id)" == "$boot_hash" ]]
  ok "linux-boot-id"
  printf 'NOT TESTED: boot-id file fixture is not the Linux boot id\n'
else
  printf 'boot-a\n' >"$auth/boot-id"
  export IR53_BOOT_ID_FILE="$auth/boot-id"
  ir53_publish_pid_stamp "$auth/state"
  ir53_write_health_auth "$auth/state/health-auth" dep-1 txn-auth SERVICE_STARTED "$auth/live" "$auth/state"
  [[ "$(guard_auth "$auth/state/health-auth")" == allow-health ]] || fail "file fixture did not authorize"
  printf 'boot-b\n' >"$auth/boot-id"
  [[ "$(guard_auth "$auth/state/health-auth")" == blocked-journal ]] || fail "file fixture boot change was accepted"
  printf 'boot-a\n' >"$auth/boot-id"
  mutate_auth pidStamp '"reused"'
  [[ "$(guard_auth "$auth/state/health-auth")" == blocked-journal ]]
  printf 'dep-1\n' >"$auth/state/bare-auth"
  [[ "$(guard_auth "$auth/state/bare-auth")" == blocked-journal ]]
  unset IR53_BOOT_ID_FILE
  ok "boot-id-file-fixture"
  printf 'NOT TESTED: native Linux /proc boot-id on %s\n' "$(uname -s)"
fi

success="$WORK/success"
layout_committed "$success"
printf '%s\n' '{"seq":3,"at":1700000001000,"kind":"ack","key":"ns:1:3","token":"later","cycleId":2,"sourceFingerprint":"abc123def456"}' >>"$success/live/data/instances/inst_a/playback-journal.log"
node -e "const fs=require('fs'); const file=process.argv[1]; const catalog=JSON.parse(fs.readFileSync(file,'utf8')); catalog.entries.push({id:'ns:1:9'}); catalog.fingerprint='cat-refreshed'; fs.writeFileSync(file, JSON.stringify(catalog));" \
  "$success/live/data/instances/inst_a/catalog.json"
node -e "const fs=require('fs'); const file=process.argv[1]; const state=JSON.parse(fs.readFileSync(file,'utf8')); state.newcomerKeys.push('ns:1:9'); state.pending.push('ns:1:9'); fs.writeFileSync(file, JSON.stringify(state));" \
  "$success/live/data/instances/inst_a/playback-state.json"
before_state="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$success/live/data/instances/inst_a/playback-state.json")"
before_journal="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$success/live/data/instances/inst_a/playback-journal.log")"
before_catalog="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$success/live/data/instances/inst_a/catalog.json")"
before_cache="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$success/live/img_cache/marker")"
run_rollback "$success" --previous --confirm >"$success/out" 2>"$success/err"
[[ "$(tr -d '[:space:]' <"$success/out")" == UNKNOWN ]]
state_is "$success" ROLLED_BACK
[[ -f "$success/live/canary.txt" ]]
[[ ! -f "$success/live/notes.txt" && -f "$success/backups/dep-1.failed/notes.txt" ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$success/live/data/instances/inst_a/playback-state.json")" == "$before_state" ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$success/live/data/instances/inst_a/playback-journal.log")" == "$before_journal" ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$success/live/data/instances/inst_a/catalog.json")" == "$before_catalog" ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$success/live/img_cache/marker")" == "$before_cache" ]]
[[ -f "$success/live/photo_metadata.json.tmp" && -f "$success/live/image_display_debug.log" ]]
[[ "$(cat "$success/outside/marker")" == external-marker ]]
grep -q 'pid sonos' "$success/pm2.log"
if grep -q 'stop sonos\|do-not-log' "$success/pm2.log" "$success/out" "$success/err"; then
  fail "sonos or a credential was exposed"
fi
grep -q 'ns:1:1' "$success/live/data/instances/inst_a/playback-state.json"
grep -q 'ns:1:9' "$success/live/data/instances/inst_a/playback-state.json"
grep -q 'ns:1:3' "$success/live/data/instances/inst_a/playback-journal.log"
grep -q 'cat-refreshed' "$success/live/data/instances/inst_a/catalog.json"
[[ ! -e "$success/tx/state/blocking" ]]
grep -q '"commit":"UNKNOWN"' "$success/live/.release-identity.json"
grep -q 'absent-before-deployment' "$success/live/.release-identity.json"
grep -q '"state":"ROLLED_BACK"' "$success/backups/deployment-chain.json"
IR53_JOURNAL="$success/tx/state/rollback-journal.log"
while IFS= read -r op_id; do
  [[ -n "$op_id" ]] || continue
  [[ "$(ir53_journal_last_phase "$op_id")" == DONE ]] || fail "rollback journal $op_id is not DONE"
done < <(sed -n 's/.*"opId":"\([^"]*\)".*/\1/p' "$IR53_JOURNAL" | sort -u)
run_rollback "$success" --previous --confirm >"$success/again"
[[ "$(tr -d '[:space:]' <"$success/again")" == UNKNOWN ]]
[[ -f "$success/live/canary.txt" ]]
ok "rollback-committed"

activated="$WORK/activated"
layout_committed "$activated"
mv "$activated/live/data" "$activated/backups/dep-1/data"
mv "$activated/live/.env" "$activated/backups/dep-1/.env"
mv "$activated/live/img_cache" "$activated/backups/dep-1/img_cache"
printf 'RELEASE_ACTIVATED\n' >"$activated/tx/state/deployment-state"
run_rollback "$activated" --confirm >"$activated/out"
state_is "$activated" ROLLED_BACK
[[ -f "$activated/live/canary.txt" && -f "$activated/live/.env" ]]
[[ -d "$activated/backups/dep-1.failed" ]]
ok "rollback-before-runtime-restore"

partial="$WORK/partial"
layout_committed "$partial"
mv "$partial/live/data" "$partial/backups/dep-1/data"
printf 'RUNTIME_DATA_RESTORED\n' >"$partial/tx/state/deployment-state"
run_rollback "$partial" --confirm >"$partial/out"
[[ -d "$partial/live/data" && -f "$partial/live/.env" ]]
state_is "$partial" ROLLED_BACK
ok "rollback-partial-runtime"

collision="$WORK/collision"
layout_committed "$collision"
printf 'already\n' >"$collision/backups/dep-1/.env"
src_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$collision/live/.env")"
dst_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$collision/backups/dep-1/.env")"
expect_fail run_rollback "$collision" --previous --confirm
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$collision/live/.env")" == "$src_hash" ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$collision/backups/dep-1/.env")" == "$dst_hash" ]]
state_is "$collision" ROLLBACK_BLOCKED
expect_fail run_rollback "$collision" --previous --confirm
state_is "$collision" ROLLBACK_BLOCKED
ok "rollback-collision"

missing="$WORK/missing-backup"
layout_committed "$missing"
rm -rf "$missing/backups/dep-1"
expect_fail run_rollback "$missing" --previous --confirm
[[ -f "$missing/live/keep-me.txt" ]]
ok "missing-backup"

bad="$WORK/bad-schema"
layout_committed "$bad"
printf 'export const PLAYBACK_STATE_SCHEMA = 2\n' >"$bad/backups/dep-1/src/backend/playback/types.ts"
expect_fail run_rollback "$bad" --previous --confirm
[[ -f "$bad/live/keep-me.txt" ]]
state_is "$bad" ROLLBACK_BLOCKED
ok "incompatible-previous-release"

writers="$WORK/writers"
layout_committed "$writers"
writers_run() {
  PM2_KEEP_WRITERS=1 PM2_MM_PID=77 run_rollback "$writers" --previous --confirm
}
expect_fail writers_run
[[ -f "$writers/live/keep-me.txt" ]]
ok "rollback-writers-alive"

nostart="$WORK/nostart"
layout_committed "$nostart"
nostart_run() {
  PM2_START_FAIL=1 run_rollback "$nostart" --previous --confirm
}
expect_fail nostart_run
state_is "$nostart" ROLLBACK_BLOCKED
[[ -f "$nostart/live/canary.txt" ]]
ok "rollback-pm2-start-failed"

healthfail="$WORK/healthfail"
layout_committed "$healthfail"
health_run() {
  PM2_NO_DISPLAY=1 run_rollback "$healthfail" --previous --confirm
}
expect_fail health_run
state_is "$healthfail" ROLLBACK_BLOCKED
[[ -d "$healthfail/backups/dep-1.failed" || -f "$healthfail/live/canary.txt" ]]
ok "rollback-health-failed"

dry="$WORK/dry"
layout_committed "$dry"
dry_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$dry/live/data/instances/inst_a/playback-state.json")"
run_rollback "$dry" --previous --dry-run >"$dry/out"
grep -q 'dry-run rollback dep-1' "$dry/out"
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$dry/live/data/instances/inst_a/playback-state.json")" == "$dry_hash" ]]
[[ ! -e "$dry/pm2.log" ]]
ok "rollback-dry-run"

held="$WORK/held"
layout_committed "$held"
mkdir -p "$held/tx/deploy.lock"
printf '999999\n' >"$held/tx/deploy.lock/pid"
expect_fail run_rollback "$held" --previous --confirm
[[ -f "$held/live/keep-me.txt" ]]
ok "rollback-concurrent-lock"

for state_name in PREFLIGHT_PASSED SERVICE_STOPPED STATE_CAPTURED RELEASE_ACTIVATED \
  RUNTIME_DATA_RESTORED SERVICE_STARTED HEALTHCHECK_PASSED IDENTITY_WRITTEN ROLLBACK_REQUIRED; do
  matrix="$WORK/matrix-$state_name"
  layout_committed "$matrix"
  printf '%s\n' "$state_name" >"$matrix/tx/state/deployment-state"
  run_rollback "$matrix" --confirm >"$matrix/out"
  state_is "$matrix" ROLLED_BACK
  [[ -f "$matrix/live/canary.txt" ]]
  [[ -f "$matrix/live/data/instances/inst_a/playback-journal.log" ]]
  ok "rollback-from-$state_name"
done

parked="$WORK/matrix-BACKUP_CREATED"
layout_committed "$parked"
mv "$parked/live/data" "$parked/backups/dep-1/data"
mv "$parked/live/.env" "$parked/backups/dep-1/.env"
mv "$parked/live/img_cache" "$parked/backups/dep-1/img_cache"
rm -rf "$parked/live"
printf 'BACKUP_CREATED\n' >"$parked/tx/state/deployment-state"
run_rollback "$parked" --confirm >"$parked/out"
state_is "$parked" ROLLED_BACK
[[ -f "$parked/live/canary.txt" && -f "$parked/live/.env" ]]
ok "rollback-from-BACKUP_CREATED"

assert_runtime_boundary() {
  local sandbox=$1
  local message=$2
  local phase=$3
  [[ -f "$sandbox/live/keep-me.txt" ]]
  [[ ! -e "$sandbox/backups/dep-1.failed" ]]
  [[ ! -f "$sandbox/live/.env" && -f "$sandbox/backups/dep-1/.env" ]]
  [[ -f "$sandbox/live/photo_metadata.json" ]]
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$sandbox/backups/dep-1/.env")" == "$4" ]]
  state_is "$sandbox" ROLLBACK_STATE_CAPTURED
  IR53_JOURNAL="$sandbox/tx/state/rollback-journal.log"
  [[ "$(ir53_journal_last_phase "rollback-runtime-.env-dep-1")" == "$phase" ]]
  grep -q 'stop mm' "$sandbox/pm2.log"
  if grep -q 'start mm' "$sandbox/pm2.log"; then
    fail "$message started mm"
  fi
  grep -F -q -- "$message" "$sandbox/err"
}

intent="$WORK/intent"
layout_committed "$intent"
intent_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$intent/live/.env")"
intent_run() {
  IR53_ALLOW_INJECT=1 IR53_TEST_MODE=1 IR53_INJECT_FAILPOINT=intent-write \
    run_rollback "$intent" --previous --confirm
}
expect_fail intent_run >"$intent/out" 2>"$intent/err"
[[ -f "$intent/live/.env" && ! -f "$intent/backups/dep-1/.env" ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$intent/live/.env")" == "$intent_hash" ]]
[[ -f "$intent/live/keep-me.txt" && -f "$intent/live/photo_metadata.json" ]]
state_is "$intent" ROLLBACK_STATE_CAPTURED
grep -F -q 'injected io failure' "$intent/err"
if grep -q 'start mm' "$intent/pm2.log"; then
  fail "intent-write started mm"
fi
ok "rollback-intent-write-failure"

fsync_file="$WORK/fsync-file"
layout_committed "$fsync_file"
fsync_file_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$fsync_file/live/.env")"
fsync_file_run() {
  IR53_ALLOW_INJECT=1 IR53_TEST_MODE=1 IR53_INJECT_FAILPOINT=fsync-file \
    run_rollback "$fsync_file" --previous --confirm
}
expect_fail fsync_file_run >"$fsync_file/out" 2>"$fsync_file/err"
assert_runtime_boundary "$fsync_file" "injected file fsync failure" INTENT "$fsync_file_hash"
ok "rollback-file-fsync-failure"

fsync_case="$WORK/fsync"
layout_committed "$fsync_case"
fsync_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$fsync_case/live/.env")"
fsync_run() {
  IR53_ALLOW_INJECT=1 IR53_TEST_MODE=1 IR53_INJECT_FAILPOINT=fsync-dir \
    run_rollback "$fsync_case" --previous --confirm
}
expect_fail fsync_run >"$fsync_case/out" 2>"$fsync_case/err"
assert_runtime_boundary "$fsync_case" "injected directory fsync failure" INTENT "$fsync_hash"
ok "rollback-directory-fsync-failure"

done_case="$WORK/done-write"
layout_committed "$done_case"
done_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$done_case/live/.env")"
done_run() {
  IR53_ALLOW_INJECT=1 IR53_TEST_MODE=1 IR53_INJECT_FAILPOINT=done-write \
    run_rollback "$done_case" --previous --confirm
}
expect_fail done_run >"$done_case/out" 2>"$done_case/err"
assert_runtime_boundary "$done_case" "injected io failure" INTENT "$done_hash"
ok "rollback-done-write-failure"

assert_killed() {
  local point=$1
  local sandbox="$WORK/kill-$point"
  layout_committed "$sandbox"
  set +e
  IR53_ALLOW_INJECT=1 IR53_TEST_MODE=1 IR53_INJECT_FAILPOINT="$point" \
    run_rollback "$sandbox" --previous --confirm >"$sandbox/out" 2>"$sandbox/err"
  local status=$?
  set -e
  if [[ "$status" -eq 0 ]]; then
    cat "$sandbox/err" >&2
    fail "sigkill $point exited 0"
  fi
  if [[ "$point" == after-terminal ]]; then
    rm -rf "$sandbox/tx/deploy.lock"
    run_rollback "$sandbox" --previous --confirm >"$sandbox/resume.out"
    state_is "$sandbox" ROLLED_BACK
    [[ -f "$sandbox/live/canary.txt" ]]
    [[ ! -e "$sandbox/backups/dep-1" ]]
    ok "rollback-resume-after-terminal"
    return 0
  fi
  [[ -e "$sandbox/tx/deploy.lock" ]]
  if ir53_flock_supported; then
    local playback=""
    playback="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$sandbox/live/data/instances/inst_a/playback-state.json" 2>/dev/null || node "$ROOT/scripts/durable-io.mjs" sha256 "$sandbox/backups/dep-1/data/instances/inst_a/playback-state.json")"
    ir53_run_timeout 180 run_rollback "$sandbox" --previous --confirm >"$sandbox/resume.out" 2>"$sandbox/resume.err" || {
      cat "$sandbox/resume.err" >&2
      fail "rollback sigkill $point did not resume"
    }
    state_is "$sandbox" ROLLED_BACK
    [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$sandbox/live/data/instances/inst_a/playback-state.json")" == "$playback" ]]
    ok "rollback-sigkill-$point"
    return 0
  fi
  set +e
  run_rollback "$sandbox" --previous --confirm >"$sandbox/second.out" 2>"$sandbox/second.err"
  local second=$?
  set -e
  [[ "$second" -ne 0 ]]
  grep -q 'deployment lock held' "$sandbox/second.err"
  ok "rollback-sigkill-$point-mkdir-lock"
}

for point in before-runtime after-runtime before-archive after-archive before-restore after-restore \
  before-auth after-start before-identity after-identity before-terminal after-terminal; do
  assert_killed "$point"
done

# G51D-03: archive DONE + restore DONE with LIVE recreated, lifecycle not yet advanced.
# Constructed without SIGKILL so the case runs on Windows mkdir locks too.
post_restore="$WORK/post-restore-resume"
layout_committed "$post_restore"
live_canon="$(ir53_canonical "$post_restore/live")"
prev_canon="$(ir53_canonical "$post_restore/backups/dep-1")"
failed_canon="$(ir53_canonical "$post_restore/backups/dep-1.failed")"
# Move runtime into previous as a completed rollback would after capture.
for name in data .env img_cache photo_metadata.json photo_metadata.json.tmp image_display_debug.log; do
  if [[ -e "$post_restore/live/$name" || -L "$post_restore/live/$name" ]]; then
    mv "$post_restore/live/$name" "$post_restore/backups/dep-1/$name"
  fi
done
# Seed stop/capture artifacts that exist before tree swaps in a real resume.
printf '0\n' >"$post_restore/tx/state/rollback-log.offset"
node "$ROOT/scripts/capture-playback-state.mjs" \
  --module-root "$ROOT" \
  --data-dir "$post_restore/backups/dep-1/data" >"$post_restore/tx/state/rollback-before.json"
# Archive failed release, then restore previous into LIVE.
mv "$post_restore/live" "$post_restore/backups/dep-1.failed"
mv "$post_restore/backups/dep-1" "$post_restore/live"
mkdir -p "$post_restore/tx/state"
failed_dev="$(stat -c '%d' "$post_restore/backups/dep-1.failed")"
failed_ino="$(stat -c '%i' "$post_restore/backups/dep-1.failed")"
live_dev="$(stat -c '%d' "$post_restore/live")"
live_ino="$(stat -c '%i' "$post_restore/live")"
ir53_journal_init "$post_restore/tx/state/rollback-journal.log"
ir53_journal_append INTENT rename "$live_canon" "$failed_canon" "rollback-archive-dep-1" "$failed_dev" "$failed_ino"
ir53_journal_append DONE rename "$live_canon" "$failed_canon" "rollback-archive-dep-1" "$failed_dev" "$failed_ino"
ir53_journal_append INTENT rename "$prev_canon" "$live_canon" "rollback-restore-dep-1" "$live_dev" "$live_ino"
ir53_journal_append DONE rename "$prev_canon" "$live_canon" "rollback-restore-dep-1" "$live_dev" "$live_ino"
printf 'FAILED_RELEASE_ARCHIVED\n' >"$post_restore/tx/state/deployment-state"
printf 'dep-1\n' | ir53_durable atomic-write "$post_restore/tx/state/blocking" >/dev/null
node -e 'const fs=require("fs"); fs.writeFileSync(process.argv[1], JSON.stringify({deploymentId:"dep-1",commit:process.argv[2],transactionId:"txn-rollback-1",previousIdentity:"UNKNOWN"}));' \
  "$post_restore/tx/state/deployment.json" "$COMMIT"
set +e
run_rollback "$post_restore" --previous --confirm >"$post_restore/resume.out" 2>"$post_restore/resume.err"
post_status=$?
set -e
if [[ "$post_status" -ne 0 ]]; then
  cat "$post_restore/resume.err" >&2
  fail "rollback resume after restore-before-lifecycle failed"
fi
state_is "$post_restore" ROLLED_BACK
[[ -f "$post_restore/live/canary.txt" ]]
[[ -d "$post_restore/backups/dep-1.failed" ]]
[[ ! -e "$post_restore/backups/dep-1" ]]
if grep -q 'ambiguous rename for rollback-archive' "$post_restore/resume.err" "$post_restore/resume.out" 2>/dev/null; then
  fail "archive DONE was revalidated after LIVE restore"
fi
ok "rollback-resume-after-restore-before-lifecycle"

compat_data="$WORK/compat-data"
compat_missing="$WORK/compat-missing"
compat_js="$WORK/compat-js/src/backend/playback"
mkdir -p "$compat_data" "$compat_missing" "$compat_js"
expect_fail node "$ROOT/scripts/rollback-compat.mjs" "$compat_data" "$compat_missing"
printf 'export const PLAYBACK_STATE_SCHEMA = 1\n' >"$compat_js/types.js"
node "$ROOT/scripts/rollback-compat.mjs" "$compat_data" "$WORK/compat-js"
printf 'export const PLAYBACK_STATE_SCHEMA = 2\n' >"$compat_js/types.ts"
expect_fail node "$ROOT/scripts/rollback-compat.mjs" "$compat_data" "$WORK/compat-js"
ok "previous-schema-evidence"

chain="$WORK/chain"
id_b="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
id_c="cccccccccccccccccccccccccccccccccccccccc"
mkdir -p "$chain/live/img_cache" "$chain/tx/state" "$chain/backups/dep-a" "$chain/backups/dep-b" \
  "$chain/backups/dep-c/src/backend/playback" "$chain/outside"
printf 'release-a\n' >"$chain/backups/dep-a/canary.txt"
printf 'release-b\n' >"$chain/backups/dep-c/canary.txt"
printf 'export const PLAYBACK_STATE_SCHEMA = 1\n' >"$chain/backups/dep-c/src/backend/playback/types.ts"
printf 'release-c\n' >"$chain/live/canary.txt"
printf 'keep-c\n' >"$chain/live/keep-me.txt"
printf 'cache-c\n' >"$chain/live/img_cache/marker"
printf 'ELECTRON_ENABLE_GPU=1\n' >"$chain/live/.env"
printf 'external-marker\n' >"$chain/outside/marker"
write_playback "$chain/live/data/instances/inst_a"
printf '%s\n' '{"seq":4,"at":1700000002000,"kind":"ack","key":"ns:1:4","token":"extra","cycleId":2,"sourceFingerprint":"abc123def456"}' >>"$chain/live/data/instances/inst_a/playback-journal.log"
printf '{"deploymentId":"dep-c","commit":"%s","state":"IDENTITY_WRITTEN"}\n' "$id_c" >"$chain/live/.release-identity.json"
write_pm2 "$chain"
write_proof "$chain"
printf 'COMMITTED\n' >"$chain/tx/state/deployment-state"
printf 'old [PLAYBACK] Displayed\n' >"$chain/mm.log"
node -e 'const fs=require("fs"); fs.writeFileSync(process.argv[1], JSON.stringify({deploymentId:"dep-b",commit:process.argv[2],transactionId:"txn-b",previousIdentity:"UNKNOWN"}));' \
  "$chain/tx/state/deployment.json" "$id_b"
ir53_chain_run "$chain/backups" open "$(ir53_canonical "$chain/live")" dep-a txn-a UNKNOWN "$(ir53_canonical "$chain/backups/dep-a")"
ir53_chain_run "$chain/backups" commit dep-a "$COMMIT"
ir53_chain_run "$chain/backups" open "$(ir53_canonical "$chain/live")" dep-b txn-b "$COMMIT" "$(ir53_canonical "$chain/backups/dep-b")"
ir53_chain_run "$chain/backups" commit dep-b "$id_b"
ir53_chain_run "$chain/backups" open "$(ir53_canonical "$chain/live")" dep-c txn-c "$id_b" "$(ir53_canonical "$chain/backups/dep-c")"
ir53_chain_run "$chain/backups" commit dep-c "$id_c"
chain_canary="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$chain/live/canary.txt")"
chain_state="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$chain/live/data/instances/inst_a/playback-state.json")"
chain_journal="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$chain/live/data/instances/inst_a/playback-journal.log")"
expect_fail run_rollback "$chain" --previous --confirm --deployment-id dep-b >"$chain/stale.out" 2>"$chain/stale.err"
grep -q 'stale deployment' "$chain/stale.err"
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$chain/live/canary.txt")" == "$chain_canary" ]]
[[ ! -e "$chain/pm2.log" ]]
[[ ! -e "$chain/backups/dep-b.failed" && ! -e "$chain/backups/dep-c.failed" ]]
ok "stale-deployment-rejected"
node -e 'const fs=require("fs"); const file=process.argv[1]; const chain=JSON.parse(fs.readFileSync(file,"utf8")); chain.entries["dep-c"].identity="dddddddddddddddddddddddddddddddddddddddd"; fs.writeFileSync(file, JSON.stringify(chain));' \
  "$chain/backups/deployment-chain.json"
node -e 'const fs=require("fs"); fs.writeFileSync(process.argv[1], JSON.stringify({deploymentId:"dep-c",commit:process.argv[2],transactionId:"txn-c",previousIdentity:"UNKNOWN"}));' \
  "$chain/tx/state/deployment.json" "$id_c"
expect_fail run_rollback "$chain" --previous --confirm --deployment-id dep-c >"$chain/bad.out" 2>"$chain/bad.err"
grep -q 'identity does not match the chain' "$chain/bad.err"
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$chain/live/canary.txt")" == "$chain_canary" ]]
[[ ! -e "$chain/pm2.log" ]]
ok "manipulated-chain-rejected"
ir53_chain_run "$chain/backups" commit dep-c "$id_c"
run_rollback "$chain" --previous --confirm --deployment-id dep-c >"$chain/out"
[[ "$(cat "$chain/live/canary.txt")" == release-b ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$chain/live/data/instances/inst_a/playback-state.json")" == "$chain_state" ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$chain/live/data/instances/inst_a/playback-journal.log")" == "$chain_journal" ]]
grep -q 'ns:1:4' "$chain/live/data/instances/inst_a/playback-journal.log"
grep -q 'stop mm' "$chain/pm2.log"
ok "rollback-current-to-previous"

holder="$WORK/holder"
layout_committed "$holder"
mkdir -p "$holder/tx"
holder_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$holder/live/keep-me.txt")"
bash -c 'source "$1"; ir53_deploy_lock_acquire "$2" "$3"; printf "HELD\n"; while [[ ! -f "$4" ]]; do sleep 0.1; done' \
  _ "$ROOT/scripts/release-common.sh" "$holder/tx/deploy.lock" "$holder/live" "$holder/go" >"$holder/hold.out" &
holder_pid=$!
held_ok=0
_wait=0
while (( _wait < 50 )); do
  if [[ -f "$holder/hold.out" ]] && grep -q HELD "$holder/hold.out"; then
    held_ok=1
    break
  fi
  sleep 0.1
  _wait=$((_wait + 1))
done
[[ "$held_ok" -eq 1 ]] || fail "lock holder did not start"
expect_fail run_rollback "$holder" --previous --confirm >"$holder/busy.out" 2>"$holder/busy.err"
touch "$holder/go"
wait "$holder_pid"
grep -q 'deployment lock held' "$holder/busy.err"
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$holder/live/keep-me.txt")" == "$holder_hash" ]]
[[ ! -e "$holder/pm2.log" ]]
ok "concurrent-rollback-blocked"

printf 'rollback tests passed\n'

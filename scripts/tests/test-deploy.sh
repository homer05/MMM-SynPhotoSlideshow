#!/usr/bin/env bash
# IR53 Phase 3 deploy failure matrix. Isolated mock only. No mm2 contact.
# shellcheck disable=SC2030,SC2031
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
DEPLOY="$ROOT/scripts/deploy-release.sh"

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
  "unexpectedRepeats": 0,
  "completedCycles": 1
}
EOF
  printf '%s\n' '{"seq":2,"at":1700000000000,"kind":"ack","key":"ns:1:2","token":"t","cycleId":2,"sourceFingerprint":"abc123def456"}' >"$inst/playback-journal.log"
  printf '%s\n' '{"schemaVersion":1,"sourceFingerprint":"abc123def456","fingerprint":"cat-live","entries":[]}' >"$inst/catalog.json"
}

write_release() {
  local staging=$1
  local commit=${2:-$COMMIT}
  local label=${3:-keep}
  local tree="$staging/tree"
  rm -rf "$tree" "$staging/tree.integrity.json" "$staging/manifest.json"
  mkdir -p "$tree/src/backend/playback"
  printf '%s\n' "$label" >"$tree/keep-me.txt"
  printf 'module\n' >"$tree/MMM-SynPhotoSlideshow.js"
  printf 'export const PLAYBACK_STATE_SCHEMA = 1\n' >"$tree/src/backend/playback/types.ts"
  node "$ROOT/scripts/release-integrity.mjs" "$tree" >"$staging/tree.integrity.json"
  local sha
  sha="$(node "$ROOT/scripts/release-integrity.mjs" --sha256 "$staging/tree.integrity.json")"
  cat >"$staging/manifest.json" <<EOF
{
  "state": "PREPARED",
  "commit": "$commit",
  "integritySha256": "$sha",
  "integrityTrust": "sha256 detects modification; it is not a signature"
}
EOF
}

write_guard() {
  local sandbox=$1
  local guard="$ROOT/scripts/pm2-mm-guard.sh"
  local script="$sandbox/opt/pm2-mm.sh"
  local gsha ssha
  mkdir -p "$sandbox/opt"
  printf '%s\n' "$guard" >"$script"
  chmod 644 "$script"
  gsha="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$guard")"
  ssha="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$script")"
  printf 'boot-a\n' >"$sandbox/boot-id"
  printf 'script=%s\nPM2_SECRET=do-not-log\n' "$script" >"$sandbox/resurrect.pm2"
  printf 'GUARD_PATH=%s\nPM2_SCRIPT=%s\nGUARD_SHA256=%s\nWRAPPER_SHA256=%s\nRESURRECT_PATH=%s\n' \
    "$guard" "$script" "$gsha" "$ssha" "$sandbox/resurrect.pm2" >"$sandbox/proof"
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
  chmod +x "$sandbox/pm2"
}

setup_sandbox() {
  local sandbox=$1
  mkdir -p "$sandbox/live/img_cache" "$sandbox/outside" "$sandbox/backups" "$sandbox/tx/state"
  printf 'live-canary\n' >"$sandbox/live/canary.txt"
  printf 'do-not-delete\n' >"$sandbox/live/notes.txt"
  printf 'cache-marker\n' >"$sandbox/live/img_cache/marker"
  printf 'external-marker\n' >"$sandbox/outside/marker"
  printf 'ELECTRON_ENABLE_GPU=1\nDATA_DIR=data\nSLIDESHOW_SPEED=1000\n' >"$sandbox/live/.env"
  write_playback "$sandbox/live/data/instances/inst_a"
  write_release "$sandbox/staging"
  write_guard "$sandbox"
  write_pm2 "$sandbox"
  printf 'old [PLAYBACK] Displayed\n' >"$sandbox/mm.log"
}

deploy_args() {
  local sandbox=$1
  shift
  DEPLOY_CMD=(
    bash "$DEPLOY"
    --live "$sandbox/live"
    --staging "$sandbox/staging"
    --backup-root "$sandbox/backups"
    --state-dir "$sandbox/tx/state"
    --lock-file "$sandbox/tx/deploy.lock"
    --deployment-id dep-1
    --guard-proof "$sandbox/proof"
    --log-file "$sandbox/mm.log"
    --isolated-mock
    --confirm
    "$@"
  )
}

run_deploy() {
  local sandbox=$1
  shift
  deploy_args "$sandbox" "$@"
  PM2_LOG="$sandbox/pm2.log" \
    DISPLAY_LOG="$sandbox/mm.log" \
    IR53_PM2_BIN="$sandbox/pm2" \
    IR53_BOOT_ID_FILE="$sandbox/boot-id" \
    IR53_TEST_ROOT="$sandbox" \
    IR53_HEALTH_DEADLINE_SECONDS="${IR53_HEALTH_DEADLINE_SECONDS:-8}" \
    PM2_SCRIPT="$sandbox/opt/pm2-mm.sh" \
    "${DEPLOY_CMD[@]}"
}

state_is() {
  local sandbox=$1
  local expected=$2
  [[ "$(tr -d '[:space:]' <"$sandbox/tx/state/deployment-state")" == "$expected" ]]
}

if grep -n -E 'rm -rf|rsync|cp -a|cp -R' "$DEPLOY"; then
  fail "deploy copies or recursively deletes"
fi
if grep -n 'ir53_deploy_lock_acquire\|ir53_lock_acquire\|flock' "$ROOT/scripts/pm2-mm-guard.sh"; then
  fail "guard takes the deployment lock"
fi
ok "deploy-scope"

base="$WORK/health-base.json"
cat >"$base" <<'EOF'
{
  "instanceKey": "inst",
  "sourceFingerprint": "src",
  "schemaVersion": 1,
  "schemaStatus": "ok",
  "cycleId": 3,
  "catalogFingerprint": "cat",
  "displayedCount": 2,
  "displayedKeys": ["a", "b"],
  "pendingKeys": ["c"],
  "newcomerKeys": [],
  "quarantineKeys": [],
  "unexpectedRepeats": 0,
  "newcomerCount": 0,
  "completedCycles": 2,
  "journalWatermark": 4
}
EOF
node -e "const fs=require('fs'); const b=JSON.parse(fs.readFileSync(process.argv[1],'utf8')); const p=JSON.parse(process.argv[2]); Object.assign(b,p); fs.writeFileSync(process.argv[3], JSON.stringify(b));" \
  "$base" '{"displayedKeys":["a","c"],"pendingKeys":[]}' "$WORK/lost-ids.json"
lost_out="$(node "$ROOT/scripts/evaluate-health.mjs" "$base" "$WORK/lost-ids.json" 2>&1 || true)"
printf '%s\n' "$lost_out" | grep -q 'displayed-identity'
ok "same-count-lost-photo-id"

node -e "const fs=require('fs'); const b=JSON.parse(fs.readFileSync(process.argv[1],'utf8')); const p=JSON.parse(process.argv[2]); Object.assign(b,p); fs.writeFileSync(process.argv[3], JSON.stringify(b));" \
  "$base" '{"displayedKeys":["a","b","c"],"displayedCount":3,"pendingKeys":[],"journalWatermark":5}' "$WORK/acked.json"
node "$ROOT/scripts/evaluate-health.mjs" "$base" "$WORK/acked.json" >/dev/null
ok "legitimate-ack"

node -e "const fs=require('fs'); const b=JSON.parse(fs.readFileSync(process.argv[1],'utf8')); const p=JSON.parse(process.argv[2]); Object.assign(b,p); fs.writeFileSync(process.argv[3], JSON.stringify(b));" \
  "$base" '{"cycleId":4,"completedCycles":2,"displayedKeys":[],"displayedCount":0,"pendingKeys":["a","b","c"]}' "$WORK/unproven.json"
unproven="$(node "$ROOT/scripts/evaluate-health.mjs" "$base" "$WORK/unproven.json" 2>&1 || true)"
printf '%s\n' "$unproven" | grep -q 'cycle-inconclusive'
ok "cycle-plus-one-without-journal-evidence"

node -e "const fs=require('fs'); const b=JSON.parse(fs.readFileSync(process.argv[1],'utf8')); const p=JSON.parse(process.argv[2]); Object.assign(b,p); fs.writeFileSync(process.argv[3], JSON.stringify(b));" \
  "$base" '{"cycleId":4,"displayedKeys":[],"displayedCount":0,"pendingKeys":["a","b","c"],"newcomerCount":0,"journalWatermark":8,"cycleEvents":[{"seq":8,"cycleId":4,"sourceFingerprint":"src"}]}' "$WORK/proven.json"
node "$ROOT/scripts/evaluate-health.mjs" "$base" "$WORK/proven.json" >/dev/null
ok "legitimate-cycle"

node -e "const fs=require('fs'); const b=JSON.parse(fs.readFileSync(process.argv[1],'utf8')); const p=JSON.parse(process.argv[2]); Object.assign(b,p); fs.writeFileSync(process.argv[3], JSON.stringify(b));" \
  "$base" '{"catalogFingerprint":"cat-next","displayedCount":1,"displayedKeys":["a"],"pendingKeys":[]}' "$WORK/catalog-change.json"
node "$ROOT/scripts/evaluate-health.mjs" "$base" "$WORK/catalog-change.json" >/dev/null
ok "legitimate-catalog-change"

node -e "const fs=require('fs'); const b=JSON.parse(fs.readFileSync(process.argv[1],'utf8')); const p=JSON.parse(process.argv[2]); Object.assign(b,p); fs.writeFileSync(process.argv[3], JSON.stringify(b));" \
  "$base" '{"unexpectedRepeats":1}' "$WORK/repeat.json"
repeat_out="$(node "$ROOT/scripts/evaluate-health.mjs" "$base" "$WORK/repeat.json" 2>&1 || true)"
printf '%s\n' "$repeat_out" | grep -q 'unexpected-repeats'
ok "unexpected-repeat"

hist="$WORK/hist.log"
printf 'old [PLAYBACK] Displayed\n' >"$hist"
hist_offset="$(ir53_log_offset "$hist")"
expect_fail ir53_log_has_new_marker "$hist" "$hist_offset" "[PLAYBACK] Displayed"
printf 'new [PLAYBACK] Displayed\n' >>"$hist"
ir53_log_has_new_marker "$hist" "$hist_offset" "[PLAYBACK] Displayed"
ok "historical-log-ignored"

guard_live="$WORK/guard-live"
mkdir -p "$guard_live"
printf 'ELECTRON_ENABLE_GPU=1\n' >"$guard_live/.env"
guard_block="$WORK/guard-block"
printf 'dep-1\n' >"$guard_block"
set +e
blocked="$(bash "$ROOT/scripts/pm2-mm-guard.sh" --live "$guard_live" --blocking "$guard_block" 2>"$WORK/guard.err")"
blocked_status=$?
set -e
[[ "$blocked_status" -ne 0 ]]
[[ "$blocked" == blocked-journal ]]
printf 'dep-1\n' >"$WORK/health-auth"
bare="$(bash "$ROOT/scripts/pm2-mm-guard.sh" --live "$guard_live" --blocking "$guard_block" --health-auth "$WORK/health-auth" --deployment-id dep-1 || true)"
[[ "$bare" == blocked-journal ]]
mkdir -p "$WORK/guard-state"
printf 'boot-a\n' >"$WORK/guard-boot"
export IR53_BOOT_ID_FILE="$WORK/guard-boot"
node -e 'const fs=require("fs"); fs.writeFileSync(process.argv[1], JSON.stringify({deploymentId:"dep-1",transactionId:"txn-guard",previousIdentity:"UNKNOWN"}));' \
  "$WORK/guard-state/deployment.json"
printf 'SERVICE_STARTED\n' >"$WORK/guard-state/deployment-state"
ir53_publish_pid_stamp "$WORK/guard-state"
ir53_write_health_auth "$WORK/guard-state/health-auth" dep-1 txn-guard SERVICE_STARTED "$guard_live" "$WORK/guard-state"
allowed="$(bash "$ROOT/scripts/pm2-mm-guard.sh" --live "$guard_live" --blocking "$guard_block" --health-auth "$WORK/guard-state/health-auth" --deployment-id dep-1 --state-dir "$WORK/guard-state" || true)"
[[ "$allowed" == allow-health ]] || fail "guard health auth returned $allowed"
other="$(bash "$ROOT/scripts/pm2-mm-guard.sh" --live "$guard_live" --blocking "$guard_block" --health-auth "$WORK/guard-state/health-auth" --deployment-id other --state-dir "$WORK/guard-state" || true)"
[[ "$other" == blocked-journal ]]
unset IR53_BOOT_ID_FILE
ok "guard-health-auth"

fsync_file="$WORK/fsync-target"
printf 'x\n' >"$fsync_file"
expect_fail env IR53_TEST_MODE=1 IR53_INJECT_IO=fsync-file node "$ROOT/scripts/durable-io.mjs" fsync "$fsync_file"
expect_fail env IR53_TEST_MODE=1 IR53_INJECT_IO=fsync-dir node "$ROOT/scripts/durable-io.mjs" fsync "$fsync_file"
if [[ "$(uname -s)" == Linux ]]; then
  node "$ROOT/scripts/durable-io.mjs" fsync "$fsync_file"
  ok "linux-directory-fsync"
else
  set +e
  env IR53_DURABILITY=strict node "$ROOT/scripts/durable-io.mjs" fsync "$fsync_file" >"$WORK/fsync.out" 2>"$WORK/fsync.err"
  fsync_status=$?
  set -e
  if [[ "$fsync_status" -eq 0 ]]; then
    printf 'NOTE directory fsync succeeded on %s; the production rule remains Linux strict mode\n' "$(uname -s)"
    ok "directory-fsync-available-off-linux"
  else
    grep -q "directory fsync failed" "$WORK/fsync.err"
    ok "strict-directory-fsync-fails-off-linux"
  fi
  printf 'NOT TESTED: linux directory fsync success on %s\n' "$(uname -s)"
fi

mkdir -p "$WORK/lock-live" "$WORK/deploy-locks"
ir53_deploy_lock_acquire "$WORK/deploy-locks/lib" "$WORK/lock-live"

intent_src="$WORK/intent-src"
intent_dst="$WORK/intent-dst"
mkdir -p "$intent_src"
printf 'keep\n' >"$intent_src/file"
set +e
(
  export IR53_TEST_MODE=1
  export IR53_INJECT_FAILPOINT=intent-write
  ir53_journal_init "$WORK/intent-journal.log"
  ir53_rename_journaled "$intent_src" "$intent_dst" op-intent
) >"$WORK/intent.out" 2>"$WORK/intent.err"
intent_status=$?
set -e
[[ "$intent_status" -ne 0 ]]
grep -q 'injected io failure' "$WORK/intent.err"
[[ -d "$intent_src" && ! -e "$intent_dst" ]]
ok "intent-write-failure"

done_src="$WORK/done-src"
done_dst="$WORK/done-dst"
mkdir -p "$done_src"
printf 'keep\n' >"$done_src/file"
set +e
(
  set -euo pipefail
  export IR53_TEST_MODE=1
  export IR53_INJECT_FAILPOINT=done-write
  ir53_journal_init "$WORK/done-journal.log"
  ir53_rename_journaled "$done_src" "$done_dst" op-done
) >"$WORK/done.out" 2>"$WORK/done.err"
done_status=$?
set -e
[[ "$done_status" -ne 0 ]]
grep -q 'injected io failure' "$WORK/done.err"
export IR53_JOURNAL="$WORK/done-journal.log"
[[ "$(ir53_journal_last_phase op-done)" == INTENT ]]
unset IR53_TEST_MODE IR53_INJECT_FAILPOINT || true
[[ "$(ir53_reconcile_rename op-done)" == recovered-done ]]
ok "done-write-failure"

link_root="$WORK/links"
mkdir -p "$link_root/inner"
printf 'file\n' >"$link_root/inner/file"
if node -e "const fs=require('fs'); fs.symlinkSync('file', process.argv[1], 'file')" "$link_root/inner/inside-link" 2>/dev/null; then
  node "$ROOT/scripts/release-integrity.mjs" "$link_root" >/dev/null
  node -e "const fs=require('fs'); try { fs.unlinkSync(process.argv[1]); } catch (e) {} fs.symlinkSync(process.argv[2], process.argv[1], 'file')" \
    "$link_root/inner/escape-link" "$WORK/fsync-target"
  expect_fail node "$ROOT/scripts/release-integrity.mjs" "$link_root"
  ok "symlink-integrity"
  else
  printf 'NOT TESTED: real symlink integrity on %s\n' "$(uname -s)"
fi

if ! ir53_flock_supported; then
  printf 'NOT TESTED: native Linux flock exclusion on %s\n' "$(uname -s)"
fi

productive="$WORK/productive"
setup_sandbox "$productive"
set +e
bash "$DEPLOY" \
  --live "$productive/live" \
  --staging "$productive/staging" \
  --backup-root "$productive/backups" \
  --state-dir "$productive/tx/state" \
  --lock-file "$productive/tx/deploy.lock" \
  --deployment-id dep-1 \
  --guard-proof "$productive/proof" \
  --log-file "$productive/mm.log" \
  --isolated-mock >"$productive/noconfirm.out" 2>"$productive/noconfirm.err"
noconfirm_status=$?
set -e
[[ "$noconfirm_status" -ne 0 ]]
grep -q 'deploy requires --confirm' "$productive/noconfirm.err"
ok "deploy-requires-confirm"

expect_fail bash "$DEPLOY" \
  --live "$productive/live" \
  --staging "$productive/staging" \
  --backup-root "$productive/backups" \
  --state-dir "$productive/tx/state" \
  --lock-file "$productive/tx/deploy.lock" \
  --deployment-id dep-1 \
  --guard-proof "$productive/proof" \
  --log-file "$productive/mm.log" \
  --confirm
[[ "$(cat "$productive/live/canary.txt")" == live-canary ]]
[[ ! -e "$productive/tx/state/blocking" ]]
ok "productive-refused-without-rollback"

mkdir -p "$productive/wrong-state" "$productive/staging" "$productive/backups"
set +e
IR53_TEST_ROOT="$productive" bash "$DEPLOY" \
  --live "$productive/live" \
  --staging "$productive/staging" \
  --backup-root "$productive/backups" \
  --state-dir "$productive/wrong-state" \
  --lock-file "$productive/tx/deploy.lock" \
  --deployment-id dep-1 \
  --guard-proof "$productive/proof" \
  --log-file "$productive/mm.log" \
  --confirm \
  --isolated-mock >"$productive/layout.out" 2>"$productive/layout.err"
layout_status=$?
set -e
[[ "$layout_status" -ne 0 ]]
grep -q 'state dir must be' "$productive/layout.err"
ok "transaction-layout-enforced"

expect_fail bash "$DEPLOY" \
  --live /home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow \
  --staging "$productive/staging" \
  --backup-root "$productive/backups" \
  --state-dir "$productive/tx/state" \
  --lock-file "$productive/tx/deploy.lock" \
  --deployment-id dep-1 \
  --guard-proof "$productive/proof" \
  --log-file "$productive/mm.log" \
  --confirm \
  --isolated-mock
[[ ! -e /home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow/.release-identity.json ]]
set +e
bash "$DEPLOY" \
  --live /home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow \
  --staging "$productive/staging" \
  --backup-root "$productive/backups" \
  --state-dir "$productive/tx/state" \
  --lock-file "$productive/tx/deploy.lock" \
  --deployment-id dep-1 \
  --guard-proof "$productive/proof" \
  --log-file "$productive/mm.log" \
  --confirm \
  --isolated-mock >"$productive/prod.out" 2>"$productive/prod.err"
prod_status=$?
set -e
[[ "$prod_status" -ne 0 ]]
grep -q 'isolated mock cannot target the production module' "$productive/prod.err"
ok "production-path-refused"

set +e
bash "$DEPLOY" \
  --live relative/live \
  --staging "$productive/staging" \
  --backup-root "$productive/backups" \
  --state-dir "$productive/tx/state" \
  --lock-file "$productive/tx/deploy.lock" \
  --deployment-id dep-1 \
  --guard-proof "$productive/proof" \
  --log-file "$productive/mm.log" \
  --confirm \
  --isolated-mock >"$productive/rel.out" 2>"$productive/rel.err"
rel_status=$?
set -e
[[ "$rel_status" -ne 0 ]]
grep -q 'path must be absolute' "$productive/rel.err"
ok "relative-path-refused"

outside="$WORK/outside-canary"
mkdir -p "$outside"
printf 'outside-canary\n' >"$outside/marker"
outside_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$outside/marker")"
set +e
IR53_TEST_ROOT="$productive" bash "$DEPLOY" \
  --live "$productive/../outside-canary" \
  --staging "$productive/staging" \
  --backup-root "$productive/backups" \
  --state-dir "$productive/tx/state" \
  --lock-file "$productive/tx/deploy.lock" \
  --deployment-id dep-1 \
  --guard-proof "$productive/proof" \
  --log-file "$productive/mm.log" \
  --confirm \
  --isolated-mock >"$productive/out.out" 2>"$productive/out.err"
out_status=$?
set -e
[[ "$out_status" -ne 0 ]]
grep -q 'must stay inside the test root' "$productive/out.err"
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$outside/marker")" == "$outside_hash" ]]
ok "path-outside-test-root-refused"

set +e
IR53_TEST_ROOT=/home/pi/MagicMirror bash "$DEPLOY" \
  --live "$productive/live" \
  --staging "$productive/staging" \
  --backup-root "$productive/backups" \
  --state-dir "$productive/tx/state" \
  --lock-file "$productive/tx/deploy.lock" \
  --deployment-id dep-1 \
  --guard-proof "$productive/proof" \
  --log-file "$productive/mm.log" \
  --confirm \
  --isolated-mock >"$productive/root.out" 2>"$productive/root.err"
root_status=$?
set -e
[[ "$root_status" -ne 0 ]]
grep -q 'test root cannot be the production module' "$productive/root.err"
[[ "$(cat "$productive/live/canary.txt")" == live-canary ]]
[[ ! -e /home/pi/MagicMirror ]]
ok "production-test-root-refused"

if ir53_path_is_production /tmp/../home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow; then
  set +e
  bash "$DEPLOY" \
    --live /tmp/../home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow \
    --staging "$productive/staging" \
    --backup-root "$productive/backups" \
    --state-dir "$productive/tx/state" \
    --lock-file "$productive/tx/deploy.lock" \
    --deployment-id dep-1 \
    --guard-proof "$productive/proof" \
    --log-file "$productive/mm.log" \
    --confirm \
  --isolated-mock >"$productive/dot.out" 2>"$productive/dot.err"
  dot_status=$?
  set -e
  [[ "$dot_status" -ne 0 ]]
  grep -q 'isolated mock cannot target the production module' "$productive/dot.err"
  ok "production-canonical-refused"
else
  printf 'NOT TESTED: canonical production path on %s\n' "$(uname -s)"
fi

if ln -s "$outside" "$productive/via-outside" 2>/dev/null && [[ -L "$productive/via-outside" ]]; then
  set +e
  IR53_TEST_ROOT="$productive" bash "$DEPLOY" \
    --live "$productive/via-outside" \
    --staging "$productive/staging" \
    --backup-root "$productive/backups" \
    --state-dir "$productive/tx/state" \
    --lock-file "$productive/tx/deploy.lock" \
    --deployment-id dep-1 \
    --guard-proof "$productive/proof" \
    --log-file "$productive/mm.log" \
    --confirm \
  --isolated-mock >"$productive/link.out" 2>"$productive/link.err"
  link_status=$?
  set -e
  [[ "$link_status" -ne 0 ]]
  grep -q 'symlink component refused' "$productive/link.err"
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$outside/marker")" == "$outside_hash" ]]
  ok "symlink-parent-refused"
else
  printf 'NOT TESTED: symlink parent rejection on %s\n' "$(uname -s)"
fi

dry="$WORK/dry"
setup_sandbox "$dry"
dry_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$dry/live/canary.txt")"
run_deploy "$dry" --dry-run >"$dry/out"
grep -q "dry-run $COMMIT" "$dry/out"
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$dry/live/canary.txt")" == "$dry_hash" ]]
[[ ! -e "$dry/pm2.log" ]]
[[ ! -e "$dry/tx/state/deployment-state" ]]
[[ ! -e "$dry/tx/deploy.lock" ]]
ok "dry-run"

missing_guard="$WORK/missing-guard"
setup_sandbox "$missing_guard"
printf 'GUARD_PATH=%s\nPM2_SCRIPT=%s\n' "$missing_guard/absent" "$missing_guard/opt/pm2-mm.sh" >"$missing_guard/proof"
expect_fail run_deploy "$missing_guard"
[[ "$(cat "$missing_guard/live/canary.txt")" == live-canary ]]
[[ ! -d "$missing_guard/backups/dep-1" ]]
ok "guard-missing"

tampered="$WORK/tampered"
setup_sandbox "$tampered"
printf 'changed\n' >"$tampered/staging/tree/keep-me.txt"
expect_fail run_deploy "$tampered"
[[ "$(cat "$tampered/live/canary.txt")" == live-canary ]]
[[ ! -d "$tampered/backups/dep-1" ]]
ok "tampered-release"

writers="$WORK/writers"
setup_sandbox "$writers"
writers_deploy() {
  PM2_KEEP_WRITERS=1 PM2_MM_PID=77 run_deploy "$writers"
}
expect_fail writers_deploy
[[ "$(cat "$writers/live/canary.txt")" == live-canary ]]
state_is "$writers" PREFLIGHT_PASSED
[[ -f "$writers/tx/state/blocking" ]]
ok "writers-still-running"

bad_schema="$WORK/bad-schema"
setup_sandbox "$bad_schema"
printf '%s\n' '{"schemaVersion":2}' >"$bad_schema/live/data/instances/inst_a/playback-state.json"
expect_fail run_deploy "$bad_schema"
[[ "$(cat "$bad_schema/live/canary.txt")" == live-canary ]]
[[ -f "$bad_schema/tx/state/blocking" ]]
ok "incompatible-schema"

overwrite="$WORK/overwrite"
setup_sandbox "$overwrite"
printf 'staged-env\n' >"$overwrite/staging/tree/.env"
node "$ROOT/scripts/release-integrity.mjs" "$overwrite/staging/tree" >"$overwrite/staging/tree.integrity.json"
overwrite_sha="$(node "$ROOT/scripts/release-integrity.mjs" --sha256 "$overwrite/staging/tree.integrity.json")"
cat >"$overwrite/staging/manifest.json" <<EOF
{
  "state": "PREPARED",
  "commit": "$COMMIT",
  "integritySha256": "$overwrite_sha",
  "integrityTrust": "sha256 detects modification; it is not a signature"
}
EOF
overwrite_src="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$overwrite/live/.env")"
overwrite_dst="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$overwrite/staging/tree/.env")"
expect_fail run_deploy "$overwrite"
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$overwrite/backups/dep-1/.env")" == "$overwrite_src" ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$overwrite/live/.env")" == "$overwrite_dst" ]]
[[ -f "$overwrite/backups/dep-1/.env" && -f "$overwrite/live/.env" ]]
state_is "$overwrite" RELEASE_ACTIVATED
ok "runtime-collision-preserves-both"

concurrent="$WORK/concurrent"
setup_sandbox "$concurrent"
mkdir -p "$concurrent/tx/deploy.lock"
printf '999999\n' >"$concurrent/tx/deploy.lock/pid"
expect_fail run_deploy "$concurrent"
[[ "$(cat "$concurrent/live/canary.txt")" == live-canary ]]
[[ "$(cat "$concurrent/tx/deploy.lock/pid")" == 999999 ]]
ok "concurrent-lock"

ambiguous="$WORK/ambiguous"
setup_sandbox "$ambiguous"
mkdir -p "$ambiguous/tx/state" "$ambiguous/backups/dep-1" "$(dirname "$ambiguous/tx/deploy.lock")"
printf 'STATE_CAPTURED\n' >"$ambiguous/tx/state/deployment-state"
expect_fail run_deploy "$ambiguous"
[[ -f "$ambiguous/live/canary.txt" ]]
[[ -d "$ambiguous/backups/dep-1" ]]
ok "ambiguous-backup"

other_id="$WORK/other-id"
setup_sandbox "$other_id"
mkdir -p "$other_id/tx/state"
printf '{"deploymentId":"other","commit":"%s"}\n' "$COMMIT" >"$other_id/tx/state/deployment.json"
printf 'PREFLIGHT_PASSED\n' >"$other_id/tx/state/deployment-state"
expect_fail run_deploy "$other_id"
[[ "$(cat "$other_id/live/canary.txt")" == live-canary ]]
ok "resume-rejects-other-id"

assert_killed() {
  local point=$1
  local sandbox="$WORK/kill-$point"
  setup_sandbox "$sandbox"
  set +e
  IR53_ALLOW_INJECT=1 IR53_TEST_MODE=1 IR53_INJECT_FAILPOINT="$point" \
    run_deploy "$sandbox" >"$sandbox/out" 2>"$sandbox/err"
  local status=$?
  set -e
  if [[ "$status" -eq 0 ]]; then
    cat "$sandbox/err" >&2
    fail "sigkill $point exited 0"
  fi
  [[ -e "$sandbox/tx/deploy.lock" ]]
  check() {
    if ! "$@"; then
      printf 'sigkill %s assertion failed\n' "$point" >&2
      cat "$sandbox/err" >&2 || true
      cat "$sandbox/tx/state/deployment-state" >&2 || true
      fail "sigkill-$point"
    fi
  }
  case "$point" in
    before-marker)
      check test -f "$sandbox/tx/state/deployment.json"
      check test ! -e "$sandbox/tx/state/blocking"
      check test -f "$sandbox/live/canary.txt"
      ;;
    after-marker)
      check test -f "$sandbox/tx/state/blocking"
      check test ! -e "$sandbox/tx/state/deployment-state"
      check test -f "$sandbox/live/canary.txt"
      ;;
    before-stop)
      check state_is "$sandbox" PREFLIGHT_PASSED
      check test -f "$sandbox/live/canary.txt"
      ;;
    after-stop)
      check state_is "$sandbox" PREFLIGHT_PASSED
      check grep -q "stop mm" "$sandbox/pm2.log"
      check test -f "$sandbox/live/canary.txt"
      ;;
    before-backup)
      check state_is "$sandbox" STATE_CAPTURED
      check test -f "$sandbox/live/canary.txt"
      ;;
    after-backup)
      check state_is "$sandbox" STATE_CAPTURED
      check test ! -e "$sandbox/live"
      check test -f "$sandbox/backups/dep-1/canary.txt"
      ;;
    before-activate)
      check state_is "$sandbox" BACKUP_CREATED
      check test -d "$sandbox/staging/tree"
      check test ! -e "$sandbox/live"
      ;;
    after-activate)
      check state_is "$sandbox" BACKUP_CREATED
      check test -f "$sandbox/live/keep-me.txt"
      ;;
    before-restore)
      check state_is "$sandbox" RELEASE_ACTIVATED
      check test -f "$sandbox/backups/dep-1/.env"
      check test ! -e "$sandbox/live/.env"
      ;;
    after-restore)
      check state_is "$sandbox" RELEASE_ACTIVATED
      check grep -q "ELECTRON_ENABLE_GPU=1" "$sandbox/live/.env"
      ;;
    before-start)
      check state_is "$sandbox" RUNTIME_DATA_RESTORED
      check test ! -e "$sandbox/tx/state/health-auth"
      ;;
    after-start)
      check state_is "$sandbox" SERVICE_STARTED
      check test -f "$sandbox/tx/state/health-auth"
      check grep -q "new \[PLAYBACK\] Displayed" "$sandbox/mm.log"
      ;;
    before-identity)
      check state_is "$sandbox" HEALTHCHECK_PASSED
      check test ! -e "$sandbox/live/.release-identity.json"
      ;;
    after-identity)
      check state_is "$sandbox" HEALTHCHECK_PASSED
      check grep -q "$COMMIT" "$sandbox/live/.release-identity.json"
      ;;
    before-commit)
      check state_is "$sandbox" IDENTITY_WRITTEN
      ;;
    after-commit)
      check state_is "$sandbox" COMMITTED
      check test -f "$sandbox/tx/state/blocking"
      ;;
    *) fail "unknown kill point $point" ;;
  esac
  if ir53_flock_supported; then
    local before=""
    if [[ -f "$sandbox/live/data/instances/inst_a/playback-state.json" ]]; then
      before="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$sandbox/live/data/instances/inst_a/playback-state.json")"
    elif [[ -f "$sandbox/backups/dep-1/data/instances/inst_a/playback-state.json" ]]; then
      before="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$sandbox/backups/dep-1/data/instances/inst_a/playback-state.json")"
    fi
    ir53_run_timeout 180 run_deploy "$sandbox" >"$sandbox/resume.out" 2>"$sandbox/resume.err" || {
      cat "$sandbox/resume.err" >&2
      fail "sigkill $point did not resume"
    }
    state_is "$sandbox" COMMITTED
    [[ "$(ir53_chain_show "$sandbox/backups" | tr -d '[:space:]')" == dep-1 ]]
    if [[ -n "$before" ]]; then
      [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$sandbox/live/data/instances/inst_a/playback-state.json")" == "$before" ]]
    fi
    ok "sigkill-$point"
    return 0
  fi
  set +e
  run_deploy "$sandbox" >"$sandbox/second.out" 2>"$sandbox/second.err"
  local second=$?
  set -e
  if [[ "$second" -eq 0 ]]; then
    cat "$sandbox/second.err" >&2
    fail "sigkill $point released the lock"
  fi
  check grep -q "deployment lock held" "$sandbox/second.err"
  ok "sigkill-$point"
}

if ! ir53_flock_supported; then
  printf 'NOT TESTED: resume after SIGKILL with flock on %s\n' "$(uname -s)"
fi
for point in before-marker after-marker before-stop after-stop before-backup after-backup \
  before-activate after-activate before-restore after-restore before-start after-start \
  before-identity after-identity before-commit after-commit; do
  assert_killed "$point"
done

success="$WORK/success"
setup_sandbox "$success"
before_state="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$success/live/data/instances/inst_a/playback-state.json")"
before_cache="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$success/live/img_cache/marker")"
run_deploy "$success" >"$success/out" 2>"$success/err" || {
  cat "$success/err" >&2
  fail "successful-deploy"
}
[[ "$(tr -d '[:space:]' <"$success/out")" == "$COMMIT" ]] || {
  cat "$success/out" >&2
  fail "successful-deploy-output"
}
[[ "$(tr -d '[:space:]' <"$success/out")" == "$COMMIT" ]]
state_is "$success" COMMITTED
[[ -f "$success/live/keep-me.txt" ]]
grep -q 'ELECTRON_ENABLE_GPU=1' "$success/live/.env"
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$success/live/data/instances/inst_a/playback-state.json")" == "$before_state" ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$success/live/img_cache/marker")" == "$before_cache" ]]
[[ ! -e "$success/backups/dep-1/img_cache" ]]
[[ -f "$success/backups/dep-1/notes.txt" ]]
[[ "$(cat "$success/outside/marker")" == external-marker ]]
[[ -d "$success/outside" ]]
grep -q 'stop mm' "$success/pm2.log"
grep -q 'start mm' "$success/pm2.log"
grep -q 'pid sonos' "$success/pm2.log"
if grep -q 'stop sonos\|update-env' "$success/pm2.log"; then
  fail "sonos or update-env was touched"
fi
[[ ! -e "$success/tx/state/blocking" ]]
[[ ! -e "$success/tx/state/health-auth" ]]
grep -q "$COMMIT" "$success/live/.release-identity.json"
[[ "$(ir53_chain_show "$success/backups" | tr -d '[:space:]')" == dep-1 ]]
IR53_JOURNAL="$success/tx/state/deploy-journal.log"
while IFS= read -r op_id; do
  [[ -n "$op_id" ]] || continue
  [[ "$(ir53_journal_last_phase "$op_id")" == DONE ]] || fail "deploy journal $op_id is not DONE"
done < <(sed -n 's/.*"opId":"\([^"]*\)".*/\1/p' "$IR53_JOURNAL" | sort -u)
run_deploy "$success" >"$success/again"
[[ "$(tr -d '[:space:]' <"$success/again")" == "$COMMIT" ]]
[[ -f "$success/backups/dep-1/notes.txt" ]]
[[ -f "$success/live/keep-me.txt" ]]
ok "successful-deploy"

# Gate 5.4 – two consecutive deployments on one canonical transaction root.
ROLLBACK="$ROOT/scripts/rollback-release.sh"
COMMIT_B="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
COMMIT_C="cccccccccccccccccccccccccccccccccccccccc"
COMMIT_D="dddddddddddddddddddddddddddddddddddddddd"
seq="$WORK/sequential"
mkdir -p "$seq/live" "$seq/outside" "$seq/backups" "$seq/tx/state" \
  "$seq/runtime-data/instances/inst_a" "$seq/runtime-cache" "$seq/staging"
DATA_ABS="$(ir53_canonical "$seq/runtime-data")"
CACHE_ABS="$(ir53_canonical "$seq/runtime-cache")"
printf 'release-a\n' >"$seq/live/canary.txt"
printf 'notes-a\n' >"$seq/live/notes.txt"
printf 'meta-a\n' >"$seq/live/photo_metadata.json"
printf 'ELECTRON_ENABLE_GPU=1\nDATA_DIR=%s\nIMAGE_CACHE_PATH=%s\nSLIDESHOW_SPEED=1000\n' \
  "$DATA_ABS" "$CACHE_ABS" >"$seq/live/.env"
printf 'cache-a\n' >"$seq/runtime-cache/marker"
printf 'external-marker\n' >"$seq/outside/marker"
write_playback "$seq/runtime-data/instances/inst_a"
write_guard "$seq"
write_pm2 "$seq"
printf 'old [PLAYBACK] Displayed\n' >"$seq/mm.log"
mkdir -p "$seq/live/src/backend/playback"
printf 'export const PLAYBACK_STATE_SCHEMA = 1\n' >"$seq/live/src/backend/playback/types.ts"

# Synthetic byte-preservation helper only. This does not exercise the real
# PlaybackStateStore / PlaybackEngine ACK lifecycle.
append_synthetic_playback_bytes() {
  local data_root=$1
  local seq_no=$2
  local key=$3
  local cycle=$4
  local inst="$data_root/instances/inst_a"
  local state="$inst/playback-state.json"
  node -e '
const fs=require("fs");
const file=process.argv[1];
const key=process.argv[2];
const seq=Number(process.argv[3]);
const cycle=Number(process.argv[4]);
const state=JSON.parse(fs.readFileSync(file,"utf8"));
state.cycleId=cycle;
state.journalWatermark=seq;
state.displayed=Array.from(new Set([...(state.displayed||[]), key]));
state.pending=(state.pending||[]).filter((item)=>item!==key);
state.history=[...(state.history||[]), key].slice(-20);
// Leave unexpectedRepeats untouched; this is not a genuine ACK path.
fs.writeFileSync(file, JSON.stringify(state, null, 2));
' "$state" "$key" "$seq_no" "$cycle"
  printf '%s\n' "{\"seq\":$seq_no,\"at\":170000000${seq_no}000,\"kind\":\"ack\",\"key\":\"$key\",\"token\":\"t$seq_no\",\"cycleId\":$cycle,\"sourceFingerprint\":\"abc123def456\"}" \
    >>"$inst/playback-journal.log"
}

run_seq_deploy() {
  local dep_id=$1
  shift
  PM2_LOG="$seq/pm2.log" \
    DISPLAY_LOG="$seq/mm.log" \
    IR53_PM2_BIN="$seq/pm2" \
    IR53_BOOT_ID_FILE="$seq/boot-id" \
    IR53_TEST_ROOT="$seq" \
    IR53_HEALTH_DEADLINE_SECONDS="${IR53_HEALTH_DEADLINE_SECONDS:-8}" \
    PM2_SCRIPT="$seq/opt/pm2-mm.sh" \
    bash "$DEPLOY" \
      --live "$seq/live" \
      --staging "$seq/staging" \
      --backup-root "$seq/backups" \
      --state-dir "$seq/tx/state" \
      --lock-file "$seq/tx/deploy.lock" \
      --deployment-id "$dep_id" \
      --guard-proof "$seq/proof" \
      --log-file "$seq/mm.log" \
      --isolated-mock \
      --confirm \
      "$@"
}

run_seq_rollback() {
  local dep_id=$1
  shift
  PM2_LOG="$seq/pm2.log" \
    DISPLAY_LOG="$seq/mm.log" \
    IR53_PM2_BIN="$seq/pm2" \
    IR53_BOOT_ID_FILE="$seq/boot-id" \
    IR53_TEST_ROOT="$seq" \
    IR53_HEALTH_DEADLINE_SECONDS="${IR53_HEALTH_DEADLINE_SECONDS:-8}" \
    PM2_SCRIPT="$seq/opt/pm2-mm.sh" \
    bash "$ROLLBACK" \
      --live "$seq/live" \
      --backup-root "$seq/backups" \
      --state-dir "$seq/tx/state" \
      --lock-file "$seq/tx/deploy.lock" \
      --deployment-id "$dep_id" \
      --guard-proof "$seq/proof" \
      --log-file "$seq/mm.log" \
      --isolated-mock \
      --confirm \
      "$@"
}

read_field() {
  local file=$1
  local field=$2
  sed -n "s/.*\"$field\"[[:space:]]*:[[:space:]]*\"\\([^\"]*\\)\".*/\\1/p" "$file" | head -n 1
}

assert_no_markers() {
  [[ ! -e "$seq/tx/state/blocking" ]] || fail "blocking marker remains"
  [[ ! -e "$seq/tx/state/health-auth" ]] || fail "health authorization remains"
}

assert_env_paths() {
  grep -Fq "DATA_DIR=$DATA_ABS" "$seq/live/.env" || fail "effective DATA_DIR missing from .env"
  grep -Fq "IMAGE_CACHE_PATH=$CACHE_ABS" "$seq/live/.env" || fail "effective IMAGE_CACHE_PATH missing from .env"
  [[ -f "$seq/runtime-cache/marker" ]] || fail "effective cache marker missing"
  [[ -f "$seq/runtime-data/instances/inst_a/playback-state.json" ]] || fail "effective playback state missing"
  [[ ! -e "$seq/live/data" ]] || fail "module-local data/ should not exist with absolute DATA_DIR"
}

# Deploy B
write_release "$seq/staging" "$COMMIT_B" "release-b"
: >"$seq/pm2.log"
PM2_MM_PID=5001 run_seq_deploy dep-b >"$seq/out-b" 2>"$seq/err-b" || {
  cat "$seq/err-b" >&2
  fail "sequential-deploy-b"
}
[[ "$(tr -d '[:space:]' <"$seq/out-b")" == "$COMMIT_B" ]]
state_is "$seq" COMMITTED
grep -q "$COMMIT_B" "$seq/live/.release-identity.json"
assert_no_markers
assert_env_paths
[[ -d "$seq/backups/dep-b" ]]
[[ "$(cat "$seq/live/keep-me.txt")" == release-b ]]
txn_b="$(read_field "$seq/tx/state/deployment.json" transactionId)"
[[ -n "$txn_b" && ${#txn_b} -eq 32 ]]
prev_b="$(read_field "$seq/tx/state/deployment.json" previousIdentity)"
[[ "$prev_b" == UNKNOWN ]]
[[ "$(ir53_chain_show "$seq/backups" | tr -d '[:space:]')" == dep-b ]]
[[ -f "$seq/tx/state/deploy-journal.log" ]]
IR53_JOURNAL="$seq/tx/state/deploy-journal.log"
journal_b_ops="$(sed -n 's/.*"opId":"\([^"]*\)".*/\1/p' "$IR53_JOURNAL" | sort -u | tr '\n' ' ')"
printf '%s\n' "$journal_b_ops" | grep -q "backup-dep-b"
# Idempotent repeat of the same transaction
run_seq_deploy dep-b >"$seq/out-b-again"
[[ "$(tr -d '[:space:]' <"$seq/out-b-again")" == "$COMMIT_B" ]]
state_is "$seq" COMMITTED
[[ "$(read_field "$seq/tx/state/deployment.json" transactionId)" == "$txn_b" ]]

# Synthetic runtime-byte updates only (not PlaybackEngine ACK coverage).
append_synthetic_playback_bytes "$DATA_ABS" 3 "ns:1:3" 2
append_synthetic_playback_bytes "$DATA_ABS" 4 "ns:1:4" 3
after_b_state="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$DATA_ABS/instances/inst_a/playback-state.json")"
after_b_journal="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$DATA_ABS/instances/inst_a/playback-journal.log")"
after_b_cache="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$CACHE_ABS/marker")"
grep -q '"cycleId": 3' "$DATA_ABS/instances/inst_a/playback-state.json"
grep -q 'ns:1:4' "$DATA_ABS/instances/inst_a/playback-journal.log"
grep -q '"unexpectedRepeats": 0' "$DATA_ABS/instances/inst_a/playback-state.json"
ok "sequential-synthetic-playback-byte-preservation"

# Deploy C on the same transaction root
write_release "$seq/staging" "$COMMIT_C" "release-c"
: >"$seq/pm2.log"
PM2_MM_PID=5002 run_seq_deploy dep-c >"$seq/out-c" 2>"$seq/err-c" || {
  cat "$seq/err-c" >&2
  fail "sequential-deploy-c"
}
[[ "$(tr -d '[:space:]' <"$seq/out-c")" == "$COMMIT_C" ]]
state_is "$seq" COMMITTED
grep -q "$COMMIT_C" "$seq/live/.release-identity.json"
assert_no_markers
assert_env_paths
[[ -d "$seq/backups/dep-b" && -d "$seq/backups/dep-c" ]]
[[ -f "$seq/backups/dep-b/canary.txt" || -f "$seq/backups/dep-b/notes.txt" || -f "$seq/backups/dep-b/.env" ]]
[[ "$(cat "$seq/live/keep-me.txt")" == release-c ]]
txn_c="$(read_field "$seq/tx/state/deployment.json" transactionId)"
[[ -n "$txn_c" && "$txn_c" != "$txn_b" && ${#txn_c} -eq 32 ]]
prev_c="$(read_field "$seq/tx/state/deployment.json" previousIdentity)"
[[ "$prev_c" == "$COMMIT_B" ]]
[[ "$(ir53_chain_show "$seq/backups" | tr -d '[:space:]')" == dep-c ]]
# Current journal must belong to dep-c; prior journal must be retained separately.
IR53_JOURNAL="$seq/tx/state/deploy-journal.log"
while IFS= read -r op_id; do
  [[ -n "$op_id" ]] || continue
  case "$op_id" in
    *dep-b*) fail "deploy-c journal still contains dep-b op $op_id" ;;
  esac
  [[ "$(ir53_journal_last_phase "$op_id")" == DONE ]] || fail "deploy-c journal $op_id is not DONE"
done < <(sed -n 's/.*"opId":"\([^"]*\)".*/\1/p' "$IR53_JOURNAL" | sort -u)
[[ -f "$seq/tx/state/deploy-journal.dep-b.log" ]] || fail "prior deploy journal was not retained"
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$DATA_ABS/instances/inst_a/playback-state.json")" == "$after_b_state" ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$DATA_ABS/instances/inst_a/playback-journal.log")" == "$after_b_journal" ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$CACHE_ABS/marker")" == "$after_b_cache" ]]
node "$ROOT/scripts/rollback-compat.mjs" "$DATA_ABS" "$seq/live" >/dev/null

# More synthetic runtime bytes while C is live
append_synthetic_playback_bytes "$DATA_ABS" 5 "ns:1:5" 3
append_synthetic_playback_bytes "$DATA_ABS" 6 "ns:1:6" 4
after_c_state="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$DATA_ABS/instances/inst_a/playback-state.json")"
after_c_journal="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$DATA_ABS/instances/inst_a/playback-journal.log")"
grep -q 'ns:1:6' "$DATA_ABS/instances/inst_a/playback-journal.log"
grep -q '"cycleId": 4' "$DATA_ABS/instances/inst_a/playback-state.json"

# Stale rollback of dep-b must not mutate
live_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$seq/live/keep-me.txt")"
set +e
run_seq_rollback dep-b --previous >"$seq/stale.out" 2>"$seq/stale.err"
stale_status=$?
set -e
[[ "$stale_status" -ne 0 ]] || fail "stale rollback of dep-b unexpectedly succeeded"
grep -Eq 'stale deployment|original deployment id' "$seq/stale.err"
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$seq/live/keep-me.txt")" == "$live_hash" ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$DATA_ABS/instances/inst_a/playback-state.json")" == "$after_c_state" ]]
state_is "$seq" COMMITTED
[[ "$(ir53_chain_show "$seq/backups" | tr -d '[:space:]')" == dep-c ]]

# Rollback C -> B preserves newest playback progress
: >"$seq/pm2.log"
PM2_MM_PID=5003 run_seq_rollback dep-c --previous >"$seq/out-rb" 2>"$seq/err-rb" || {
  cat "$seq/err-rb" >&2
  fail "sequential-rollback-c"
}
state_is "$seq" ROLLED_BACK
[[ "$(cat "$seq/live/keep-me.txt")" == release-b ]]
[[ "$(ir53_read_installed_version "$seq/live")" == "$COMMIT_B" ]]
assert_no_markers
assert_env_paths
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$DATA_ABS/instances/inst_a/playback-state.json")" == "$after_c_state" ]] \
  || fail "playback state changed during code rollback"
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$DATA_ABS/instances/inst_a/playback-journal.log")" == "$after_c_journal" ]] \
  || fail "playback journal changed during code rollback"
grep -q 'ns:1:6' "$DATA_ABS/instances/inst_a/playback-journal.log"
grep -q '"unexpectedRepeats": 0' "$DATA_ABS/instances/inst_a/playback-state.json"
grep -q 'stop mm' "$seq/pm2.log"
grep -q 'start mm' "$seq/pm2.log"
grep -q 'pid sonos' "$seq/pm2.log"
if grep -q 'stop sonos\|update-env' "$seq/pm2.log"; then
  fail "sonos or update-env was touched during sequential rollback"
fi
[[ "$(ir53_chain_show "$seq/backups" | tr -d '[:space:]')" == dep-b ]]
[[ -d "$seq/backups/dep-c.failed" ]] || fail "failed release was not archived"
[[ ! -e "$seq/backups/dep-c" ]] || fail "rolled-back backup path still present"

# After ROLLED_BACK, a new regular deployment must be possible on the same root
write_release "$seq/staging" "$COMMIT_D" "release-d"
: >"$seq/pm2.log"
PM2_MM_PID=5004 run_seq_deploy dep-d >"$seq/out-d" 2>"$seq/err-d" || {
  cat "$seq/err-d" >&2
  fail "sequential-deploy-after-rollback"
}
[[ "$(tr -d '[:space:]' <"$seq/out-d")" == "$COMMIT_D" ]]
state_is "$seq" COMMITTED
grep -q "$COMMIT_D" "$seq/live/.release-identity.json"
assert_no_markers
assert_env_paths
txn_d="$(read_field "$seq/tx/state/deployment.json" transactionId)"
[[ -n "$txn_d" && "$txn_d" != "$txn_c" && "$txn_d" != "$txn_b" ]] \
  || fail "deploy-d did not receive a distinct transaction id"
[[ "$(cat "$seq/live/keep-me.txt")" == release-d ]]
[[ -d "$seq/backups/dep-b" && -d "$seq/backups/dep-c.failed" && -d "$seq/backups/dep-d" ]] \
  || fail "expected backups dep-b, dep-c.failed, and dep-d"
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$DATA_ABS/instances/inst_a/playback-state.json")" == "$after_c_state" ]] \
  || fail "playback state changed during deploy-d"
ok "sequential-deploy-lifecycle"

# Gate 5.4 – crash safety of the explicit transaction handoff protocol.
handoff="$WORK/handoff"
COMMIT_H1="1111111111111111111111111111111111111111"
COMMIT_H2="2222222222222222222222222222222222222222"
journal_h1=""
live_h1=""
staging_h2_hash=""

run_handoff_deploy() {
  local dep_id=$1
  local out=$2
  local err=$3
  shift 3
  PM2_LOG="$handoff/pm2.log" DISPLAY_LOG="$handoff/mm.log" IR53_PM2_BIN="$handoff/pm2" \
    IR53_BOOT_ID_FILE="$handoff/boot-id" IR53_TEST_ROOT="$handoff" \
    IR53_HEALTH_DEADLINE_SECONDS=8 PM2_SCRIPT="$handoff/opt/pm2-mm.sh" \
    bash "$DEPLOY" \
      --live "$handoff/live" --staging "$handoff/staging" --backup-root "$handoff/backups" \
      --state-dir "$handoff/tx/state" --lock-file "$handoff/tx/deploy.lock" \
      --deployment-id "$dep_id" --guard-proof "$handoff/proof" --log-file "$handoff/mm.log" \
      --isolated-mock --confirm "$@" >"$out" 2>"$err"
}

seed_handoff_baseline() {
  local mode=${1:-committed}
  rm -rf "$handoff"
  setup_sandbox "$handoff"
  mkdir -p "$handoff/live/src/backend/playback"
  printf 'export const PLAYBACK_STATE_SCHEMA = 1\n' >"$handoff/live/src/backend/playback/types.ts"
  write_release "$handoff/staging" "$COMMIT_H1" "hand-1"
  PM2_MM_PID=6101 run_handoff_deploy dep-h1 "$handoff/out-h1" "$handoff/err-h1" || {
    cat "$handoff/err-h1" >&2
    fail "handoff-baseline-deploy"
  }
  state_is "$handoff" COMMITTED
  [[ -f "$handoff/tx/state/deploy-journal.log" ]]
  if [[ "$mode" == rolled-back ]]; then
    write_release "$handoff/staging" "$COMMIT_H2" "hand-2-temp"
    PM2_MM_PID=6108 run_handoff_deploy dep-h2tmp "$handoff/out-h2t" "$handoff/err-h2t" || {
      cat "$handoff/err-h2t" >&2
      fail "handoff-baseline-second-deploy"
    }
    : >"$handoff/pm2.log"
    PM2_LOG="$handoff/pm2.log" DISPLAY_LOG="$handoff/mm.log" IR53_PM2_BIN="$handoff/pm2" \
      IR53_BOOT_ID_FILE="$handoff/boot-id" IR53_TEST_ROOT="$handoff" \
      IR53_HEALTH_DEADLINE_SECONDS=8 PM2_SCRIPT="$handoff/opt/pm2-mm.sh" PM2_MM_PID=6109 \
      bash "$ROLLBACK" \
        --live "$handoff/live" --backup-root "$handoff/backups" \
        --state-dir "$handoff/tx/state" --lock-file "$handoff/tx/deploy.lock" \
        --deployment-id dep-h2tmp --guard-proof "$handoff/proof" --log-file "$handoff/mm.log" \
        --isolated-mock --confirm --previous >"$handoff/out-rb" 2>"$handoff/err-rb" || {
      cat "$handoff/err-rb" >&2
      fail "handoff-baseline-rollback"
    }
    state_is "$handoff" ROLLED_BACK
  fi
  if [[ -f "$handoff/tx/state/deploy-journal.log" ]]; then
    journal_h1="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/deploy-journal.log")"
  else
    journal_h1=""
  fi
  live_h1="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")"
  write_release "$handoff/staging" "$COMMIT_H2" "hand-2"
  staging_h2_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/staging/manifest.json")"
}

assert_failpoint_reached() {
  local point=$1
  local marker=$2
  [[ -f "$marker" ]] || fail "failpoint $point was not reached"
  [[ "$(tr -d '[:space:]' <"$marker")" == "$point" ]] || fail "failpoint marker mismatch for $point"
}

assert_handoff_kill() {
  local point=$1
  local origin=${2:-committed}
  local marker="$handoff/failpoint-$point"
  local archive_name="dep-h1"
  local status conflict busy
  : >"$handoff/pm2.log"
  rm -f "$marker"
  if [[ "$origin" == rolled-back ]]; then
    archive_name="$(read_field "$handoff/tx/state/deployment.json" deploymentId)"
  fi
  set +e
  IR53_ALLOW_INJECT=1 IR53_TEST_MODE=1 IR53_INJECT_FAILPOINT="$point" \
    IR53_FAILPOINT_MARKER="$marker" PM2_MM_PID=6102 \
    run_handoff_deploy dep-h2 "$handoff/kill-$point.out" "$handoff/kill-$point.err"
  status=$?
  set -e
  [[ "$status" -ne 0 ]] || fail "handoff failpoint $point exited 0"
  assert_failpoint_reached "$point" "$marker"
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")" == "$live_h1" ]] \
    || fail "handoff $point mutated LIVE"
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/staging/manifest.json")" == "$staging_h2_hash" ]] \
    || fail "handoff $point rebuilt staging"
  if ir53_flock_supported; then
    # Native flock: the killed holder released the OFD. Do not unlink/recreate the lock.
    # Mutating-child retention across parent SIGKILL is covered by test-linux-lock.sh.
    if [[ -f "$handoff/tx/state/transaction-handoff.json" ]]; then
      set +e
      PM2_MM_PID=6110 run_handoff_deploy dep-conflict \
        "$handoff/conflict-$point.out" "$handoff/conflict-$point.err"
      conflict=$?
      set -e
      [[ "$conflict" -ne 0 ]]
      grep -q 'conflicting transaction handoff is pending' "$handoff/conflict-$point.err" \
        || fail "expected conflicting handoff refusal after $point"
      [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")" == "$live_h1" ]]
    fi
    # Resume with the original staging artifact; no lock unlink.
    PM2_MM_PID=6103 run_handoff_deploy dep-h2 \
      "$handoff/resume-$point.out" "$handoff/resume-$point.err" || {
      cat "$handoff/resume-$point.err" >&2
      fail "handoff resume after $point"
    }
  else
    # mkdir-lock: SIGKILL leaves the lock directory held. Automatic recovery is
    # NOT available; the reclaim below is an explicit simulated operator action.
    set +e
    PM2_MM_PID=6110 run_handoff_deploy dep-conflict \
      "$handoff/busy-$point.out" "$handoff/busy-$point.err"
    busy=$?
    set -e
    [[ "$busy" -ne 0 ]]
    grep -q 'deployment lock held' "$handoff/busy-$point.err"
    rm -rf "$handoff/tx/deploy.lock"
    printf 'NOTE: mkdir-lock reclaim after %s is simulated operator action, not automatic recovery\n' "$point"
    if [[ -f "$handoff/tx/state/transaction-handoff.json" ]]; then
      set +e
      PM2_MM_PID=6111 run_handoff_deploy dep-conflict \
        "$handoff/conflict-$point.out" "$handoff/conflict-$point.err"
      conflict=$?
      set -e
      [[ "$conflict" -ne 0 ]]
      grep -q 'conflicting transaction handoff is pending' "$handoff/conflict-$point.err" \
        || fail "expected conflicting handoff refusal after $point"
      [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")" == "$live_h1" ]]
    fi
    PM2_MM_PID=6103 run_handoff_deploy dep-h2 \
      "$handoff/resume-$point.out" "$handoff/resume-$point.err" || {
      cat "$handoff/resume-$point.err" >&2
      fail "handoff resume after $point"
    }
  fi
  state_is "$handoff" COMMITTED
  [[ "$(tr -d '[:space:]' <"$handoff/resume-$point.out")" == "$COMMIT_H2" ]]
  [[ "$(cat "$handoff/live/keep-me.txt")" == hand-2 ]]
  [[ ! -e "$handoff/tx/state/transaction-handoff.json" ]]
  if [[ -n "$journal_h1" ]]; then
    [[ -f "$handoff/tx/state/deploy-journal.${archive_name}.log" ]] \
      || fail "handoff $point did not retain archived journal"
    [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/deploy-journal.${archive_name}.log")" == "$journal_h1" ]] \
      || fail "handoff $point altered archived journal"
  fi
  seed_handoff_baseline "$origin"
  if ir53_flock_supported; then
    ok "handoff-sigkill-$point"
  else
    ok "handoff-sigkill-$point-mkdir-lock"
  fi
}

seed_handoff_baseline committed
for point in before-handoff-intent after-handoff-intent before-handoff-archive \
  before-handoff-archive-fsync before-handoff-archive-phase after-handoff-archive \
  before-handoff-record after-handoff-record \
  before-handoff-state-clear after-handoff-state-clear before-handoff-complete \
  after-handoff-complete; do
  assert_handoff_kill "$point" committed
done

# Interrupted handoff originating from ROLLED_BACK.
seed_handoff_baseline rolled-back
for point in after-handoff-intent after-handoff-record after-handoff-state-clear; do
  assert_handoff_kill "$point" rolled-back
done

# New deployment id targeting the currently installed commit.
seed_handoff_baseline committed
write_release "$handoff/staging" "$COMMIT_H1" "hand-same-commit"
: >"$handoff/pm2.log"
PM2_MM_PID=6120 run_handoff_deploy dep-h-same \
  "$handoff/same.out" "$handoff/same.err" || {
  cat "$handoff/same.err" >&2
  fail "handoff-same-installed-commit"
}
[[ "$(tr -d '[:space:]' <"$handoff/same.out")" == "$COMMIT_H1" ]]
state_is "$handoff" COMMITTED
[[ "$(cat "$handoff/live/keep-me.txt")" == hand-same-commit ]]
ok "handoff-new-id-same-installed-commit"

# Repeated invocation of an already rolled-back deployment id.
seed_handoff_baseline rolled-back
rolled_id="$(read_field "$handoff/tx/state/deployment.json" deploymentId)"
rolled_commit="$(read_field "$handoff/tx/state/deployment.json" commit)"
write_release "$handoff/staging" "$rolled_commit" "hand-rb-repeat"
live_rb="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")"
set +e
PM2_MM_PID=6121 run_handoff_deploy "$rolled_id" "$handoff/rb-repeat.out" "$handoff/rb-repeat.err"
rb_repeat=$?
set -e
[[ "$rb_repeat" -ne 0 ]]
grep -q 'deployment id already used by a terminal transaction' "$handoff/rb-repeat.err"
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")" == "$live_rb" ]]
state_is "$handoff" ROLLED_BACK
ok "handoff-rejects-rolled-back-deployment-id"

# Handoff archive fsync failure must not be ignored (process-crash injection path;
# power-loss durability of the underlying media remains platform-dependent).
seed_handoff_baseline committed
write_release "$handoff/staging" "$COMMIT_H2" "hand-fsync"
live_fsync="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")"
set +e
IR53_ALLOW_INJECT=1 IR53_TEST_MODE=1 IR53_INJECT_FAILPOINT=fsync-dir PM2_MM_PID=6122 \
  run_handoff_deploy dep-h-fsync "$handoff/fsync.out" "$handoff/fsync.err"
fsync_status=$?
set -e
[[ "$fsync_status" -ne 0 ]]
grep -Eqi 'fsync|injected directory fsync' "$handoff/fsync.err"
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")" == "$live_fsync" ]]
[[ "$(sed -n 's/.*"phase"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$handoff/tx/state/transaction-handoff.json" | head -n 1)" == intent ]]
# Recovery must fsync the renamed archive before advancing the phase.
if ! ir53_flock_supported; then
  rm -rf "$handoff/tx/deploy.lock"
  printf 'NOTE: mkdir-lock reclaim before fsync recovery is simulated operator action\n'
fi
PM2_MM_PID=6124 run_handoff_deploy dep-h-fsync "$handoff/fsync-resume.out" "$handoff/fsync-resume.err" || {
  cat "$handoff/fsync-resume.err" >&2
  fail "handoff archive fsync recovery"
}
[[ "$(tr -d '[:space:]' <"$handoff/fsync-resume.out")" == "$COMMIT_H2" ]]
state_is "$handoff" COMMITTED
[[ -f "$handoff/tx/state/deploy-journal.dep-h1.log" ]]
[[ ! -e "$handoff/tx/state/transaction-handoff.json" ]]
ok "handoff-archive-fsync-failure"

# Never overwrite an existing journal archive.
seed_handoff_baseline committed
cp "$handoff/tx/state/deploy-journal.log" "$handoff/tx/state/deploy-journal.dep-h1.log"
write_release "$handoff/staging" "$COMMIT_H2" "hand-ovw"
live_ovw="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")"
set +e
PM2_MM_PID=6123 run_handoff_deploy dep-h-ovw "$handoff/ovw.out" "$handoff/ovw.err"
ovw=$?
set -e
[[ "$ovw" -ne 0 ]]
grep -q 'journal archive already exists' "$handoff/ovw.err"
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")" == "$live_ovw" ]]
[[ ! -e "$handoff/tx/state/transaction-handoff.json" ]] || fail "failed overwrite left a handoff record"
ok "handoff-refuses-journal-archive-overwrite"

# A → B → C then reuse B (matching and different commits) without mutation.
hist="$WORK/hist-chain"
COMMIT_HA="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
COMMIT_HB="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
COMMIT_HC="cccccccccccccccccccccccccccccccccccccccc"
mkdir -p "$hist/live" "$hist/backups" "$hist/tx/state" "$hist/staging" \
  "$hist/runtime-data/instances/inst_a" "$hist/runtime-cache"
DATA_HIST="$(ir53_canonical "$hist/runtime-data")"
CACHE_HIST="$(ir53_canonical "$hist/runtime-cache")"
printf 'release-a\n' >"$hist/live/canary.txt"
printf 'ELECTRON_ENABLE_GPU=1\nDATA_DIR=%s\nIMAGE_CACHE_PATH=%s\nSLIDESHOW_SPEED=1000\n' \
  "$DATA_HIST" "$CACHE_HIST" >"$hist/live/.env"
printf 'cache\n' >"$hist/runtime-cache/marker"
write_playback "$hist/runtime-data/instances/inst_a"
write_guard "$hist"
write_pm2 "$hist"
printf 'old [PLAYBACK] Displayed\n' >"$hist/mm.log"
mkdir -p "$hist/live/src/backend/playback"
printf 'export const PLAYBACK_STATE_SCHEMA = 1\n' >"$hist/live/src/backend/playback/types.ts"
run_hist_deploy() {
  local dep_id=$1
  shift
  PM2_LOG="$hist/pm2.log" DISPLAY_LOG="$hist/mm.log" IR53_PM2_BIN="$hist/pm2" \
    IR53_BOOT_ID_FILE="$hist/boot-id" IR53_TEST_ROOT="$hist" \
    IR53_HEALTH_DEADLINE_SECONDS=8 PM2_SCRIPT="$hist/opt/pm2-mm.sh" \
    bash "$DEPLOY" \
      --live "$hist/live" --staging "$hist/staging" --backup-root "$hist/backups" \
      --state-dir "$hist/tx/state" --lock-file "$hist/tx/deploy.lock" \
      --deployment-id "$dep_id" --guard-proof "$hist/proof" --log-file "$hist/mm.log" \
      --isolated-mock --confirm "$@"
}
write_release "$hist/staging" "$COMMIT_HA" "hist-a"
PM2_MM_PID=6201 run_hist_deploy dep-ha >"$hist/out-a" 2>"$hist/err-a" || {
  cat "$hist/err-a" >&2
  fail "hist-deploy-a"
}
write_release "$hist/staging" "$COMMIT_HB" "hist-b"
PM2_MM_PID=6202 run_hist_deploy dep-hb >"$hist/out-b" 2>"$hist/err-b" || {
  cat "$hist/err-b" >&2
  fail "hist-deploy-b"
}
write_release "$hist/staging" "$COMMIT_HC" "hist-c"
PM2_MM_PID=6203 run_hist_deploy dep-hc >"$hist/out-c" 2>"$hist/err-c" || {
  cat "$hist/err-c" >&2
  fail "hist-deploy-c"
}
state_is "$hist" COMMITTED
snap_record="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$hist/tx/state/deployment.json")"
snap_state="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$hist/tx/state/deployment-state")"
snap_journal="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$hist/tx/state/deploy-journal.log")"
snap_arch_a="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$hist/tx/state/deploy-journal.dep-ha.log")"
snap_arch_b="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$hist/tx/state/deploy-journal.dep-hb.log")"
snap_chain="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$hist/backups/deployment-chain.json")"
snap_ident="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$hist/live/.release-identity.json")"
snap_live="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$hist/live/keep-me.txt")"
snap_data="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$DATA_HIST/instances/inst_a/playback-state.json")"
snap_backup_b="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$hist/backups/dep-hb/keep-me.txt")"
: >"$hist/pm2.log"
printf '4243\n' >"$hist/pm2.log.pid"
assert_hist_reuse() {
  local label=$1
  local commit=$2
  local st
  write_release "$hist/staging" "$commit" "hist-reuse-$label"
  set +e
  PM2_MM_PID=6210 run_hist_deploy dep-hb >"$hist/reuse-$label.out" 2>"$hist/reuse-$label.err"
  st=$?
  set -e
  [[ "$st" -ne 0 ]]
  grep -q 'deployment id already used in the deployment chain' "$hist/reuse-$label.err"
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$hist/tx/state/deployment.json")" == "$snap_record" ]]
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$hist/tx/state/deployment-state")" == "$snap_state" ]]
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$hist/tx/state/deploy-journal.log")" == "$snap_journal" ]]
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$hist/tx/state/deploy-journal.dep-ha.log")" == "$snap_arch_a" ]]
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$hist/tx/state/deploy-journal.dep-hb.log")" == "$snap_arch_b" ]]
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$hist/backups/deployment-chain.json")" == "$snap_chain" ]]
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$hist/live/.release-identity.json")" == "$snap_ident" ]]
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$hist/live/keep-me.txt")" == "$snap_live" ]]
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$DATA_HIST/instances/inst_a/playback-state.json")" == "$snap_data" ]]
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$hist/backups/dep-hb/keep-me.txt")" == "$snap_backup_b" ]]
  [[ "$(tr -d '[:space:]' <"$hist/pm2.log.pid")" == 4243 ]]
  [[ ! -e "$hist/tx/state/transaction-handoff.json" ]]
  state_is "$hist" COMMITTED
}
assert_hist_reuse match "$COMMIT_HB"
assert_hist_reuse diff "$COMMIT_HA"
ok "handoff-rejects-historical-id-across-chain"

# Unclean terminal leftovers must refuse handoff without mutation.
seed_handoff_baseline committed
live_unclean="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")"
printf 'dep-h1\n' >"$handoff/tx/state/blocking"
write_release "$handoff/staging" "$COMMIT_H2" "hand-block"
set +e
PM2_MM_PID=6130 run_handoff_deploy dep-h2 "$handoff/block.out" "$handoff/block.err"
block_status=$?
set -e
[[ "$block_status" -ne 0 ]]
grep -q 'blocking marker remains from previous deployment' "$handoff/block.err"
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")" == "$live_unclean" ]]
rm -f "$handoff/tx/state/blocking"
printf 'auth\n' >"$handoff/tx/state/health-auth"
set +e
PM2_MM_PID=6131 run_handoff_deploy dep-h2 "$handoff/auth.out" "$handoff/auth.err"
auth_status=$?
set -e
[[ "$auth_status" -ne 0 ]]
grep -q 'health authorization remains from previous deployment' "$handoff/auth.err"
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")" == "$live_unclean" ]]
rm -f "$handoff/tx/state/health-auth"
ok "handoff-rejects-unclean-terminal-markers"

if ! ir53_flock_supported; then
  printf 'NOT TESTED: native flock handoff recovery without lock unlink on %s\n' "$(uname -s)"
  printf 'NOT TESTED: mutating child retains flock across parent SIGKILL during handoff on %s\n' "$(uname -s)"
fi

# External DATA_DIR/cache: incompatible persistence schema is refused.
ext_schema="$WORK/ext-schema"
mkdir -p "$ext_schema/live" "$ext_schema/runtime-data/instances/inst_a" "$ext_schema/runtime-cache" \
  "$ext_schema/backups" "$ext_schema/tx/state" "$ext_schema/staging"
DATA_EXT="$(ir53_canonical "$ext_schema/runtime-data")"
CACHE_EXT="$(ir53_canonical "$ext_schema/runtime-cache")"
printf 'live-canary\n' >"$ext_schema/live/canary.txt"
printf 'ELECTRON_ENABLE_GPU=1\nDATA_DIR=%s\nIMAGE_CACHE_PATH=%s\nSLIDESHOW_SPEED=1000\n' \
  "$DATA_EXT" "$CACHE_EXT" >"$ext_schema/live/.env"
printf 'cache\n' >"$ext_schema/runtime-cache/marker"
printf '%s\n' '{"schemaVersion":2,"sourceFingerprint":"abc123def456"}' \
  >"$ext_schema/runtime-data/instances/inst_a/playback-state.json"
printf '%s\n' '{"schemaVersion":1,"sourceFingerprint":"abc123def456","fingerprint":"cat","entries":[]}' \
  >"$ext_schema/runtime-data/instances/inst_a/catalog.json"
: >"$ext_schema/runtime-data/instances/inst_a/playback-journal.log"
write_guard "$ext_schema"
write_pm2 "$ext_schema"
write_release "$ext_schema/staging" "$COMMIT" "schema-gate"
printf 'old [PLAYBACK] Displayed\n' >"$ext_schema/mm.log"
mkdir -p "$ext_schema/live/src/backend/playback"
printf 'export const PLAYBACK_STATE_SCHEMA = 1\n' >"$ext_schema/live/src/backend/playback/types.ts"
set +e
PM2_LOG="$ext_schema/pm2.log" DISPLAY_LOG="$ext_schema/mm.log" IR53_PM2_BIN="$ext_schema/pm2" \
  IR53_BOOT_ID_FILE="$ext_schema/boot-id" IR53_TEST_ROOT="$ext_schema" \
  IR53_HEALTH_DEADLINE_SECONDS=8 PM2_SCRIPT="$ext_schema/opt/pm2-mm.sh" \
  bash "$DEPLOY" \
    --live "$ext_schema/live" --staging "$ext_schema/staging" --backup-root "$ext_schema/backups" \
    --state-dir "$ext_schema/tx/state" --lock-file "$ext_schema/tx/deploy.lock" \
    --deployment-id dep-schema --guard-proof "$ext_schema/proof" --log-file "$ext_schema/mm.log" \
    --isolated-mock --confirm >"$ext_schema/out" 2>"$ext_schema/err"
ext_status=$?
set -e
[[ "$ext_status" -ne 0 ]]
grep -qi 'incompatible persistence schema\|schema' "$ext_schema/err"
[[ "$(cat "$ext_schema/live/canary.txt")" == live-canary ]]
[[ -f "$ext_schema/runtime-data/instances/inst_a/playback-state.json" ]]
ok "incompatible-schema-external-data-dir"

# Rollback compatibility rejection for an incompatible previous release with
# effective external DATA_DIR.
ext_rb="$WORK/ext-rb-schema"
mkdir -p "$ext_rb/live" "$ext_rb/runtime-data/instances/inst_a" "$ext_rb/runtime-cache" \
  "$ext_rb/backups/dep-1/src/backend/playback" "$ext_rb/tx/state" "$ext_rb/staging"
DATA_RB="$(ir53_canonical "$ext_rb/runtime-data")"
CACHE_RB="$(ir53_canonical "$ext_rb/runtime-cache")"
printf 'new-code\n' >"$ext_rb/live/keep-me.txt"
printf 'ELECTRON_ENABLE_GPU=1\nDATA_DIR=%s\nIMAGE_CACHE_PATH=%s\nSLIDESHOW_SPEED=1000\n' \
  "$DATA_RB" "$CACHE_RB" >"$ext_rb/live/.env"
printf 'cache\n' >"$ext_rb/runtime-cache/marker"
write_playback "$ext_rb/runtime-data/instances/inst_a"
printf 'old-code\n' >"$ext_rb/backups/dep-1/canary.txt"
printf 'export const PLAYBACK_STATE_SCHEMA = 2\n' >"$ext_rb/backups/dep-1/src/backend/playback/types.ts"
write_guard "$ext_rb"
write_pm2 "$ext_rb"
printf '%s\n' COMMITTED >"$ext_rb/tx/state/deployment-state"
node -e 'const fs=require("fs"); fs.writeFileSync(process.argv[1], JSON.stringify({deploymentId:"dep-1",commit:process.argv[2],transactionId:"txn-ext-rb",previousIdentity:"UNKNOWN"}));' \
  "$ext_rb/tx/state/deployment.json" "$COMMIT"
mkdir -p "$ext_rb/live/src/backend/playback"
printf 'export const PLAYBACK_STATE_SCHEMA = 1\n' >"$ext_rb/live/src/backend/playback/types.ts"
printf 'old [PLAYBACK] Displayed\n' >"$ext_rb/mm.log"
ir53_chain_run "$ext_rb/backups" open \
  "$(ir53_canonical "$ext_rb/live")" dep-1 txn-ext-rb UNKNOWN \
  "$(ir53_canonical "$ext_rb/backups/dep-1")"
ir53_chain_run "$ext_rb/backups" commit dep-1 UNKNOWN
set +e
PM2_LOG="$ext_rb/pm2.log" DISPLAY_LOG="$ext_rb/mm.log" IR53_PM2_BIN="$ext_rb/pm2" \
  IR53_BOOT_ID_FILE="$ext_rb/boot-id" IR53_TEST_ROOT="$ext_rb" \
  IR53_HEALTH_DEADLINE_SECONDS=8 PM2_SCRIPT="$ext_rb/opt/pm2-mm.sh" \
  bash "$ROLLBACK" \
    --live "$ext_rb/live" --backup-root "$ext_rb/backups" \
    --state-dir "$ext_rb/tx/state" --lock-file "$ext_rb/tx/deploy.lock" \
    --deployment-id dep-1 --guard-proof "$ext_rb/proof" --log-file "$ext_rb/mm.log" \
    --isolated-mock --confirm --previous >"$ext_rb/out" 2>"$ext_rb/err"
ext_rb_status=$?
set -e
[[ "$ext_rb_status" -ne 0 ]]
grep -Eqi 'incompatible|schema' "$ext_rb/err"
[[ "$(cat "$ext_rb/live/keep-me.txt")" == new-code ]]
[[ -f "$ext_rb/runtime-data/instances/inst_a/playback-state.json" ]]
ok "incompatible-previous-release-external-data-dir"

# H06 — a failed persistent handoff operation must not advance the phase.
handoff_phase() {
  sed -n 's/.*"phase"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' \
    "$handoff/tx/state/transaction-handoff.json" | head -n 1
}

assert_handoff_io_fail() {
  local point=$1
  local expect=$2
  local status live_hash record_hash state_hash
  seed_handoff_baseline committed
  write_release "$handoff/staging" "$COMMIT_H2" "hand-io-$point"
  live_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")"
  record_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/deployment.json")"
  state_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/deployment-state")"
  set +e
  IR53_ALLOW_INJECT=1 IR53_TEST_MODE=1 IR53_INJECT_FAILPOINT="io-$point" PM2_MM_PID=6301 \
    run_handoff_deploy dep-io "$handoff/io-$point.out" "$handoff/io-$point.err"
  status=$?
  set -e
  [[ "$status" -ne 0 ]]
  grep -q "injected handoff io failure: $point" "$handoff/io-$point.err"
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")" == "$live_hash" ]]
  case "$expect" in
    absent)
      [[ ! -e "$handoff/tx/state/transaction-handoff.json" ]]
      [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/deployment.json")" == "$record_hash" ]]
      [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/deployment-state")" == "$state_hash" ]]
      ;;
    intent|journal-archived)
      [[ "$(handoff_phase)" == "$expect" ]]
      [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/deployment.json")" == "$record_hash" ]]
      ;;
    phase-held)
      [[ "$(handoff_phase)" == journal-archived ]]
      ;;
    record-written-kept)
      [[ "$(handoff_phase)" == record-written ]]
      [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/deployment-state")" == "$state_hash" ]]
      ;;
    record-written|state-cleared)
      [[ "$(handoff_phase)" == "$expect" ]]
      ;;
    live-only)
      [[ "$(cat "$handoff/live/keep-me.txt")" == hand-1 ]]
      ;;
    *) fail "unknown io expectation $expect" ;;
  esac
  ok "handoff-io-$point-stops-phase"
}

assert_handoff_io_fail intent absent
assert_handoff_io_fail archive-fsync intent
assert_handoff_io_fail phase-archive intent
assert_handoff_io_fail record journal-archived
assert_handoff_io_fail phase-record phase-held
assert_handoff_io_fail state record-written-kept
assert_handoff_io_fail phase-state record-written
assert_handoff_io_fail clear state-cleared
assert_handoff_io_fail clear-fsync live-only

# H07 — archive without provenance, and a non-regular archive, refuse before mutation.
seed_handoff_baseline committed
live_missing="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")"
rm -f "$handoff/tx/state/deploy-journal.log"
write_release "$handoff/staging" "$COMMIT_H2" "hand-missing"
set +e
PM2_MM_PID=6310 run_handoff_deploy dep-missing "$handoff/missing.out" "$handoff/missing.err"
missing_status=$?
set -e
[[ "$missing_status" -ne 0 ]]
grep -q 'journal archive evidence is missing' "$handoff/missing.err"
[[ ! -e "$handoff/tx/state/transaction-handoff.json" ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")" == "$live_missing" ]]
ok "handoff-archive-missing-evidence"

seed_handoff_baseline committed
rm -f "$handoff/tx/state/deploy-journal.log"
mkdir -p "$handoff/tx/state/deploy-journal.dep-h1.log"
node -e 'const fs=require("fs"); fs.writeFileSync(process.argv[1], JSON.stringify({phase:"intent",previousDeploymentId:"dep-h1",previousState:"COMMITTED",nextDeploymentId:"dep-h2",nextCommit:process.argv[2],nextTransactionId:"abc123abc123abc123abc123abc123ab"}));' \
  "$handoff/tx/state/transaction-handoff.json" "$COMMIT_H2"
write_release "$handoff/staging" "$COMMIT_H2" "hand-dir-archive"
live_dir="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")"
set +e
PM2_MM_PID=6311 run_handoff_deploy dep-h2 "$handoff/dir-archive.out" "$handoff/dir-archive.err"
dir_status=$?
set -e
[[ "$dir_status" -ne 0 ]]
grep -q 'journal archive is not a regular file' "$handoff/dir-archive.err"
[[ "$(handoff_phase)" == intent ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")" == "$live_dir" ]]
ok "handoff-archive-not-regular-file"

# H08 — chain lookup must fail closed.
assert_chain_lookup_refuses() {
  local label=$1
  local mode=$2
  local status live_hash record_hash state_hash journal_hash chain_hash
  seed_handoff_baseline committed
  write_release "$handoff/staging" "$COMMIT_H2" "hand-chain-$label"
  printf '4243\n' >"$handoff/pm2.log.pid"
  live_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")"
  record_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/deployment.json")"
  state_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/deployment-state")"
  journal_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/deploy-journal.log")"
  chain_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/backups/deployment-chain.json")"
  if [[ "$mode" == invalid-json ]]; then
    printf '{\n' >"$handoff/backups/deployment-chain.json"
    chain_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/backups/deployment-chain.json")"
  fi
  set +e
  if [[ "$mode" == invalid-json ]]; then
    PM2_MM_PID=6320 run_handoff_deploy dep-chain "$handoff/chain-$label.out" "$handoff/chain-$label.err"
  else
    IR53_ALLOW_INJECT=1 IR53_TEST_MODE=1 IR53_INJECT_FAILPOINT="$mode" PM2_MM_PID=6320 \
      run_handoff_deploy dep-chain "$handoff/chain-$label.out" "$handoff/chain-$label.err"
  fi
  status=$?
  set -e
  [[ "$status" -ne 0 ]]
  if [[ "$mode" == chain-lookup-output ]]; then
    grep -q 'deployment chain lookup returned an ambiguous result' "$handoff/chain-$label.err"
  else
    grep -q 'deployment chain lookup failed' "$handoff/chain-$label.err"
  fi
  [[ ! -e "$handoff/tx/state/transaction-handoff.json" ]]
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")" == "$live_hash" ]]
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/deployment.json")" == "$record_hash" ]]
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/deployment-state")" == "$state_hash" ]]
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/deploy-journal.log")" == "$journal_hash" ]]
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/backups/deployment-chain.json")" == "$chain_hash" ]]
  [[ "$(tr -d '[:space:]' <"$handoff/pm2.log.pid")" == 4243 ]]
  state_is "$handoff" COMMITTED
  ok "handoff-chain-lookup-$label"
}
assert_chain_lookup_refuses invalid-json invalid-json
assert_chain_lookup_refuses failed chain-lookup
assert_chain_lookup_refuses ambiguous chain-lookup-output

# Rollback must not mutate while a handoff record is pending.
seed_handoff_baseline committed
node -e 'const fs=require("fs"); fs.writeFileSync(process.argv[1], JSON.stringify({phase:"intent",previousDeploymentId:"dep-h1",previousState:"COMMITTED",nextDeploymentId:"dep-h2",nextCommit:process.argv[2],nextTransactionId:"abc123abc123abc123abc123abc123ab"}));' \
  "$handoff/tx/state/transaction-handoff.json" "$COMMIT_H2"
pending_live="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")"
pending_record="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/deployment.json")"
pending_state="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/deployment-state")"
pending_handoff="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/transaction-handoff.json")"
set +e
PM2_LOG="$handoff/pm2.log" DISPLAY_LOG="$handoff/mm.log" IR53_PM2_BIN="$handoff/pm2" \
  IR53_BOOT_ID_FILE="$handoff/boot-id" IR53_TEST_ROOT="$handoff" \
  IR53_HEALTH_DEADLINE_SECONDS=8 PM2_SCRIPT="$handoff/opt/pm2-mm.sh" PM2_MM_PID=6330 \
  bash "$ROLLBACK" \
    --live "$handoff/live" --backup-root "$handoff/backups" \
    --state-dir "$handoff/tx/state" --lock-file "$handoff/tx/deploy.lock" \
    --deployment-id dep-h1 --guard-proof "$handoff/proof" --log-file "$handoff/mm.log" \
    --isolated-mock --confirm --previous >"$handoff/pending-rb.out" 2>"$handoff/pending-rb.err"
pending_status=$?
set -e
[[ "$pending_status" -ne 0 ]]
grep -q 'transaction handoff is pending' "$handoff/pending-rb.err"
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")" == "$pending_live" ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/deployment.json")" == "$pending_record" ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/deployment-state")" == "$pending_state" ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/transaction-handoff.json")" == "$pending_handoff" ]]
ok "rollback-blocked-while-handoff-pending"

# A new handoff requires a closed, terminal chain entry.
seed_handoff_baseline committed
node -e '
const fs=require("fs");
const file=process.argv[1];
const chain=JSON.parse(fs.readFileSync(file,"utf8"));
chain.openId=chain.activeId;
if (chain.entries[chain.activeId]) chain.entries[chain.activeId].state="OPEN";
fs.writeFileSync(file, JSON.stringify(chain));
' "$handoff/backups/deployment-chain.json"
open_live="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")"
open_record="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/deployment.json")"
write_release "$handoff/staging" "$COMMIT_H2" "hand-open-chain"
set +e
PM2_MM_PID=6340 run_handoff_deploy dep-open "$handoff/open.out" "$handoff/open.err"
open_status=$?
set -e
[[ "$open_status" -ne 0 ]]
grep -q 'terminal chain finalization is incomplete' "$handoff/open.err"
[[ ! -e "$handoff/tx/state/transaction-handoff.json" ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/live/keep-me.txt")" == "$open_live" ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$handoff/tx/state/deployment.json")" == "$open_record" ]]
state_is "$handoff" COMMITTED
ok "handoff-requires-terminal-chain"

health_fail="$WORK/health-fail"
setup_sandbox "$health_fail"
health_deploy() {
  PM2_NO_DISPLAY=1 run_deploy "$health_fail"
}
expect_fail health_deploy
state_is "$health_fail" ROLLBACK_REQUIRED
[[ -f "$health_fail/tx/state/blocking" ]]
[[ ! -e "$health_fail/tx/state/health-auth" ]]
[[ -f "$health_fail/live/keep-me.txt" ]]
expect_fail run_deploy "$health_fail"
state_is "$health_fail" ROLLBACK_REQUIRED
ok "health-check-failed"

node "$ROOT/scripts/tooling-preflight.mjs" \
  --control-root "$ROOT" --live "$WORK" --staging "$WORK" \
  >"$WORK/tooling-ok.out" 2>"$WORK/tooling-ok.err"
[[ ! -s "$WORK/tooling-ok.err" ]]
ok "tooling-preflight-installed"

bare="$WORK/tooling-missing"
setup_sandbox "$bare"
mkdir -p "$bare/scripts"
cp -a "$ROOT/scripts/." "$bare/scripts/"
cp "$ROOT/package.json" "$bare/package.json"
mkdir -p "$bare/staging/node_modules/@babel/core" \
  "$bare/staging/node_modules/@babel/preset-typescript" \
  "$bare/staging/node_modules/@babel/preset-env"
printf '%s\n' '{"name":"@babel/core","version":"0.0.0","main":"index.js"}' >"$bare/staging/node_modules/@babel/core/package.json"
printf '%s\n' 'module.exports = {};' >"$bare/staging/node_modules/@babel/core/index.js"
printf '%s\n' '{"name":"@babel/preset-typescript","version":"0.0.0","main":"index.js"}' >"$bare/staging/node_modules/@babel/preset-typescript/package.json"
printf '%s\n' 'module.exports = {};' >"$bare/staging/node_modules/@babel/preset-typescript/index.js"
printf '%s\n' '{"name":"@babel/preset-env","version":"0.0.0","main":"index.js"}' >"$bare/staging/node_modules/@babel/preset-env/package.json"
printf '%s\n' 'module.exports = {};' >"$bare/staging/node_modules/@babel/preset-env/index.js"
printf 'COMMITTED\n' >"$bare/tx/state/deployment-state"
printf '%s\n' '{"deploymentId":"dep-keep"}' >"$bare/tx/state/deployment.json"
printf '%s\n' '{"phase":"intent","previousDeploymentId":"dep-keep"}' >"$bare/tx/state/transaction-handoff.json"
mkdir -p "$bare/tx/deploy.lock"
printf 'held\n' >"$bare/tx/deploy.lock/owner"
: >"$bare/pm2.log"
bare_live="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$bare/live/canary.txt")"
bare_state="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$bare/tx/state/deployment-state")"
bare_record="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$bare/tx/state/deployment.json")"
bare_handoff="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$bare/tx/state/transaction-handoff.json")"
bare_lock="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$bare/tx/deploy.lock/owner")"
assert_bare_unchanged() {
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$bare/live/canary.txt")" == "$bare_live" ]]
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$bare/tx/state/deployment-state")" == "$bare_state" ]]
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$bare/tx/state/deployment.json")" == "$bare_record" ]]
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$bare/tx/state/transaction-handoff.json")" == "$bare_handoff" ]]
  [[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$bare/tx/deploy.lock/owner")" == "$bare_lock" ]]
  [[ ! -s "$bare/pm2.log" ]]
  [[ ! -e "$bare/tx/state/blocking" ]]
  [[ ! -e "$bare/tx/state/deploy-journal.log" ]]
}
run_bare_deploy() {
  PM2_LOG="$bare/pm2.log" DISPLAY_LOG="$bare/mm.log" IR53_PM2_BIN="$bare/pm2" \
    IR53_BOOT_ID_FILE="$bare/boot-id" IR53_TEST_ROOT="$bare" \
    PM2_SCRIPT="$bare/opt/pm2-mm.sh" PM2_MM_PID=7100 \
    bash "$bare/scripts/deploy-release.sh" \
      --live "$bare/live" --staging "$bare/staging" \
      --backup-root "$bare/backups" --state-dir "$bare/tx/state" \
      --lock-file "$bare/tx/deploy.lock" --deployment-id dep-tool \
      --guard-proof "$bare/proof" --log-file "$bare/mm.log" \
      --isolated-mock --confirm "$@"
}
run_bare_rollback() {
  PM2_LOG="$bare/pm2.log" DISPLAY_LOG="$bare/mm.log" IR53_PM2_BIN="$bare/pm2" \
    IR53_BOOT_ID_FILE="$bare/boot-id" IR53_TEST_ROOT="$bare" \
    PM2_SCRIPT="$bare/opt/pm2-mm.sh" PM2_MM_PID=7100 \
    bash "$bare/scripts/rollback-release.sh" \
      --live "$bare/live" --backup-root "$bare/backups" \
      --state-dir "$bare/tx/state" --lock-file "$bare/tx/deploy.lock" \
      --deployment-id dep-keep --guard-proof "$bare/proof" --log-file "$bare/mm.log" \
      --isolated-mock --confirm --previous "$@"
}
set +e
run_bare_deploy --dry-run >"$bare/dry.out" 2>"$bare/dry.err"
bare_dry_status=$?
set -e
[[ "$bare_dry_status" -ne 0 ]]
grep -q 'node_modules is missing in the control worktree' "$bare/dry.err"
grep -q 'deployment tooling dependencies are incomplete' "$bare/dry.err"
[[ ! -s "$bare/dry.out" ]]
assert_bare_unchanged
ok "tooling-missing-dry-run-deploy"
set +e
run_bare_deploy >"$bare/deploy.out" 2>"$bare/deploy.err"
bare_deploy_status=$?
set -e
[[ "$bare_deploy_status" -ne 0 ]]
grep -q 'node_modules is missing in the control worktree' "$bare/deploy.err"
assert_bare_unchanged
ok "tooling-missing-deploy"
set +e
run_bare_rollback --dry-run >"$bare/rb-dry.out" 2>"$bare/rb-dry.err"
bare_rb_dry_status=$?
set -e
[[ "$bare_rb_dry_status" -ne 0 ]]
grep -q 'node_modules is missing in the control worktree' "$bare/rb-dry.err"
assert_bare_unchanged
ok "tooling-missing-dry-run-rollback"
set +e
run_bare_rollback >"$bare/rb.out" 2>"$bare/rb.err"
bare_rb_status=$?
set -e
[[ "$bare_rb_status" -ne 0 ]]
grep -q 'node_modules is missing in the control worktree' "$bare/rb.err"
assert_bare_unchanged
ok "tooling-missing-rollback"

linkroot="$WORK/tooling-link"
mkdir -p "$linkroot"
cp "$ROOT/package.json" "$linkroot/package.json"
if node -e 'const fs=require("fs"); fs.symlinkSync(process.argv[1], process.argv[2], "junction")' \
  "$ROOT/node_modules" "$linkroot/node_modules"; then
  set +e
  node "$ROOT/scripts/tooling-preflight.mjs" --control-root "$linkroot" \
    >"$linkroot/out" 2>"$linkroot/err"
  link_status=$?
  set -e
  [[ "$link_status" -ne 0 ]]
  grep -q 'node_modules is a symlink' "$linkroot/err"
  ok "tooling-preflight-rejects-symlink"
else
  printf 'NOTE tooling-preflight-symlink NOT TESTED (symlink creation failed)\n'
fi

printf 'deploy tests passed\n'

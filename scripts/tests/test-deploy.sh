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
  local tree="$staging/tree"
  mkdir -p "$tree"
  printf 'keep\n' >"$tree/keep-me.txt"
  printf 'module\n' >"$tree/MMM-SynPhotoSlideshow.js"
  node "$ROOT/scripts/release-integrity.mjs" "$tree" >"$staging/tree.integrity.json"
  local sha
  sha="$(node "$ROOT/scripts/release-integrity.mjs" --sha256 "$staging/tree.integrity.json")"
  cat >"$staging/manifest.json" <<EOF
{
  "state": "PREPARED",
  "commit": "$COMMIT",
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

printf 'deploy tests passed\n'

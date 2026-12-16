#!/usr/bin/env bash
# Activate a prepared release outside the running tree.
# Productive use stays refused until a separate Gate 5 approval exists.
# This script does not change PM2 startup, systemd, or the sonos process.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=release-common.sh
source "$SCRIPT_DIR/release-common.sh"

IR53_SAVED_TEST_MODE="${IR53_TEST_MODE:-}"
IR53_SAVED_FAILPOINT="${IR53_INJECT_FAILPOINT:-}"
unset IR53_TEST_MODE
unset IR53_INJECT_FAILPOINT
unset IR53_INJECT_IO

LIVE=""
STAGING=""
BACKUP_ROOT=""
STATE_DIR=""
LOCK_FILE=""
DEPLOYMENT_ID=""
GUARD_PROOF=""
LOG_FILE=""
DISPLAY_MARKER="[PLAYBACK] Displayed"
ISOLATED=0
DRY=0
CONFIRM=0
COMMIT=""
TRANSACTION_ID=""

usage() {
  cat <<'EOF'
usage: deploy-release.sh --live DIR --staging DIR --backup-root DIR
         --state-dir DIR --lock-file PATH --deployment-id ID
         --guard-proof FILE --log-file FILE --confirm [--isolated-mock]
         [--dry-run] [--display-marker TEXT]
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --live) LIVE=${2:-}; shift 2 ;;
    --staging) STAGING=${2:-}; shift 2 ;;
    --backup-root) BACKUP_ROOT=${2:-}; shift 2 ;;
    --state-dir) STATE_DIR=${2:-}; shift 2 ;;
    --lock-file) LOCK_FILE=${2:-}; shift 2 ;;
    --deployment-id) DEPLOYMENT_ID=${2:-}; shift 2 ;;
    --guard-proof) GUARD_PROOF=${2:-}; shift 2 ;;
    --log-file) LOG_FILE=${2:-}; shift 2 ;;
    --display-marker) DISPLAY_MARKER=${2:-}; shift 2 ;;
    --isolated-mock) ISOLATED=1; shift ;;
    --dry-run) DRY=1; shift ;;
    --confirm) CONFIRM=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) ir53_die "unknown argument: $1" ;;
  esac
done

[[ -n "$LIVE" && -n "$STAGING" && -n "$BACKUP_ROOT" && -n "$STATE_DIR" ]] || ir53_die "paths are required"
[[ -n "$LOCK_FILE" && -n "$DEPLOYMENT_ID" && -n "$GUARD_PROOF" && -n "$LOG_FILE" ]] || ir53_die "lock, id, guard proof and log are required"
[[ "$DEPLOYMENT_ID" =~ ^[A-Za-z0-9._-]+$ ]] || ir53_die "deployment id contains unsupported characters"
if (( DRY != 1 && CONFIRM != 1 )); then
  ir53_die "deploy requires --confirm"
fi

ir53_allow_without_rollback() {
  [[ -f "$SCRIPT_DIR/rollback-release.sh" ]] || ir53_die "rollback-release.sh is required before deployment"
  ir53_refuse_production "$LIVE" "$ISOLATED"
}

ir53_manifest_commit() {
  sed -n 's/.*"commit"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{40\}\)".*/\1/p' "$STAGING/manifest.json" | head -n 1
}

ir53_verify_release_tree() {
  local tree="$STAGING/tree"
  local manifest="$STAGING/manifest.json"
  local integrity="$STAGING/tree.integrity.json"
  local expected actual
  [[ -f "$manifest" && -f "$integrity" && -d "$tree" ]] || ir53_die "prepared release is incomplete"
  grep -q '"state": "PREPARED"' "$manifest" || ir53_die "release is not PREPARED"
  expected="$(sed -n 's/.*"integritySha256"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{64\}\)".*/\1/p' "$manifest" | head -n 1)"
  actual="$("$(ir53_node)" "$SCRIPT_DIR/release-integrity.mjs" --sha256 "$integrity")"
  [[ -n "$expected" && "$expected" == "$actual" ]] || ir53_die "integrity file does not match the manifest"
  "$(ir53_node)" "$SCRIPT_DIR/release-integrity.mjs" --verify "$tree" "$integrity"
}

ir53_failpoint() {
  local name=$1
  if [[ "${IR53_TEST_MODE:-}" == 1 && "${IR53_INJECT_FAILPOINT:-}" == "$name" ]]; then
    kill -9 "$BASHPID"
  fi
}

ir53_restore_test_injection() {
  if (( ISOLATED != 1 )); then
    return 0
  fi
  case "$LIVE" in
    /home/pi/MagicMirror/*) return 0 ;;
  esac
  if [[ "${IR53_ALLOW_INJECT:-}" != 1 ]]; then
    return 0
  fi
  if [[ "$IR53_SAVED_TEST_MODE" == 1 ]]; then
    export IR53_TEST_MODE=1
  fi
  if [[ -n "$IR53_SAVED_FAILPOINT" ]]; then
    export IR53_INJECT_FAILPOINT="$IR53_SAVED_FAILPOINT"
  fi
  unset IR53_ALLOW_INJECT
}

ir53_pm2() {
  local action=$1
  local target=$2
  case "$action" in
    stop|start)
      [[ "$target" == mm ]] || ir53_die "refusing pm2 $action $target"
      ;;
    pid)
      [[ "$target" == mm || "$target" == sonos ]] || ir53_die "refusing pm2 pid $target"
      ;;
    describe)
      [[ "$target" == mm ]] || ir53_die "refusing pm2 describe $target"
      ;;
    *) ir53_die "refusing pm2 action $action" ;;
  esac
  ir53_without_lock_fds "${IR53_PM2_BIN:-pm2}" "$action" "$target"
}

ir53_effective_data_dir() {
  local pm2_env="${STATE_DIR}/pm2.env"
  [[ -f "$pm2_env" ]] || pm2_env="/dev/null"
  ir53_resolve_data_dir "$LIVE" "$pm2_env" "$LIVE/.env"
}

ir53_capture_to() {
  local out=$1
  local data
  data="$(ir53_effective_data_dir)"
  if [[ ! -d "$data" ]]; then
    printf '%s\n' '{"instances":[]}' >"$out"
    return 0
  fi
  "$(ir53_node)" "$SCRIPT_DIR/capture-playback-state.mjs" \
    --module-root "$SCRIPT_DIR/.." \
    --data-dir "$data" >"$out"
}

ir53_require_compatible() {
  local file=$1
  if grep -q '"schemaStatus":"incompatible"' "$file"; then
    ir53_die "incompatible persistence schema; refusing reset"
  fi
}

ir53_write_record() {
  local previous transaction payload
  if [[ -f "$STATE_DIR/deployment.json" ]]; then
    TRANSACTION_ID="$(ir53_auth_field "$STATE_DIR/deployment.json" transactionId)"
    return 0
  fi
  previous="$(ir53_read_installed_version "$LIVE")"
  transaction="$("$(ir53_node)" -e 'process.stdout.write(require("node:crypto").randomBytes(16).toString("hex"))')"
  TRANSACTION_ID="$transaction"
  payload="$("$(ir53_node)" -e 'process.stdout.write(JSON.stringify({deploymentId:process.argv[1],commit:process.argv[2],transactionId:process.argv[3],previousIdentity:process.argv[4]}))' \
    "$DEPLOYMENT_ID" "$COMMIT" "$transaction" "$previous")"
  printf '%s\n' "$payload" | ir53_durable atomic-write "$STATE_DIR/deployment.json" >/dev/null
}

ir53_require_same_release() {
  local record="$STATE_DIR/deployment.json"
  local recorded_id recorded_commit
  [[ -f "$record" ]] || return 0
  recorded_id="$(sed -n 's/.*"deploymentId"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$record" | head -n 1)"
  recorded_commit="$(sed -n 's/.*"commit"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{40\}\)".*/\1/p' "$record" | head -n 1)"
  [[ "$recorded_id" == "$DEPLOYMENT_ID" ]] || ir53_die "resume requires the original deployment id"
  [[ "$recorded_commit" == "$COMMIT" ]] || ir53_die "resume requires the original release"
}

ir53_write_blocking_marker() {
  local marker="$STATE_DIR/blocking"
  local current
  if [[ -e "$marker" || -L "$marker" ]]; then
    [[ ! -L "$marker" && -f "$marker" ]] || ir53_die "blocking marker is not a regular file"
    current="$(tr -d '[:space:]' <"$marker")"
    [[ "$current" == "$DEPLOYMENT_ID" ]] || ir53_die "blocking marker belongs to another deployment"
    return 0
  fi
  printf '%s\n' "$DEPLOYMENT_ID" | ir53_durable atomic-write "$marker" >/dev/null
}

ir53_restore_one() {
  local backup=$1
  local name=$2
  local src="$backup/$name"
  local dst="$LIVE/$name"
  local op="runtime-${name}-${DEPLOYMENT_ID}"
  local phase
  phase="$(ir53_journal_last_phase "$op")"
  if [[ -z "$phase" && ! -e "$src" && ! -L "$src" ]]; then
    return 0
  fi
  if [[ -z "$phase" ]] && ir53_runtime_is_external "$src" "$backup"; then
    return 0
  fi
  if [[ -z "$phase" && (-e "$dst" || -L "$dst") ]]; then
    ir53_die "refusing to overwrite runtime path: $dst"
  fi
  ir53_rename_journaled "$src" "$dst" "$op"
}

ir53_step_preflight() {
  ir53_lock_assert
  ir53_verify_release_tree
  ir53_write_record
  ir53_failpoint before-marker
  ir53_write_blocking_marker
  ir53_failpoint after-marker
  ir53_verify_pm2_guard "$GUARD_PROOF" "$LIVE" "$STATE_DIR/blocking"
  ir53_write_state "$STATE_DIR" PREFLIGHT_PASSED
}

ir53_step_stop() {
  local before_sonos after_sonos pid
  ir53_failpoint before-stop
  before_sonos="$(ir53_pm2 pid sonos | tr -d '[:space:]')"
  ir53_run_timeout 120 ir53_pm2 stop mm
  pid="$(ir53_pm2 pid mm | tr -d '[:space:]')"
  if [[ -n "$pid" && "$pid" != 0 ]]; then
    ir53_die "writers still running after pm2 stop"
  fi
  ir53_failpoint after-stop
  after_sonos="$(ir53_pm2 pid sonos | tr -d '[:space:]')"
  ir53_classify_pid_change sonos "$before_sonos" "$after_sonos" no >/dev/null
  ir53_log_offset "$LOG_FILE" >"$STATE_DIR/log.offset"
  ir53_capture_to "$STATE_DIR/capture-prestop.json"
  ir53_require_compatible "$STATE_DIR/capture-prestop.json"
  ir53_write_state "$STATE_DIR" SERVICE_STOPPED
}

ir53_step_capture() {
  ir53_capture_to "$STATE_DIR/capture-before.json"
  ir53_require_compatible "$STATE_DIR/capture-before.json"
  if [[ -f "$STATE_DIR/capture-prestop.json" ]]; then
    ir53_require_compatible "$STATE_DIR/capture-prestop.json"
  fi
  ir53_write_state "$STATE_DIR" STATE_CAPTURED
}

ir53_step_backup() {
  local dest="$BACKUP_ROOT/$DEPLOYMENT_ID"
  local op="backup-$DEPLOYMENT_ID"
  local phase
  phase="$(ir53_journal_last_phase "$op")"
  mkdir -p "$BACKUP_ROOT"
  if [[ -z "$phase" && ! -e "$LIVE" && ! -L "$LIVE" ]]; then
    ir53_die "ambiguous backup state for $DEPLOYMENT_ID"
  fi
  ir53_failpoint before-backup
  ir53_rename_journaled "$LIVE" "$dest" "$op"
  ir53_failpoint after-backup
  [[ "$(ir53_journal_last_phase "$op")" == DONE ]] || ir53_die "backup journal is incomplete"
  ir53_write_state "$STATE_DIR" BACKUP_CREATED
}

ir53_step_activate() {
  local tree="$STAGING/tree"
  local op="activate-$DEPLOYMENT_ID"
  local phase
  phase="$(ir53_journal_last_phase "$op")"
  if [[ -z "$phase" ]]; then
    ir53_verify_release_tree
  fi
  if [[ -z "$phase" && ! -e "$tree" && ! -L "$tree" ]]; then
    ir53_die "ambiguous activation state for $DEPLOYMENT_ID"
  fi
  ir53_failpoint before-activate
  ir53_rename_journaled "$tree" "$LIVE" "$op"
  ir53_failpoint after-activate
  [[ "$(ir53_journal_last_phase "$op")" == DONE ]] || ir53_die "activation journal is incomplete"
  ir53_write_state "$STATE_DIR" RELEASE_ACTIVATED
}

ir53_step_restore() {
  local backup="$BACKUP_ROOT/$DEPLOYMENT_ID"
  local name
  ir53_failpoint before-restore
  ir53_record_retained "$backup" "$STATE_DIR/retained-in-backup.txt"
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    ir53_restore_one "$backup" "$name"
  done < <(ir53_runtime_names)
  ir53_failpoint after-restore
  ir53_write_state "$STATE_DIR" RUNTIME_DATA_RESTORED
}

ir53_step_start() {
  ir53_lock_assert
  [[ -n "$TRANSACTION_ID" ]] || TRANSACTION_ID="$(ir53_auth_field "$STATE_DIR/deployment.json" transactionId)"
  ir53_publish_pid_stamp "$STATE_DIR"
  ir53_failpoint before-start
  ir53_write_health_auth "$STATE_DIR/health-auth" "$DEPLOYMENT_ID" "$TRANSACTION_ID" SERVICE_STARTED "$LIVE" "$STATE_DIR"
  ir53_write_state "$STATE_DIR" SERVICE_STARTED
  local decision
  decision="$(bash "$SCRIPT_DIR/pm2-mm-guard.sh" --live "$LIVE" --blocking "$STATE_DIR/blocking" --health-auth "$STATE_DIR/health-auth" --deployment-id "$DEPLOYMENT_ID" --state-dir "$STATE_DIR" 2>/dev/null || true)"
  [[ "$decision" == allow-health ]] || ir53_die "guard refused the authorized health-check start"
  if ! ir53_run_timeout 120 ir53_pm2 start mm; then
    ir53_write_state "$STATE_DIR" ROLLBACK_REQUIRED
    rm -f "$STATE_DIR/health-auth"
    ir53_die "pm2 start mm failed"
  fi
  ir53_failpoint after-start
}

ir53_fail_health() {
  local reason=$1
  ir53_write_state "$STATE_DIR" ROLLBACK_REQUIRED
  rm -f "$STATE_DIR/health-auth"
  ir53_die "$reason"
}

ir53_step_health() {
  local offset deadline elapsed pid
  offset="$(tr -d '[:space:]' <"$STATE_DIR/log.offset")"
  deadline="$(ir53_health_deadline_seconds "$LIVE")"
  elapsed=0
  while (( elapsed <= deadline )); do
    pid="$(ir53_pm2 pid mm | tr -d '[:space:]')"
    if [[ -z "$pid" || "$pid" == 0 ]]; then
      ir53_fail_health "health check failed: mm process is not running"
    fi
    if ir53_log_has_new_marker "$LOG_FILE" "$offset" "$DISPLAY_MARKER"; then
      if ir53_capture_to "$STATE_DIR/capture-after.json"; then
        ir53_require_compatible "$STATE_DIR/capture-after.json"
        if "$(ir53_node)" "$SCRIPT_DIR/evaluate-health.mjs" \
          "$STATE_DIR/capture-before.json" "$STATE_DIR/capture-after.json" >/dev/null; then
          ir53_write_state "$STATE_DIR" HEALTHCHECK_PASSED
          [[ "$(ir53_read_state "$STATE_DIR")" == HEALTHCHECK_PASSED ]] || ir53_die "state write was not durable"
          rm -f "$STATE_DIR/health-auth"
          [[ ! -e "$STATE_DIR/health-auth" ]] || ir53_die "health authorization was not removed"
          return 0
        fi
      fi
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done
  ir53_fail_health "health check failed: no new display confirmation within ${deadline}s"
}

ir53_step_identity() {
  ir53_failpoint before-identity
  ir53_write_identity "$LIVE" "$COMMIT" "$DEPLOYMENT_ID" "$STATE_DIR"
}

ir53_step_commit() {
  ir53_lock_assert
  ir53_failpoint before-commit
  ir53_mark_committed "$STATE_DIR" "$LIVE" "$COMMIT"
  [[ "$(ir53_read_state "$STATE_DIR")" == COMMITTED ]] || ir53_die "state write was not durable"
  [[ "$(ir53_read_installed_version "$LIVE")" == "$COMMIT" ]] || ir53_die "terminal identity does not match COMMITTED"
  ir53_chain_commit_current "$BACKUP_ROOT" "$DEPLOYMENT_ID" "$COMMIT"
  ir53_failpoint after-commit
}

ir53_advance() {
  local state
  ir53_lock_assert
  state="$(ir53_read_state "$STATE_DIR")"
  case "$state" in
    NONE) ir53_step_preflight ;;
    PREFLIGHT_PASSED) ir53_step_stop ;;
    SERVICE_STOPPED) ir53_step_capture ;;
    STATE_CAPTURED) ir53_step_backup ;;
    BACKUP_CREATED) ir53_step_activate ;;
    RELEASE_ACTIVATED) ir53_step_restore ;;
    RUNTIME_DATA_RESTORED) ir53_step_start ;;
    SERVICE_STARTED) ir53_step_health ;;
    HEALTHCHECK_PASSED) ir53_step_identity ;;
    IDENTITY_WRITTEN) ir53_step_commit ;;
    ROLLBACK_REQUIRED)
      ir53_die "deployment $DEPLOYMENT_ID is ROLLBACK_REQUIRED; no further mutation will be attempted"
      ;;
    *) ir53_die "ambiguous deployment state: $state" ;;
  esac
}

ir53_allow_without_rollback
ir53_assert_transaction_layout "$LIVE" "$LOCK_FILE" "$STATE_DIR" "$BACKUP_ROOT"
[[ -f "$STAGING/manifest.json" ]] || ir53_die "prepared manifest is missing"
COMMIT="$(ir53_manifest_commit)"
[[ -n "$COMMIT" ]] || ir53_die "prepared manifest has no commit"
ir53_restore_test_injection

if (( DRY == 1 )); then
  ir53_verify_release_tree
  ir53_verify_pm2_guard "$GUARD_PROOF" "$LIVE" "$LOCK_FILE" files-only
  printf 'dry-run %s\n' "$COMMIT"
  exit 0
fi

mkdir -p "$STATE_DIR" "$(dirname "$LOCK_FILE")"
ir53_deploy_lock_acquire "$LOCK_FILE" "$LIVE"
trap 'ir53_deploy_lock_release || true' EXIT
trap 'ir53_deploy_lock_release || true; exit 130' INT
trap 'ir53_deploy_lock_release || true; exit 143' TERM
ir53_journal_init "$STATE_DIR/deploy-journal.log"
ir53_require_same_release
ir53_write_record
ir53_chain_open_current "$LIVE" "$BACKUP_ROOT" "$DEPLOYMENT_ID" "$TRANSACTION_ID"

for _step in 1 2 3 4 5 6 7 8 9 10 11 12; do
  if [[ "$(ir53_read_state "$STATE_DIR")" == COMMITTED ]]; then
    [[ "$(ir53_read_installed_version "$LIVE")" == "$COMMIT" ]] || ir53_die "terminal identity does not match COMMITTED"
    break
  fi
  ir53_advance
done

[[ "$(ir53_read_state "$STATE_DIR")" == COMMITTED ]] || ir53_die "deployment did not reach COMMITTED"
[[ "$(ir53_read_installed_version "$LIVE")" == "$COMMIT" ]] || ir53_die "terminal identity does not match COMMITTED"
ir53_chain_commit_current "$BACKUP_ROOT" "$DEPLOYMENT_ID" "$COMMIT"
rm -f "$STATE_DIR/blocking" "$STATE_DIR/health-auth"
[[ ! -e "$STATE_DIR/blocking" && ! -e "$STATE_DIR/health-auth" ]] || ir53_die "terminal cleanup was not completed"
printf '%s\n' "$COMMIT"

#!/usr/bin/env bash
# Roll back a release without starting a second runtime transaction.
# Productive use stays refused until a separate Gate 5 approval exists.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=release-common.sh
source "$SCRIPT_DIR/release-common.sh"

IR53_SAVED_TEST_MODE="${IR53_TEST_MODE:-}"
IR53_SAVED_FAILPOINT="${IR53_INJECT_FAILPOINT:-}"
IR53_SAVED_IO="${IR53_INJECT_IO:-}"
unset IR53_TEST_MODE
unset IR53_INJECT_FAILPOINT
unset IR53_INJECT_IO

LIVE=""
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
PREVIOUS=0

usage() {
  cat <<'EOF'
usage: rollback-release.sh --live DIR --backup-root DIR --state-dir DIR
         --lock-file PATH --deployment-id ID --guard-proof FILE --log-file FILE
         --confirm [--previous] [--isolated-mock] [--dry-run]
         [--display-marker TEXT]
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --live) LIVE=${2:-}; shift 2 ;;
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
    --previous) PREVIOUS=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) ir53_die "unknown argument: $1" ;;
  esac
done

[[ -n "$LIVE" && -n "$BACKUP_ROOT" && -n "$STATE_DIR" && -n "$LOCK_FILE" ]] || ir53_die "paths are required"
[[ -n "$DEPLOYMENT_ID" && -n "$GUARD_PROOF" && -n "$LOG_FILE" ]] || ir53_die "id, guard proof and log are required"
[[ "$DEPLOYMENT_ID" =~ ^[A-Za-z0-9._-]+$ ]] || ir53_die "deployment id contains unsupported characters"
if (( DRY != 1 && CONFIRM != 1 )); then
  ir53_die "rollback requires --confirm"
fi
ir53_refuse_production "$LIVE" "$ISOLATED"
ir53_assert_transaction_layout "$LIVE" "$LOCK_FILE" "$STATE_DIR" "$BACKUP_ROOT"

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
  if [[ -n "$IR53_SAVED_IO" ]]; then
    export IR53_INJECT_IO="$IR53_SAVED_IO"
  fi
  unset IR53_ALLOW_INJECT
}

ir53_rollback_blocked() {
  local reason=$1
  printf '%s\n' "$reason" | ir53_durable atomic-write "$STATE_DIR/rollback-diagnosis.txt" >/dev/null
  ir53_write_state "$STATE_DIR" ROLLBACK_BLOCKED
  ir53_die "$reason"
}

ir53_require_known_deployment() {
  local record="$STATE_DIR/deployment.json"
  local recorded
  [[ -f "$record" ]] || ir53_die "no deployment record to roll back"
  recorded="$(ir53_auth_field "$record" deploymentId)"
  [[ "$recorded" == "$DEPLOYMENT_ID" ]] || ir53_die "rollback requires the original deployment id"
}

ir53_effective_data_dir() {
  local pm2_env="${STATE_DIR}/pm2.env"
  local candidate
  [[ -f "$pm2_env" ]] || pm2_env="/dev/null"
  if [[ -d "$LIVE" ]]; then
    candidate="$(ir53_resolve_data_dir "$LIVE" "$pm2_env" "$LIVE/.env")"
    if [[ -d "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  fi
  if [[ -d "$BACKUP_ROOT/$DEPLOYMENT_ID" ]]; then
    candidate="$(ir53_resolve_data_dir "$BACKUP_ROOT/$DEPLOYMENT_ID" "$pm2_env" "$BACKUP_ROOT/$DEPLOYMENT_ID/.env")"
    if [[ -d "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  fi
  printf '%s\n' "$LIVE/data"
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
    *) ir53_die "refusing pm2 action $action" ;;
  esac
  ir53_without_lock_fds "${IR53_PM2_BIN:-pm2}" "$action" "$target"
}

ir53_stop_writers() {
  local before_sonos after_sonos pid
  before_sonos="$(ir53_pm2 pid sonos | tr -d '[:space:]')"
  if ! ir53_run_timeout 120 ir53_pm2 stop mm; then
    ir53_rollback_blocked "pm2 stop mm failed"
  fi
  pid="$(ir53_pm2 pid mm | tr -d '[:space:]')"
  if [[ -n "$pid" && "$pid" != 0 ]]; then
    ir53_rollback_blocked "writers still running after pm2 stop"
  fi
  after_sonos="$(ir53_pm2 pid sonos | tr -d '[:space:]')"
  ir53_classify_pid_change sonos "$before_sonos" "$after_sonos" no >/dev/null
}

ir53_move_runtime_back() {
  local from=$1
  local to=$2
  local name src dst op phase
  ir53_failpoint before-runtime
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    src="$from/$name"
    dst="$to/$name"
    op="rollback-runtime-${name}-${DEPLOYMENT_ID}"
    phase="$(ir53_journal_last_phase "$op")"
    if [[ -z "$phase" && ! -e "$src" && ! -L "$src" ]]; then
      continue
    fi
    if [[ -z "$phase" ]] && ir53_runtime_is_external "$src" "$from"; then
      continue
    fi
    if [[ -z "$phase" && (-e "$dst" || -L "$dst") ]]; then
      ir53_rollback_blocked "refusing to overwrite runtime path: $dst"
    fi
    ir53_rename_journaled "$src" "$dst" "$op"
  done < <(ir53_runtime_names)
  ir53_failpoint after-runtime
}

ir53_check_compat() {
  local data previous err=""
  previous="$BACKUP_ROOT/$DEPLOYMENT_ID"
  # Use the effective DATA_DIR (absolute external paths included), not only
  # module-local live/data. Always invoke so previous-tree schema is checked.
  data="$(ir53_effective_data_dir)"
  if [[ ! -d "$previous" ]]; then
    previous="$LIVE"
  fi
  if ! err="$("$(ir53_node)" "$SCRIPT_DIR/rollback-compat.mjs" "$data" "$previous" 2>&1)"; then
    ir53_rollback_blocked "${err:-current runtime is not compatible with the previous release}"
  fi
}

ir53_step_preflight() {
  local state
  state="$(ir53_read_state "$STATE_DIR")"
  if [[ "$state" == COMMITTED && "$PREVIOUS" != 1 ]]; then
    ir53_die "committed deployment requires --previous"
  fi
  if [[ "$PREVIOUS" == 1 && "$state" == COMMITTED && ! -d "$BACKUP_ROOT/$DEPLOYMENT_ID" ]]; then
    ir53_rollback_blocked "previous release backup is missing"
  fi
  if [[ -f "$STATE_DIR/blocking" ]]; then
    [[ "$(tr -d '[:space:]' <"$STATE_DIR/blocking")" == "$DEPLOYMENT_ID" ]] || ir53_die "blocking marker belongs to another deployment"
  else
    printf '%s\n' "$DEPLOYMENT_ID" | ir53_durable atomic-write "$STATE_DIR/blocking" >/dev/null
  fi
  ir53_verify_pm2_guard "$GUARD_PROOF" "$LIVE" "$STATE_DIR/blocking"
  ir53_check_compat
  ir53_write_state "$STATE_DIR" ROLLBACK_PREFLIGHT_PASSED
}

ir53_step_stop() {
  ir53_failpoint before-stop
  ir53_stop_writers
  ir53_failpoint after-stop
  ir53_log_offset "$LOG_FILE" >"$STATE_DIR/rollback-log.offset"
  ir53_write_state "$STATE_DIR" ROLLBACK_SERVICE_STOPPED
}

ir53_step_capture() {
  ir53_capture_to "$STATE_DIR/rollback-before.json"
  if grep -q '"schemaStatus":"incompatible"' "$STATE_DIR/rollback-before.json"; then
    ir53_rollback_blocked "incompatible persistence schema; refusing reset"
  fi
  ir53_write_state "$STATE_DIR" ROLLBACK_STATE_CAPTURED
}

ir53_step_trees() {
  local previous="$BACKUP_ROOT/$DEPLOYMENT_ID"
  local failed="$BACKUP_ROOT/${DEPLOYMENT_ID}.failed"
  if [[ -d "$previous" ]]; then
    ir53_record_retained "$previous" "$STATE_DIR/retained-in-previous.txt"
  fi
  local archive_op="rollback-archive-$DEPLOYMENT_ID"
  local restore_op="rollback-restore-$DEPLOYMENT_ID"
  local archive_phase restore_phase
  archive_phase="$(ir53_journal_last_phase "$archive_op")"
  restore_phase="$(ir53_journal_last_phase "$restore_op")"
  if [[ -d "$LIVE" && -d "$previous" ]]; then
    ir53_move_runtime_back "$LIVE" "$previous"
  fi
  # A completed archive must not be re-validated as if LIVE were still the
  # source: a later restore legitimately recreates LIVE under the same path.
  local current_state
  current_state="$(ir53_read_state "$STATE_DIR")"
  if [[ "$archive_phase" == DONE ]]; then
    [[ -e "$failed" || -L "$failed" ]] || ir53_rollback_blocked "archived release missing after DONE"
    case "$current_state" in
      FAILED_RELEASE_ARCHIVED|PREVIOUS_RELEASE_RESTORED|ROLLBACK_RUNTIME_RESTORED) ;;
      *)
        ir53_write_state "$STATE_DIR" FAILED_RELEASE_ARCHIVED
        current_state=FAILED_RELEASE_ARCHIVED
        ;;
    esac
  elif [[ -n "$archive_phase" || (-e "$LIVE" && -d "$previous") ]]; then
    ir53_failpoint before-archive
    ir53_rename_journaled "$LIVE" "$failed" "$archive_op"
    ir53_failpoint after-archive
    [[ "$(ir53_journal_last_phase "$archive_op")" == DONE ]] || ir53_rollback_blocked "archive journal is incomplete"
    ir53_write_state "$STATE_DIR" FAILED_RELEASE_ARCHIVED
    current_state=FAILED_RELEASE_ARCHIVED
  fi
  if [[ "$restore_phase" == DONE ]]; then
    [[ -d "$LIVE" ]] || ir53_rollback_blocked "restored live missing after DONE"
    case "$current_state" in
      PREVIOUS_RELEASE_RESTORED|ROLLBACK_RUNTIME_RESTORED) ;;
      *)
        ir53_write_state "$STATE_DIR" PREVIOUS_RELEASE_RESTORED
        current_state=PREVIOUS_RELEASE_RESTORED
        ;;
    esac
  elif [[ -n "$restore_phase" || (! -e "$LIVE" && -d "$previous") ]]; then
    ir53_failpoint before-restore
    ir53_rename_journaled "$previous" "$LIVE" "$restore_op"
    ir53_failpoint after-restore
    [[ "$(ir53_journal_last_phase "$restore_op")" == DONE ]] || ir53_rollback_blocked "restore journal is incomplete"
    ir53_write_state "$STATE_DIR" PREVIOUS_RELEASE_RESTORED
    current_state=PREVIOUS_RELEASE_RESTORED
  fi
  if [[ -d "$LIVE" ]]; then
    ir53_write_state "$STATE_DIR" ROLLBACK_RUNTIME_RESTORED
    return 0
  fi
  ir53_rollback_blocked "rollback tree positions are ambiguous"
}

ir53_step_start() {
  local transaction decision
  transaction="$(ir53_auth_field "$STATE_DIR/deployment.json" transactionId)"
  ir53_publish_pid_stamp "$STATE_DIR"
  ir53_failpoint before-auth
  ir53_write_health_auth "$STATE_DIR/health-auth" "$DEPLOYMENT_ID" "$transaction" ROLLBACK_SERVICE_STARTED "$LIVE" "$STATE_DIR"
  ir53_write_state "$STATE_DIR" ROLLBACK_SERVICE_STARTED
  decision="$(bash "$SCRIPT_DIR/pm2-mm-guard.sh" --live "$LIVE" --blocking "$STATE_DIR/blocking" --health-auth "$STATE_DIR/health-auth" --deployment-id "$DEPLOYMENT_ID" --state-dir "$STATE_DIR" 2>/dev/null || true)"
  [[ "$decision" == allow-health ]] || ir53_rollback_blocked "guard refused the authorized rollback start"
  if ! ir53_run_timeout 120 ir53_pm2 start mm; then
    ir53_write_state "$STATE_DIR" ROLLBACK_BLOCKED
    printf '%s\n' "pm2 start mm failed" | ir53_durable atomic-write "$STATE_DIR/rollback-diagnosis.txt" >/dev/null
    rm -f "$STATE_DIR/health-auth"
    ir53_die "pm2 start mm failed"
  fi
  ir53_failpoint after-start
}

ir53_fail_health() {
  local reason=$1
  ir53_write_state "$STATE_DIR" ROLLBACK_BLOCKED
  printf '%s\n' "$reason" | ir53_durable atomic-write "$STATE_DIR/rollback-diagnosis.txt" >/dev/null
  rm -f "$STATE_DIR/health-auth"
  ir53_die "$reason"
}

ir53_step_health() {
  local offset deadline elapsed pid
  offset="$(tr -d '[:space:]' <"$STATE_DIR/rollback-log.offset")"
  deadline="$(ir53_health_deadline_seconds "$LIVE")"
  elapsed=0
  while (( elapsed <= deadline )); do
    pid="$(ir53_pm2 pid mm | tr -d '[:space:]')"
    if [[ -z "$pid" || "$pid" == 0 ]]; then
      ir53_fail_health "rollback health check failed: mm process is not running"
    fi
    if ir53_log_has_new_marker "$LOG_FILE" "$offset" "$DISPLAY_MARKER"; then
      if ir53_capture_to "$STATE_DIR/rollback-after.json"; then
        if "$(ir53_node)" "$SCRIPT_DIR/evaluate-health.mjs" \
          "$STATE_DIR/rollback-before.json" "$STATE_DIR/rollback-after.json" >/dev/null; then
          ir53_write_state "$STATE_DIR" ROLLBACK_HEALTHCHECK_PASSED
          [[ "$(ir53_read_state "$STATE_DIR")" == ROLLBACK_HEALTHCHECK_PASSED ]] || ir53_die "state write was not durable"
          rm -f "$STATE_DIR/health-auth"
          [[ ! -e "$STATE_DIR/health-auth" ]] || ir53_die "health authorization was not removed"
          return 0
        fi
      fi
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done
  ir53_fail_health "rollback health check failed: no new display confirmation within ${deadline}s"
}

ir53_step_identity() {
  local previous payload provenance
  previous="$(ir53_auth_field "$STATE_DIR/deployment.json" previousIdentity)"
  if [[ "$previous" != UNKNOWN && ! "$previous" =~ ^[0-9a-f]{40}$ ]]; then
    ir53_rollback_blocked "previous identity is not a verified commit or UNKNOWN"
  fi
  if [[ "$previous" == UNKNOWN ]]; then
    provenance="absent-before-deployment"
  else
    provenance="restored-previous-release"
  fi
  ir53_failpoint before-identity
  payload="$("$(ir53_node)" -e 'process.stdout.write(JSON.stringify({deploymentId:process.argv[1],commit:process.argv[2],provenance:process.argv[3],state:"ROLLBACK_IDENTITY_RESTORED"}))' \
    "$DEPLOYMENT_ID" "$previous" "$provenance")"
  printf '%s\n' "$payload" | ir53_durable atomic-write "$LIVE/.release-identity.json" >/dev/null
  [[ "$(ir53_read_installed_version "$LIVE")" == "$previous" ]] || ir53_die "rollback identity verification failed"
  ir53_failpoint after-identity
  ir53_write_state "$STATE_DIR" ROLLBACK_IDENTITY_RESTORED
}

ir53_step_terminal() {
  local previous
  ir53_failpoint before-terminal
  previous="$(ir53_auth_field "$STATE_DIR/deployment.json" previousIdentity)"
  ir53_write_state "$STATE_DIR" ROLLED_BACK
  [[ "$(ir53_read_state "$STATE_DIR")" == ROLLED_BACK ]] || ir53_die "state write was not durable"
  [[ "$(ir53_read_installed_version "$LIVE")" == "$previous" ]] || ir53_die "terminal identity does not match ROLLED_BACK"
  ir53_chain_rollback_current "$BACKUP_ROOT" "$DEPLOYMENT_ID"
  ir53_failpoint after-terminal
}

ir53_advance() {
  local state
  ir53_lock_assert
  state="$(ir53_read_state "$STATE_DIR")"
  case "$state" in
    ROLLBACK_BLOCKED)
      ir53_die "rollback is blocked: $(tr -d '\n' <"$STATE_DIR/rollback-diagnosis.txt")"
      ;;
    ROLLED_BACK) ;;
    ROLLBACK_PREFLIGHT_PASSED) ir53_step_stop ;;
    ROLLBACK_SERVICE_STOPPED) ir53_step_capture ;;
    ROLLBACK_STATE_CAPTURED|FAILED_RELEASE_ARCHIVED|PREVIOUS_RELEASE_RESTORED) ir53_step_trees ;;
    ROLLBACK_RUNTIME_RESTORED) ir53_step_start ;;
    ROLLBACK_SERVICE_STARTED) ir53_step_health ;;
    ROLLBACK_HEALTHCHECK_PASSED) ir53_step_identity ;;
    ROLLBACK_IDENTITY_RESTORED) ir53_step_terminal ;;
    PREFLIGHT_PASSED|SERVICE_STOPPED|STATE_CAPTURED|BACKUP_CREATED|RELEASE_ACTIVATED|RUNTIME_DATA_RESTORED|SERVICE_STARTED|HEALTHCHECK_PASSED|IDENTITY_WRITTEN|COMMITTED|ROLLBACK_REQUIRED)
      ir53_step_preflight
      ;;
    *) ir53_die "ambiguous rollback state: $state" ;;
  esac
}

ir53_restore_test_injection
ir53_require_tooling "$LIVE"
ir53_require_known_deployment
if (( DRY == 1 )); then
  ir53_verify_pm2_guard "$GUARD_PROOF" "$LIVE" "$LOCK_FILE" files-only
  printf 'dry-run rollback %s\n' "$DEPLOYMENT_ID"
  exit 0
fi

mkdir -p "$STATE_DIR" "$(dirname "$LOCK_FILE")"
ir53_deploy_lock_acquire "$LOCK_FILE" "$LIVE"
trap 'ir53_deploy_lock_release || true' EXIT
trap 'ir53_deploy_lock_release || true; exit 130' INT
trap 'ir53_deploy_lock_release || true; exit 143' TERM
if [[ -e "$STATE_DIR/transaction-handoff.json" || -L "$STATE_DIR/transaction-handoff.json" ]]; then
  ir53_die "transaction handoff is pending"
fi
ir53_journal_init "$STATE_DIR/rollback-journal.log"
if [[ "$(ir53_read_state "$STATE_DIR")" == ROLLED_BACK ]]; then
  [[ "$(ir53_canonical "$LIVE")" == "$(ir53_auth_field "$(ir53_chain_path "$BACKUP_ROOT")" livePath)" ]] || ir53_die "chain live path mismatch"
else
  ir53_chain_assert_current "$LIVE" "$DEPLOYMENT_ID" "$BACKUP_ROOT"
fi

for _step in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16; do
  if [[ "$(ir53_read_state "$STATE_DIR")" == ROLLED_BACK ]]; then
    break
  fi
  ir53_advance
done

[[ "$(ir53_read_state "$STATE_DIR")" == ROLLED_BACK ]] || ir53_die "rollback did not reach ROLLED_BACK"
previous_identity="$(ir53_auth_field "$STATE_DIR/deployment.json" previousIdentity)"
[[ "$(ir53_read_installed_version "$LIVE")" == "$previous_identity" ]] || ir53_die "terminal identity does not match ROLLED_BACK"
ir53_chain_rollback_current "$BACKUP_ROOT" "$DEPLOYMENT_ID"
rm -f "$STATE_DIR/blocking" "$STATE_DIR/health-auth"
[[ ! -e "$STATE_DIR/blocking" && ! -e "$STATE_DIR/health-auth" ]] || ir53_die "terminal cleanup was not completed"
printf '%s\n' "$previous_identity"

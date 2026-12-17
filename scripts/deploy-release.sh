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
    if [[ -n "${IR53_FAILPOINT_MARKER:-}" ]]; then
      printf '%s\n' "$name" >"$IR53_FAILPOINT_MARKER"
    fi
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

ir53_handoff_file() {
  printf '%s\n' "$STATE_DIR/transaction-handoff.json"
}

ir53_handoff_field() {
  local field=$1
  local file
  file="$(ir53_handoff_file)"
  [[ -f "$file" ]] || return 1
  sed -n "s/.*\"$field\"[[:space:]]*:[[:space:]]*\"\\([^\"]*\\)\".*/\\1/p" "$file" | head -n 1
}

ir53_handoff_io_fail() {
  local name=$1
  if [[ "${IR53_TEST_MODE:-}" == 1 && "${IR53_INJECT_FAILPOINT:-}" == "io-$name" ]]; then
    printf 'injected handoff io failure: %s\n' "$name" >&2
    return 1
  fi
  return 0
}

ir53_handoff_write() {
  local phase=$1
  local previous_id=$2
  local previous_state=$3
  local payload
  ir53_lock_assert || return $?
  payload="$("$(ir53_node)" -e 'process.stdout.write(JSON.stringify({
    phase: process.argv[1],
    previousDeploymentId: process.argv[2],
    previousState: process.argv[3],
    nextDeploymentId: process.argv[4],
    nextCommit: process.argv[5],
    nextTransactionId: process.argv[6]
  }))' "$phase" "$previous_id" "$previous_state" "$DEPLOYMENT_ID" "$COMMIT" "$TRANSACTION_ID")" || return $?
  printf '%s\n' "$payload" | ir53_durable atomic-write "$(ir53_handoff_file)" >/dev/null || return $?
}

ir53_handoff_clear() {
  local file
  file="$(ir53_handoff_file)"
  [[ -e "$file" || -L "$file" ]] || return 0
  ir53_lock_assert || return $?
  ir53_handoff_io_fail clear || return $?
  rm -f -- "$file" || return $?
  [[ ! -e "$file" && ! -L "$file" ]] || ir53_die "handoff record was not removed"
  ir53_handoff_io_fail clear-fsync || return $?
  # Directory fsync is required on Linux; durable-io enforces platform policy.
  ir53_durable fsync "$STATE_DIR" >/dev/null || return $?
}

ir53_create_deployment_record() {
  local previous payload
  previous="$(ir53_read_installed_version "$LIVE")" || return $?
  if [[ -z "$TRANSACTION_ID" ]]; then
    TRANSACTION_ID="$("$(ir53_node)" -e 'process.stdout.write(require("node:crypto").randomBytes(16).toString("hex"))')" || return $?
  fi
  payload="$("$(ir53_node)" -e 'process.stdout.write(JSON.stringify({deploymentId:process.argv[1],commit:process.argv[2],transactionId:process.argv[3],previousIdentity:process.argv[4]}))' \
    "$DEPLOYMENT_ID" "$COMMIT" "$TRANSACTION_ID" "$previous")" || return $?
  ir53_handoff_io_fail record || return $?
  printf '%s\n' "$payload" | ir53_durable atomic-write "$STATE_DIR/deployment.json" >/dev/null || return $?
}

ir53_archive_fsync() {
  local src=$1
  local dest=$2
  ir53_handoff_io_fail archive-fsync || return $?
  ir53_fsync_moved "$src" "$dest" || return $?
}

ir53_archive_deploy_journal() {
  local journal="$STATE_DIR/deploy-journal.log"
  local previous_id dest
  previous_id="$(ir53_handoff_field previousDeploymentId)" || ir53_die "journal archive has no handoff provenance"
  [[ -n "$previous_id" ]] || ir53_die "journal archive has no handoff provenance"
  dest="$STATE_DIR/deploy-journal.${previous_id}.log"
  ir53_lock_assert || return $?
  if [[ -L "$journal" || -L "$dest" ]]; then
    ir53_die "journal archive path is a symlink"
  fi
  if [[ -e "$dest" && -e "$journal" ]]; then
    ir53_die "ambiguous journal archive"
  fi
  if [[ -e "$dest" ]]; then
    [[ -f "$dest" ]] || ir53_die "journal archive is not a regular file"
    [[ ! -e "$journal" ]] || ir53_die "ambiguous journal archive"
    # Rename already happened. Finish the durable fsync before phase advance.
    ir53_archive_fsync "$journal" "$dest" || return $?
    return 0
  fi
  [[ -f "$journal" ]] || ir53_die "journal archive evidence is missing"
  ir53_reject_symlink_components "$journal" || return $?
  ir53_reject_symlink_components "$(dirname "$dest")" || return $?
  command mv -- "$journal" "$dest" || return $?
  [[ ! -e "$journal" && -f "$dest" ]] || ir53_die "journal archive rename validation failed"
  ir53_failpoint before-handoff-archive-fsync
  ir53_archive_fsync "$journal" "$dest" || return $?
}

ir53_handoff_step_archive() {
  local phase previous_id previous_state
  phase="$(ir53_handoff_field phase)" || return $?
  [[ "$phase" == intent ]] || return 0
  previous_id="$(ir53_handoff_field previousDeploymentId)" || return $?
  previous_state="$(ir53_handoff_field previousState)" || return $?
  ir53_failpoint before-handoff-archive
  ir53_archive_deploy_journal || return $?
  ir53_failpoint before-handoff-archive-phase
  ir53_handoff_io_fail phase-archive || return $?
  ir53_handoff_write journal-archived "$previous_id" "$previous_state" || return $?
  ir53_failpoint after-handoff-archive
}

ir53_handoff_step_record() {
  local phase previous_id previous_state
  phase="$(ir53_handoff_field phase)" || return $?
  [[ "$phase" == journal-archived ]] || return 0
  previous_id="$(ir53_handoff_field previousDeploymentId)" || return $?
  previous_state="$(ir53_handoff_field previousState)" || return $?
  ir53_failpoint before-handoff-record
  ir53_create_deployment_record || return $?
  ir53_handoff_io_fail phase-record || return $?
  ir53_handoff_write record-written "$previous_id" "$previous_state" || return $?
  ir53_failpoint after-handoff-record
}

ir53_handoff_step_state() {
  local phase previous_id previous_state
  phase="$(ir53_handoff_field phase)" || return $?
  [[ "$phase" == record-written ]] || return 0
  previous_id="$(ir53_handoff_field previousDeploymentId)" || return $?
  previous_state="$(ir53_handoff_field previousState)" || return $?
  ir53_failpoint before-handoff-state-clear
  ir53_handoff_io_fail state || return $?
  ir53_write_state "$STATE_DIR" NONE || return $?
  [[ "$(ir53_read_state "$STATE_DIR")" == NONE ]] || ir53_die "handoff state clear was not durable"
  ir53_handoff_io_fail phase-state || return $?
  ir53_handoff_write state-cleared "$previous_id" "$previous_state" || return $?
  ir53_failpoint after-handoff-state-clear
}

ir53_handoff_step_finish() {
  local phase
  phase="$(ir53_handoff_field phase)" || return $?
  [[ "$phase" == state-cleared ]] || return 0
  ir53_failpoint before-handoff-complete
  ir53_handoff_clear || return $?
  ir53_failpoint after-handoff-complete
}

ir53_continue_handoff() {
  # Resume an explicit, transaction-bound handoff. Permission to leave a
  # terminal lifecycle comes only from the durable handoff record.
  ir53_lock_assert
  [[ -f "$(ir53_handoff_file)" ]] || ir53_die "transaction handoff record is missing"
  TRANSACTION_ID="$(ir53_handoff_field nextTransactionId)"
  [[ -n "$TRANSACTION_ID" ]] || ir53_die "handoff record has no transaction id"
  [[ "$(ir53_handoff_field nextDeploymentId)" == "$DEPLOYMENT_ID" ]] \
    || ir53_die "conflicting transaction handoff is pending"
  [[ "$(ir53_handoff_field nextCommit)" == "$COMMIT" ]] \
    || ir53_die "conflicting transaction handoff is pending"
  ir53_handoff_step_archive || return $?
  ir53_handoff_step_record || return $?
  ir53_handoff_step_state || return $?
  ir53_handoff_step_finish || return $?
  [[ ! -e "$(ir53_handoff_file)" ]] || ir53_die "transaction handoff did not complete"
}

ir53_require_terminal_chain() {
  local previous_id=$1
  local previous_state=$2
  local chain
  chain="$(ir53_chain_path "$BACKUP_ROOT")"
  [[ -f "$chain" && ! -L "$chain" ]] || ir53_die "terminal chain finalization is incomplete"
  "$(ir53_node)" -e '
const fs = require("node:fs");
const chain = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const id = process.argv[2];
const state = process.argv[3];
const entry = chain.entries && chain.entries[id];
if (chain.openId) process.exit(2);
if (!entry) process.exit(3);
if (state === "COMMITTED" && (chain.activeId !== id || entry.state !== "COMMITTED")) process.exit(4);
if (state === "ROLLED_BACK" && entry.state !== "ROLLED_BACK") process.exit(5);
if (state !== "COMMITTED" && state !== "ROLLED_BACK") process.exit(6);
' "$chain" "$previous_id" "$previous_state" || ir53_die "terminal chain finalization is incomplete"
}

ir53_handoff_preflight() {
  local journal previous_id dest
  journal="$STATE_DIR/deploy-journal.log"
  previous_id="$(ir53_auth_field "$STATE_DIR/deployment.json" deploymentId)" || return $?
  [[ -n "$previous_id" ]] || ir53_die "journal archive has no deployment id"
  dest="$STATE_DIR/deploy-journal.${previous_id}.log"
  if [[ -L "$journal" || -L "$dest" ]]; then
    ir53_die "journal archive path is a symlink"
  fi
  if [[ ! -f "$journal" ]]; then
    ir53_die "journal archive evidence is missing"
  fi
  if [[ -e "$dest" ]]; then
    ir53_die "journal archive already exists"
  fi
}

ir53_begin_next_transaction() {
  # Explicit handoff under the deployment lock:
  #   1) refuse unclean leftovers, historical ids, incomplete chains, archive collisions
  #   2) durable handoff intent bound to the next transaction
  #   3) archive journal (lock-preserving mv + durable fsync)
  #   4) durable-write the new deployment record
  #   5) durable-write lifecycle NONE
  #   6) durable-clear the handoff record
  local previous_id previous_state
  ir53_lock_assert || return $?
  [[ ! -e "$STATE_DIR/blocking" ]] || ir53_die "blocking marker remains from previous deployment"
  [[ ! -e "$STATE_DIR/health-auth" ]] || ir53_die "health authorization remains from previous deployment"
  previous_state="$(ir53_read_state "$STATE_DIR")" || return $?
  [[ "$previous_state" == COMMITTED || "$previous_state" == ROLLED_BACK ]] \
    || ir53_die "transaction handoff requires a terminal lifecycle state"
  previous_id="$(ir53_auth_field "$STATE_DIR/deployment.json" deploymentId)" || return $?
  ir53_reject_historical_deployment_id "$BACKUP_ROOT" "$DEPLOYMENT_ID" || return $?
  ir53_require_terminal_chain "$previous_id" "$previous_state" || return $?
  ir53_handoff_preflight || return $?
  TRANSACTION_ID="$("$(ir53_node)" -e 'process.stdout.write(require("node:crypto").randomBytes(16).toString("hex"))')" || return $?
  ir53_failpoint before-handoff-intent
  ir53_handoff_io_fail intent || return $?
  ir53_handoff_write intent "$previous_id" "$previous_state" || return $?
  ir53_failpoint after-handoff-intent
  ir53_continue_handoff || return $?
}

ir53_write_record() {
  if [[ -f "$STATE_DIR/deployment.json" ]]; then
    TRANSACTION_ID="$(ir53_auth_field "$STATE_DIR/deployment.json" transactionId)"
    return 0
  fi
  ir53_create_deployment_record
}

ir53_prepare_transaction() {
  # Resume via an explicit handoff record, return idempotently for the same
  # COMMITTED release, or start a new handoff after a terminal lifecycle.
  # Never discard a terminal lifecycle based solely on a LIVE/commit mismatch.
  local record="$STATE_DIR/deployment.json"
  local handoff state recorded_id recorded_commit
  ir53_lock_assert
  handoff="$(ir53_handoff_file)"
  state="$(ir53_read_state "$STATE_DIR")"
  if [[ -f "$handoff" ]]; then
    ir53_continue_handoff || return $?
    return 0
  fi
  if [[ ! -f "$record" ]]; then
    ir53_reject_historical_deployment_id "$BACKUP_ROOT" "$DEPLOYMENT_ID"
    ir53_create_deployment_record
    return 0
  fi
  recorded_id="$(sed -n 's/.*"deploymentId"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$record" | head -n 1)"
  recorded_commit="$(sed -n 's/.*"commit"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{40\}\)".*/\1/p' "$record" | head -n 1)"
  if [[ "$recorded_id" == "$DEPLOYMENT_ID" && "$recorded_commit" == "$COMMIT" ]]; then
    TRANSACTION_ID="$(ir53_auth_field "$record" transactionId)"
    if [[ "$state" == ROLLED_BACK ]]; then
      ir53_die "deployment id already used by a terminal transaction"
    fi
    return 0
  fi
  if [[ "$recorded_id" == "$DEPLOYMENT_ID" ]]; then
    ir53_die "deployment id already used by a terminal transaction"
  fi
  if [[ "$state" == COMMITTED || "$state" == ROLLED_BACK ]]; then
    ir53_begin_next_transaction || return $?
    return 0
  fi
  [[ "$recorded_id" == "$DEPLOYMENT_ID" ]] || ir53_die "resume requires the original deployment id"
  [[ "$recorded_commit" == "$COMMIT" ]] || ir53_die "resume requires the original release"
  TRANSACTION_ID="$(ir53_auth_field "$record" transactionId)"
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
ir53_require_tooling "$LIVE" "$STAGING"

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
ir53_prepare_transaction
ir53_journal_init "$STATE_DIR/deploy-journal.log"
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

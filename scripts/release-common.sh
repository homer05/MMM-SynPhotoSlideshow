#!/usr/bin/env bash
# Shared helpers for IR53 release preparation.
# Source this file. It does not stop PM2 or touch a live module.

if [[ -z "${BASH_VERSION:-}" ]]; then
  echo "release-common.sh requires bash" >&2
  exit 1
fi

ir53_die() {
  local message=$1
  printf 'ERROR: %s\n' "$message" >&2
  exit 1
}

ir53_log() {
  local message=$1
  local line
  line="$(date -u +%Y-%m-%dT%H:%M:%SZ) $message"
  printf '%s\n' "$line" >&2
  if [[ -n "${IR53_LOG_FILE:-}" ]]; then
    printf '%s\n' "$line" >>"$IR53_LOG_FILE"
  fi
}

ir53_node() {
  printf '%s\n' "${IR53_NODE:-node}"
}

# Resolve capture tooling from this worktree before any lock, journal, or PM2
# change. Staging and live node_modules are not consulted.
ir53_require_tooling() {
  local live=${1:-}
  local staging=${2:-}
  local root
  root="$(cd "$IR53_LIB_DIR/.." && pwd)"
  if [[ -n "$live" && -n "$staging" ]]; then
    "$(ir53_node)" "$IR53_LIB_DIR/tooling-preflight.mjs" \
      --control-root "$root" --live "$live" --staging "$staging" \
      || ir53_die "deployment tooling dependencies are incomplete"
    return 0
  fi
  if [[ -n "$live" ]]; then
    "$(ir53_node)" "$IR53_LIB_DIR/tooling-preflight.mjs" \
      --control-root "$root" --live "$live" \
      || ir53_die "deployment tooling dependencies are incomplete"
    return 0
  fi
  "$(ir53_node)" "$IR53_LIB_DIR/tooling-preflight.mjs" --control-root "$root" \
    || ir53_die "deployment tooling dependencies are incomplete"
}

ir53_durable() {
  # Mutating Node I/O inherits the deployment lock FD. Closing it here would
  # leave a rename unprotected if the parent is SIGKILLed mid-mutation.
  "$(ir53_node)" "$IR53_LIB_DIR/durable-io.mjs" "$@"
}

ir53_utc_now() {
  date -u +%Y-%m-%dT%H:%M:%SZ
}

ir53_json_escape() {
  local value=$1
  value=${value//\\/\\\\}
  value=${value//\"/\\\"}
  value=${value//$'\n'/\\n}
  printf '%s\n' "$value"
}

ir53_require_absolute() {
  local target=$1
  case "$target" in
    /*|[A-Za-z]:/*|[A-Za-z]:\\*) return 0 ;;
    *) ir53_die "path must be absolute: $target" ;;
  esac
}

ir53_path_has_symlink() {
  local cursor=$1
  while [[ "$cursor" != "/" && "$cursor" != "." && -n "$cursor" ]]; do
    if [[ -L "$cursor" ]]; then
      return 0
    fi
    cursor=$(dirname "$cursor")
    case "$cursor" in
      [A-Za-z]:) break ;;
    esac
  done
  return 1
}

ir53_reject_symlink_components() {
  if ir53_path_has_symlink "$1"; then
    ir53_die "symlink component refused: $1"
  fi
}

ir53_device_id() {
  local target=$1
  stat -c '%d' "$target"
}

ir53_same_device() {
  local left=$1
  local right=$2
  [[ "$(ir53_device_id "$left")" == "$(ir53_device_id "$right")" ]]
}

ir53_require_same_device() {
  local left=$1
  local right=$2
  if ! ir53_same_device "$left" "$right"; then
    ir53_die "different filesystems: $left and $right"
  fi
}

ir53_canonical() {
  local target=$1
  realpath -m "$target"
}

ir53_is_inside() {
  local child=$1
  local parent=$2
  local child_canon parent_canon
  child_canon="$(ir53_canonical "$child")"
  parent_canon="$(ir53_canonical "$parent")"
  case "$child_canon/" in
    "$parent_canon"/*) return 0 ;;
    *) return 1 ;;
  esac
}

ir53_free_kb() {
  local target=$1
  df -P -k "$target" | awk 'NR==2 {print $4}'
}

ir53_require_free_mb() {
  local target=$1
  local minimum_mb=$2
  local free_kb minimum_kb
  free_kb="$(ir53_free_kb "$target")"
  minimum_kb=$((minimum_mb * 1024))
  if (( free_kb < minimum_kb )); then
    ir53_die "insufficient free space: ${free_kb}KB < ${minimum_kb}KB"
  fi
}

ir53_lock_acquire() {
  # flock is not available in Git Bash. mkdir is the atomic equivalent.
  local lock_dir=$1
  local pid_file="$lock_dir/pid"
  if mkdir "$lock_dir" 2>/dev/null; then
    printf '%s\n' "$$" >"$pid_file"
    ir53_durable fsync "$pid_file" >/dev/null
    return 0
  fi
  ir53_die "deployment lock held: $lock_dir"
}

ir53_lock_release() {
  local lock_dir=$1
  local pid_file="$lock_dir/pid"
  if [[ -f "$pid_file" ]] && [[ "$(<"$pid_file")" == "$$" ]]; then
    rm -f "$pid_file"
    rmdir "$lock_dir"
  fi
}

ir53_journal_init() {
  local journal=$1
  IR53_JOURNAL=$journal
  mkdir -p "$(dirname "$journal")"
  if [[ ! -f "$journal" ]]; then
    : >"$journal"
    chmod 600 "$journal"
    ir53_durable fsync "$journal" >/dev/null
  fi
}

ir53_journal_append() {
  local phase=$1
  local op=$2
  local src=$3
  local dst=$4
  local op_id=$5
  local dev=${6:-}
  local ino=${7:-}
  local line
  line=$(printf '{"phase":"%s","op":"%s","opId":"%s","src":"%s","dst":"%s","dev":"%s","ino":"%s","at":"%s"}' \
    "$phase" "$op" "$op_id" "$(ir53_json_escape "$src")" "$(ir53_json_escape "$dst")" \
    "$(ir53_json_escape "$dev")" "$(ir53_json_escape "$ino")" "$(ir53_utc_now)")
  printf '%s\n' "$line" | ir53_durable append-line "$IR53_JOURNAL" >/dev/null
}

ir53_path_dev_ino() {
  local target=$1
  local dev ino
  dev="$(stat -c '%d' "$target" 2>/dev/null || true)"
  ino="$(stat -c '%i' "$target" 2>/dev/null || true)"
  printf '%s %s\n' "$dev" "$ino"
}

ir53_identity_matches() {
  local target=$1
  local dev=$2
  local ino=$3
  local actual_dev actual_ino
  [[ -n "$dev" && -n "$ino" && -e "$target" ]] || return 1
  actual_dev="$(stat -c '%d' "$target")"
  actual_ino="$(stat -c '%i' "$target")"
  [[ "$actual_dev" == "$dev" && "$actual_ino" == "$ino" ]]
}

ir53_failpoint_hit() {
  local name=$1
  [[ "${IR53_TEST_MODE:-}" == 1 && "${IR53_INJECT_FAILPOINT:-}" == "$name" ]]
}

ir53_write_intent() {
  local src=$1
  local dst=$2
  local op_id=$3
  local dev=$4
  local ino=$5
  if ir53_failpoint_hit intent-write; then
    IR53_INJECT_IO=fail ir53_journal_append INTENT rename "$src" "$dst" "$op_id" "$dev" "$ino" || return $?
    return 0
  fi
  ir53_journal_append INTENT rename "$src" "$dst" "$op_id" "$dev" "$ino" || return $?
}

ir53_write_done() {
  local src=$1
  local dst=$2
  local op_id=$3
  local dev=$4
  local ino=$5
  if ir53_failpoint_hit done-write; then
    IR53_INJECT_IO=fail ir53_journal_append DONE rename "$src" "$dst" "$op_id" "$dev" "$ino" || return $?
    return 0
  fi
  ir53_journal_append DONE rename "$src" "$dst" "$op_id" "$dev" "$ino" || return $?
}

ir53_fsync_moved() {
  local src=$1
  local dst=$2
  if ir53_failpoint_hit fsync-file; then
    IR53_INJECT_IO=fsync-file ir53_durable fsync-moved "$dst" "$src" >/dev/null || return $?
    return 0
  fi
  if ir53_failpoint_hit fsync-dir; then
    IR53_INJECT_IO=fsync-dir ir53_durable fsync-moved "$dst" "$src" >/dev/null || return $?
    return 0
  fi
  if ir53_failpoint_hit fsync-src-dir; then
    IR53_INJECT_IO=fsync-src-dir ir53_durable fsync-moved "$dst" "$src" >/dev/null || return $?
    return 0
  fi
  ir53_durable fsync-moved "$dst" "$src" >/dev/null || return $?
}

ir53_execute_recorded_rename() {
  local src=$1
  local dst=$2
  local op_id=$3
  local dev=$4
  local ino=$5
  local src_exists=0
  local dst_exists=0
  [[ -e "$src" || -L "$src" ]] && src_exists=1
  [[ -e "$dst" || -L "$dst" ]] && dst_exists=1
  if (( src_exists == 1 && dst_exists == 1 )); then
    ir53_die "ambiguous rename for $op_id"
  fi
  if (( src_exists == 0 && dst_exists == 0 )); then
    ir53_die "ambiguous rename for $op_id"
  fi
  if (( src_exists == 1 )); then
    ir53_identity_matches "$src" "$dev" "$ino" || ir53_die "rename source identity mismatch for $op_id"
    ir53_require_same_device "$(dirname "$src")" "$(dirname "$dst")"
    if ir53_failpoint_hit before-rename; then
      kill -9 "$BASHPID"
    fi
    ir53_lock_assert
    # Inherit the lock FD for the whole mv lifetime so a SIGKILL of the parent
    # cannot release the lock while the mutation is still running.
    command mv -- "$src" "$dst" || return $?
    [[ ! -e "$src" && -e "$dst" ]] || ir53_die "rename validation failed for $op_id"
    ir53_identity_matches "$dst" "$dev" "$ino" || ir53_die "rename destination identity mismatch for $op_id"
  fi
  if ! ir53_identity_matches "$dst" "$dev" "$ino"; then
    ir53_die "foreign rename target for $op_id"
  fi
  if ir53_failpoint_hit after-rename; then
    kill -9 "$BASHPID"
  fi
  ir53_lock_assert
  ir53_fsync_moved "$src" "$dst" || return $?
  if ir53_failpoint_hit after-dir-fsync; then
    kill -9 "$BASHPID"
  fi
  ir53_write_done "$src" "$dst" "$op_id" "$dev" "$ino" || return $?
}

ir53_rename_journaled() {
  local src=$1
  local dst=$2
  local op_id=$3
  local phase dev ino
  ir53_lock_assert
  ir53_reject_symlink_components "$src"
  ir53_reject_symlink_components "$(dirname "$dst")"
  phase="$(ir53_journal_last_phase "$op_id")"
  if [[ "$phase" == DONE ]]; then
    src="$(ir53_journal_field "$op_id" src)"
    dst="$(ir53_journal_field "$op_id" dst)"
    dev="$(ir53_journal_field "$op_id" dev)"
    ino="$(ir53_journal_field "$op_id" ino)"
    [[ ! -e "$src" && -e "$dst" ]] || ir53_die "ambiguous rename for $op_id"
    ir53_identity_matches "$dst" "$dev" "$ino" || ir53_die "foreign rename target for $op_id"
    return 0
  fi
  if [[ "$phase" == INTENT ]]; then
    src="$(ir53_journal_field "$op_id" src)"
    dst="$(ir53_journal_field "$op_id" dst)"
    dev="$(ir53_journal_field "$op_id" dev)"
    ino="$(ir53_journal_field "$op_id" ino)"
    [[ -n "$dev" && -n "$ino" ]] || ir53_die "rename intent has no identity for $op_id"
    ir53_execute_recorded_rename "$src" "$dst" "$op_id" "$dev" "$ino" || return $?
    return 0
  fi
  if [[ -n "$phase" ]]; then
    ir53_die "ambiguous rename journal for $op_id"
  fi
  if [[ -e "$dst" || -L "$dst" ]]; then
    ir53_die "refusing to overwrite existing path: $dst"
  fi
  if [[ ! -e "$src" && ! -L "$src" ]]; then
    ir53_die "rename source missing: $src"
  fi
  ir53_require_same_device "$(dirname "$src")" "$(dirname "$dst")"
  dev="$(stat -c '%d' "$src")"
  ino="$(stat -c '%i' "$src")"
  ir53_write_intent "$src" "$dst" "$op_id" "$dev" "$ino" || return $?
  ir53_execute_recorded_rename "$src" "$dst" "$op_id" "$dev" "$ino" || return $?
}

ir53_journal_last_phase() {
  local op_id=$1
  local phase=""
  local line id found
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" == \{*\} ]] || continue
    id=$(printf '%s\n' "$line" | sed -n 's/.*"opId":"\([^"]*\)".*/\1/p')
    found=$(printf '%s\n' "$line" | sed -n 's/.*"phase":"\([^"]*\)".*/\1/p')
    if [[ "$id" == "$op_id" ]]; then
      phase=$found
    fi
  done <"$IR53_JOURNAL"
  printf '%s\n' "$phase"
}

ir53_journal_field() {
  local op_id=$1
  local field=$2
  local line id value
  value=""
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" == \{*\} ]] || continue
    id=$(printf '%s\n' "$line" | sed -n 's/.*"opId":"\([^"]*\)".*/\1/p')
    if [[ "$id" == "$op_id" && "$line" == *'"phase":"INTENT"'* ]]; then
      value=$(printf '%s\n' "$line" | sed -n "s/.*\"$field\":\"\\([^\"]*\\)\".*/\\1/p")
    fi
  done <"$IR53_JOURNAL"
  printf '%s\n' "$value"
}

ir53_reconcile_rename() {
  local op_id=$1
  local phase src dst dev ino
  phase="$(ir53_journal_last_phase "$op_id")"
  src="$(ir53_journal_field "$op_id" src)"
  dst="$(ir53_journal_field "$op_id" dst)"
  dev="$(ir53_journal_field "$op_id" dev)"
  ino="$(ir53_journal_field "$op_id" ino)"
  if [[ "$phase" == DONE ]]; then
    if [[ ! -e "$src" && -e "$dst" ]] && ir53_identity_matches "$dst" "$dev" "$ino"; then
      printf 'consistent\n'
      return 0
    fi
    printf 'ambiguous\n'
    return 2
  fi
  if [[ "$phase" != INTENT ]]; then
    printf 'missing\n'
    return 2
  fi
  local src_exists=0 dst_exists=0
  [[ -e "$src" || -L "$src" ]] && src_exists=1
  [[ -e "$dst" || -L "$dst" ]] && dst_exists=1
  if (( src_exists == 1 && dst_exists == 0 )); then
    printf 'pending-intent\n'
    return 0
  fi
  if (( src_exists == 0 && dst_exists == 1 )); then
    if ! ir53_identity_matches "$dst" "$dev" "$ino"; then
      printf 'ambiguous\n'
      return 2
    fi
    ir53_lock_assert
    ir53_fsync_moved "$src" "$dst" || return $?
    ir53_write_done "$src" "$dst" "$op_id" "$dev" "$ino" || return $?
    printf 'recovered-done\n'
    return 0
  fi
  printf 'ambiguous\n'
  return 2
}

ir53_allowlisted_env_key() {
  case "$1" in
    IMAGE_CACHE_PATH|DATA_DIR|SLIDESHOW_SPEED|ELECTRON_ENABLE_GPU|PLAYBACK_MIGRATE_LEGACY_DATA) return 0 ;;
    *) return 1 ;;
  esac
}

ir53_env_file_value() {
  local file=$1
  local key=$2
  local line
  [[ -f "$file" ]] || return 1
  while IFS= read -r line || [[ -n "$line" ]]; do
    case "$line" in
      ''|\#*) continue ;;
    esac
    if [[ "$line" == "$key="* ]]; then
      printf '%s\n' "${line#"$key="}"
      return 0
    fi
  done <"$file"
  return 1
}

ir53_effective_env_value() {
  local key=$1
  local pm2_file=$2
  local dotenv_file=$3
  ir53_allowlisted_env_key "$key" || ir53_die "env key is not allowlisted"
  if ir53_env_file_value "$pm2_file" "$key"; then
    return 0
  fi
  ir53_env_file_value "$dotenv_file" "$key"
}

ir53_resolve_data_dir() {
  local module_root=$1
  local pm2_file=$2
  local dotenv_file=$3
  local configured=""
  configured="$(ir53_effective_env_value DATA_DIR "$pm2_file" "$dotenv_file" || true)"
  if [[ -z "$configured" ]]; then
    printf '%s\n' "$module_root/data"
    return 0
  fi
  case "$configured" in
    /*|[A-Za-z]:/*|[A-Za-z]:\\*) printf '%s\n' "$configured" ;;
    *) printf '%s\n' "$module_root/$configured" ;;
  esac
}

ir53_resolve_cache_dir() {
  local module_root=$1
  local pm2_file=$2
  local dotenv_file=$3
  local configured=""
  configured="$(ir53_effective_env_value IMAGE_CACHE_PATH "$pm2_file" "$dotenv_file" || true)"
  if [[ -n "$configured" ]]; then
    case "$configured" in
      /*|[A-Za-z]:/*|[A-Za-z]:\\*) printf '%s\n' "$configured" ;;
      *) printf '%s\n' "$module_root/$configured" ;;
    esac
    return 0
  fi
  printf '%s\n' "$(dirname "$(dirname "$module_root")")/.image-cache"
}

ir53_runtime_is_external() {
  local runtime_path=$1
  local module_root=$2
  if ir53_is_inside "$runtime_path" "$module_root"; then
    return 1
  fi
  return 0
}

ir53_staging_contaminated() {
  local tree=$1
  local name
  for name in .env img_cache .image-cache data photo_metadata.json playback-state.json catalog.json playback-journal.log; do
    if [[ -e "$tree/$name" || -L "$tree/$name" ]]; then
      return 0
    fi
  done
  return 1
}

ir53_run_timeout() {
  local seconds=$1
  shift
  "$@" &
  local pid=$!
  local elapsed=0
  while kill -0 "$pid" 2>/dev/null; do
    if (( elapsed >= seconds )); then
      kill -TERM "$pid" 2>/dev/null || true
      ir53_kill_tree "$pid"
      wait "$pid" 2>/dev/null || true
      return 124
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done
  local status=0
  wait "$pid" || status=$?
  return "$status"
}

ir53_normalize_remote() {
  local url=$1
  url=${url%/}
  url=${url%.git}
  printf '%s\n' "$url"
}

ir53_validate_remote() {
  local actual=$1
  local expected=$2
  if [[ "$(ir53_normalize_remote "$actual")" != "$(ir53_normalize_remote "$expected")" ]]; then
    ir53_die "remote does not match the expected repository"
  fi
}

ir53_full_sha() {
  local sha=$1
  if [[ ! "$sha" =~ ^[0-9a-f]{40}$ ]]; then
    ir53_die "ref did not resolve to a full commit"
  fi
  printf '%s\n' "$sha"
}

ir53_node_major() {
  local version
  version="$("$(ir53_node)" -v)"
  version=${version#v}
  printf '%s\n' "${version%%.*}"
}

ir53_require_node_major() {
  local expected=$1
  local actual
  actual="$(ir53_node_major)"
  if [[ "$actual" != "$expected" ]]; then
    ir53_die "node major $actual does not match required $expected"
  fi
}

ir53_classify_pid_change() {
  local name=$1
  local before=$2
  local after=$3
  local touched=$4
  if [[ "$before" == "$after" ]]; then
    printf 'unchanged\n'
    return 0
  fi
  if [[ "$touched" == yes ]]; then
    printf 'deployment-fault\n'
    return 1
  fi
  printf 'anomaly\n'
  return 0
}

ir53_log_offset() {
  local file=$1
  if [[ ! -f "$file" ]]; then
    printf '0\n'
    return 0
  fi
  wc -c <"$file" | tr -d '[:space:]'
  printf '\n'
}

ir53_log_has_new_marker() {
  local file=$1
  local offset=$2
  local marker=$3
  if [[ ! -f "$file" ]]; then
    return 1
  fi
  local size
  size="$(ir53_log_offset "$file")"
  size=${size%$'\n'}
  if (( size < offset )); then
    return 1
  fi
  tail -c +"$((offset + 1))" "$file" | grep -F -q -- "$marker"
}

ir53_slideshow_speed_ms() {
  local live=$1
  local pm2_env=${2:-}
  local dotenv="$live/.env"
  local configured=60000
  configured="$(ir53_effective_env_value SLIDESHOW_SPEED "$pm2_env" "$dotenv" 2>/dev/null || true)"
  if [[ ! "$configured" =~ ^[0-9]+$ ]]; then
    configured=60000
  fi
  printf '%s\n' "$configured"
}

ir53_health_deadline_seconds() {
  local live=$1
  local pm2_env=${2:-}
  local speed_ms seconds
  speed_ms="$(ir53_slideshow_speed_ms "$live" "$pm2_env")"
  seconds=$((speed_ms * 3 / 1000 + 120))
  if [[ -n "${IR53_HEALTH_DEADLINE_SECONDS:-}" ]]; then
    seconds="$IR53_HEALTH_DEADLINE_SECONDS"
  fi
  if (( seconds < 5 )); then
    seconds=5
  fi
  printf '%s\n' "$seconds"
}

ir53_assert_transaction_layout() {
  local live=$1
  local lock_file=$2
  local state_dir=$3
  local backup_root=$4
  local root expected_state live_canon
  [[ "$(basename "$lock_file")" == deploy.lock ]] || ir53_die "lock file must be named deploy.lock"
  root="$(dirname "$lock_file")"
  expected_state="$(ir53_canonical "$root/state")"
  [[ "$(ir53_canonical "$state_dir")" == "$expected_state" ]] || ir53_die "state dir must be $(dirname "$lock_file")/state"
  [[ -n "$backup_root" ]] || ir53_die "backup root is required"
  live_canon="$(ir53_canonical "$live")"
  if ir53_path_is_production "$live_canon"; then
    [[ "$(ir53_canonical "$root")" == "$(ir53_canonical /home/pi/mm2-release)" ]] || ir53_die "production lock must live under /home/pi/mm2-release"
    [[ "$(ir53_canonical "$backup_root")" == "$(ir53_canonical /home/pi/mm2-release-backups)" ]] || ir53_die "production backup root must be /home/pi/mm2-release-backups"
  fi
}

ir53_pm2_mm_fields() {
  local json script gpu
  json="$(ir53_without_lock_fds "${IR53_PM2_BIN:-pm2}" jlist)"
  script="$(printf '%s\n' "$json" | "$(ir53_node)" "$IR53_LIB_DIR/pm2-process.mjs" script mm)"
  gpu="$(printf '%s\n' "$json" | "$(ir53_node)" "$IR53_LIB_DIR/pm2-process.mjs" gpu mm)"
  printf 'script=%s\n' "$script"
  printf 'gpu=%s\n' "$gpu"
}

ir53_identity_path() {
  printf '%s\n' "$1/.release-identity.json"
}

ir53_read_installed_version() {
  local live=$1
  local identity
  identity="$(ir53_identity_path "$live")"
  if [[ ! -f "$identity" ]]; then
    printf 'UNKNOWN\n'
    return 0
  fi
  sed -n 's/.*"commit"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$identity" | head -n 1
}

ir53_state_file() {
  printf '%s\n' "$1/deployment-state"
}

ir53_read_state() {
  local dir=$1
  local file
  file="$(ir53_state_file "$dir")"
  if [[ -f "$file" ]]; then
    tr -d '[:space:]' <"$file"
    printf '\n'
  else
    printf 'NONE\n'
  fi
}

ir53_write_state() {
  local dir=$1
  local state=$2
  local file
  file="$(ir53_state_file "$dir")"
  printf '%s\n' "$state" | ir53_durable atomic-write "$file" >/dev/null || return $?
}

ir53_write_identity() {
  local live=$1
  local commit=$2
  local deployment_id=$3
  local state_dir=$4
  local current
  current="$(ir53_read_state "$state_dir")"
  if [[ "$current" != HEALTHCHECK_PASSED && "$current" != IDENTITY_WRITTEN ]]; then
    ir53_die "release identity requires HEALTHCHECK_PASSED"
  fi
  if [[ ! "$commit" =~ ^[0-9a-f]{40}$ ]]; then
    ir53_die "refusing identity without a verified commit"
  fi
  local payload identity
  identity="$(ir53_identity_path "$live")"
  payload=$(printf '{"deploymentId":"%s","commit":"%s","state":"IDENTITY_WRITTEN","at":"%s"}\n' \
    "$deployment_id" "$commit" "$(ir53_utc_now)")
  printf '%s' "$payload" | ir53_durable atomic-write "$identity" >/dev/null
  local readback
  readback="$(ir53_read_installed_version "$live")"
  if [[ "$readback" != "$commit" ]]; then
    ir53_die "release identity verification failed"
  fi
  if [[ "${IR53_TEST_MODE:-}" == 1 && "${IR53_INJECT_FAILPOINT:-}" == after-identity ]]; then
    kill -9 "$BASHPID"
  fi
  ir53_write_state "$state_dir" IDENTITY_WRITTEN
}

ir53_mark_committed() {
  local state_dir=$1
  local live=$2
  local expected=$3
  if [[ "$(ir53_read_state "$state_dir")" != IDENTITY_WRITTEN ]]; then
    ir53_die "COMMITTED requires IDENTITY_WRITTEN"
  fi
  if [[ "$(ir53_read_installed_version "$live")" != "$expected" ]]; then
    ir53_die "COMMITTED requires a verified release identity"
  fi
  ir53_write_state "$state_dir" COMMITTED
}

ir53_kill_tree() {
  local pid=$1
  if command -v taskkill.exe >/dev/null 2>&1; then
    taskkill.exe //PID "$pid" //T //F >/dev/null 2>&1 || true
    return 0
  fi
  if command -v taskkill >/dev/null 2>&1; then
    taskkill //PID "$pid" //T //F >/dev/null 2>&1 || true
    return 0
  fi
  kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
}

ir53_flock_supported() {
  [[ "$(uname -s)" == Linux ]] && command -v flock >/dev/null 2>&1
}

ir53_close_fd() {
  local fd=$1
  local direction=$2
  [[ -n "$fd" ]] || return 0
  if [[ "$direction" == out ]]; then
    exec {fd}>&-
    return 0
  fi
  exec {fd}<&-
}

ir53_without_lock_fds() {
  # Only for long-lived non-transactional children such as PM2. Mutating
  # helpers must not use this; they keep the flock open-file-description.
  #
  # Backgrounding a bash function (`f &`) creates an async wrapper that keeps
  # every inherited FD while it waits. A nested `( close; exec )` still leaves
  # that wrapper holding the lock OFD. Command substitution has the same shape.
  # When we are already in a subshell (BASHPID != $$), close our FD copy and
  # exec the payload so no wrapper remains. In the deploy parent, only the
  # child process drops the FD via redirection.
  if [[ -z "${IR53_LOCK_FD:-}" ]]; then
    "$@"
    return $?
  fi
  local held="${IR53_LOCK_FD}"
  if [[ "${BASHPID:-$$}" != "$$" ]]; then
    ir53_close_fd "$held" out
    exec "$@"
  fi
  "$@" {held}>&-
}

ir53_lock_assert() {
  local pid_file
  case "${IR53_LOCK_MODE:-}" in
    flock)
      [[ -n "${IR53_LOCK_FD:-}" ]] || ir53_die "deployment lock lost"
      if [[ -d /proc/self/fd && ! -e "/proc/self/fd/${IR53_LOCK_FD}" ]]; then
        ir53_die "deployment lock lost"
      fi
      flock -n "${IR53_LOCK_FD}" || ir53_die "deployment lock lost"
      ;;
    mkdir)
      pid_file="${IR53_LOCK_PATH:-}/pid"
      [[ -f "$pid_file" ]] || ir53_die "deployment lock lost"
      [[ "$(tr -d '[:space:]' <"$pid_file")" == "$$" ]] || ir53_die "deployment lock lost"
      ;;
    *)
      ir53_die "deployment lock lost"
      ;;
  esac
}

ir53_flock_acquire() {
  local lock_file=$1
  local fd
  mkdir -p "$(dirname "$lock_file")"
  : >>"$lock_file"
  exec {fd}>>"$lock_file" || ir53_die "deployment lock held: $lock_file"
  if ! flock -n "$fd"; then
    exec {fd}>&-
    ir53_die "deployment lock held: $lock_file"
  fi
  IR53_LOCK_FD=$fd
  IR53_LOCK_MODE="flock"
  IR53_LOCK_PATH=$lock_file
}

ir53_deploy_lock_acquire() {
  local lock_path=$1
  local live=$2
  [[ -n "$live" ]] || ir53_die "live path required for lock placement"
  if ir53_is_inside "$lock_path" "$live"; then
    ir53_die "lock must stay outside the live tree: $lock_path"
  fi
  if ir53_flock_supported; then
    ir53_flock_acquire "$lock_path"
    return 0
  fi
  ir53_lock_acquire "$lock_path"
  IR53_LOCK_MODE="mkdir"
  IR53_LOCK_PATH=$lock_path
}

ir53_deploy_lock_release() {
  if [[ "${IR53_LOCK_MODE:-}" == flock && -n "${IR53_LOCK_FD:-}" ]]; then
    local held="${IR53_LOCK_FD}"
    # Do not flock -u: that unlocks every process sharing the open file
    # description, including a still-running mutating child. Closing this
    # process FD releases the lock only when no child still holds it.
    ir53_close_fd "$held" out
    IR53_LOCK_FD=
    IR53_LOCK_MODE=
    return 0
  fi
  if [[ "${IR53_LOCK_MODE:-}" == mkdir && -n "${IR53_LOCK_PATH:-}" ]]; then
    ir53_lock_release "$IR53_LOCK_PATH"
    IR53_LOCK_MODE=
  fi
}

ir53_boot_id() {
  if [[ "$(uname -s)" == Linux && -r /proc/sys/kernel/random/boot_id ]]; then
    tr -d '[:space:]' </proc/sys/kernel/random/boot_id
    return 0
  fi
  if [[ -n "${IR53_BOOT_ID_FILE:-}" && -f "${IR53_BOOT_ID_FILE}" && ! -L "${IR53_BOOT_ID_FILE}" ]]; then
    tr -d '[:space:]' <"${IR53_BOOT_ID_FILE}"
    return 0
  fi
  return 1
}

ir53_pid_stamp() {
  local pid=$1
  local state_dir=$2
  local stat rest file file_pid file_stamp
  if [[ "$(uname -s)" == Linux && -r "/proc/${pid}/stat" ]]; then
    stat="$(<"/proc/${pid}/stat")"
    rest="${stat#*) }"
    awk '{print $20}' <<<"$rest"
    return 0
  fi
  file="${state_dir}/pid-stamp"
  [[ -n "$state_dir" && -f "$file" && ! -L "$file" ]] || return 1
  file_pid="$(ir53_env_file_value "$file" PID || true)"
  file_stamp="$(ir53_env_file_value "$file" STAMP || true)"
  [[ "$file_pid" == "$pid" && -n "$file_stamp" ]] || return 1
  printf '%s\n' "$file_stamp"
}

ir53_publish_pid_stamp() {
  local state_dir=$1
  local token
  token="$("$(ir53_node)" -e 'process.stdout.write(require("node:crypto").randomBytes(16).toString("hex"))')"
  printf 'PID=%s\nSTAMP=%s\n' "$$" "$token" | ir53_durable atomic-write "${state_dir}/pid-stamp" >/dev/null
}

ir53_auth_field() {
  local file=$1
  local key=$2
  "$(ir53_node)" -e 'const fs=require("node:fs"); const value=JSON.parse(fs.readFileSync(process.argv[1],"utf8"))[process.argv[2]]; if (value===undefined||value===null) process.exit(2); process.stdout.write(String(value));' "$file" "$key"
}

ir53_write_health_auth() {
  local dest=$1
  local deployment_id=$2
  local transaction_id=$3
  local journal_state=$4
  local live=$5
  local state_dir=$6
  local boot pid stamp expires payload
  live="$(ir53_canonical "$live")"
  boot="$(ir53_boot_id)" || ir53_die "boot id is unavailable"
  pid="$$"
  stamp="$(ir53_pid_stamp "$pid" "$state_dir")" || ir53_die "process stamp is unavailable"
  expires="$(($(date +%s) + 900))"
  payload="$(MSYS_NO_PATHCONV=1 "$(ir53_node)" -e 'process.stdout.write(JSON.stringify({deploymentId:process.argv[1],transactionId:process.argv[2],bootId:process.argv[3],pid:Number(process.argv[4]),pidStamp:process.argv[5],journalState:process.argv[6],livePath:process.argv[7],expiresAt:Number(process.argv[8])}))' \
    "$deployment_id" "$transaction_id" "$boot" "$pid" "$stamp" "$journal_state" "$live" "$expires")"
  printf '%s\n' "$payload" | ir53_durable atomic-write "$dest" >/dev/null
}

ir53_health_authorized() {
  local auth=$1
  local deployment_id=$2
  local state_dir=${3:-}
  local record boot now stamp journal live_auth live_now transaction recorded pid
  [[ -n "$auth" && -n "$deployment_id" && -n "$state_dir" && -f "$auth" && ! -L "$auth" ]] || return 1
  record="${state_dir}/deployment.json"
  [[ -f "$record" && ! -L "$record" ]] || return 1
  [[ "$(ir53_auth_field "$auth" deploymentId 2>/dev/null || true)" == "$deployment_id" ]] || return 1
  transaction="$(ir53_auth_field "$auth" transactionId 2>/dev/null || true)"
  recorded="$(ir53_auth_field "$record" transactionId 2>/dev/null || true)"
  [[ -n "$transaction" && "$transaction" == "$recorded" ]] || return 1
  boot="$(ir53_boot_id 2>/dev/null || true)"
  [[ -n "$boot" && "$boot" == "$(ir53_auth_field "$auth" bootId 2>/dev/null || true)" ]] || return 1
  now="$(date +%s)"
  [[ "$(ir53_auth_field "$auth" expiresAt 2>/dev/null || true)" -gt "$now" ]] || return 1
  journal="$(ir53_read_state "$state_dir")"
  [[ "$journal" == SERVICE_STARTED || "$journal" == ROLLBACK_SERVICE_STARTED ]] || return 1
  [[ "$journal" == "$(ir53_auth_field "$auth" journalState 2>/dev/null || true)" ]] || return 1
  pid="$(ir53_auth_field "$auth" pid 2>/dev/null || true)"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  stamp="$(ir53_pid_stamp "$pid" "$state_dir" 2>/dev/null || true)"
  [[ -n "$stamp" && "$stamp" == "$(ir53_auth_field "$auth" pidStamp 2>/dev/null || true)" ]] || return 1
  live_auth="$(ir53_canonical "$(ir53_auth_field "$auth" livePath 2>/dev/null || true)")"
  live_now="$(ir53_canonical "$4")"
  [[ -n "$live_auth" && "$live_auth" == "$live_now" ]] || return 1
  [[ -d "$live_now" && ! -L "$live_now" && -f "$live_now/.env" && ! -L "$live_now/.env" ]] || return 1
}

ir53_runtime_names() {
  printf '%s\n' \
    .env \
    img_cache \
    .image-cache \
    data \
    photo_metadata.json \
    photo_metadata.json.backup \
    photo_metadata.json.tmp \
    filesShownTracker.txt \
    image_display_debug.log
}

ir53_record_retained() {
  local root=$1
  local out=$2
  (
    shopt -s nullglob dotglob
    local name base
    for name in "$root"/*; do
      base="$(basename "$name")"
      [[ "$base" == . || "$base" == .. ]] && continue
      if ir53_runtime_names | grep -F -x -q -- "$base"; then
        continue
      fi
      printf '%s\n' "$base"
    done
  ) | sort >"$out"
  chmod 600 "$out"
}

ir53_matches_production() {
  local value=$1
  case "$value" in
    /home/pi/MagicMirror|/home/pi/MagicMirror/*) return 0 ;;
  esac
  return 1
}

ir53_mountinfo_binds_production() {
  local canon=$1
  local file=$2
  local line root_path mount_point
  [[ -r "$file" ]] || return 1
  while IFS= read -r line; do
    [[ "$line" == *" - "* ]] || continue
    root_path="$(printf '%s\n' "$line" | awk '{print $4}')"
    mount_point="$(printf '%s\n' "$line" | awk '{print $5}')"
    ir53_matches_production "$root_path" || continue
    case "$canon" in
      "$mount_point"|"$mount_point"/*) return 0 ;;
    esac
  done <"$file"
  return 1
}

ir53_path_is_production() {
  local target=$1
  local canon
  ir53_matches_production "$target" && return 0
  canon="$(ir53_canonical "$target")"
  ir53_matches_production "$canon" && return 0
  if [[ "$(uname -s)" == Linux && -r /proc/self/mountinfo ]]; then
    ir53_mountinfo_binds_production "$canon" /proc/self/mountinfo && return 0
  fi
  return 1
}

ir53_assert_test_path() {
  local target=$1
  [[ -n "$target" ]] || return 0
  ir53_require_absolute "$target"
  if ir53_path_has_symlink "$target"; then
    ir53_die "symlink component refused: $target"
  fi
  if ir53_path_is_production "$target"; then
    ir53_die "isolated mock cannot target the production module"
  fi
  [[ -n "${IR53_TEST_ROOT:-}" ]] || ir53_die "isolated mock requires a validated test root"
  ir53_require_absolute "$IR53_TEST_ROOT"
  if ir53_path_is_production "$IR53_TEST_ROOT"; then
    ir53_die "test root cannot be the production module"
  fi
  if ! ir53_is_inside "$target" "$IR53_TEST_ROOT"; then
    ir53_die "isolated mock must stay inside the test root"
  fi
}

ir53_refuse_production() {
  local live=$1
  local isolated=$2
  if [[ "$isolated" != 1 ]]; then
    if [[ -f "${IR53_LIB_DIR}/GATE5_APPROVED" ]]; then
      return 0
    fi
    ir53_die "productive execution is refused until Gate 5 approval"
  fi
  ir53_assert_test_path "$live"
  ir53_assert_test_path "${STAGING:-}"
  ir53_assert_test_path "${BACKUP_ROOT:-}"
  ir53_assert_test_path "${STATE_DIR:-}"
  ir53_assert_test_path "${LOCK_FILE:-}"
}

ir53_chain_path() {
  printf '%s\n' "$1/deployment-chain.json"
}

ir53_host_path() {
  local target=$1
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -w "$target"
    return 0
  fi
  printf '%s\n' "$target"
}

ir53_chain_node() {
  # Keep canonical live paths intact. Only the module and chain file are host paths.
  # Inherit the lock FD: chain updates are transactional mutations.
  MSYS_NO_PATHCONV=1 "$(ir53_node)" \
    "$(ir53_host_path "$IR53_LIB_DIR/deployment-chain.mjs")" "$@"
}

ir53_chain_run() {
  local backup_root=$1
  shift
  local file json
  file="$(ir53_chain_path "$backup_root")"
  json="$(ir53_chain_node "$@" "$(ir53_host_path "$file")")"
  printf '%s\n' "$json" | ir53_durable atomic-write "$file" >/dev/null
  [[ -s "$file" ]] || ir53_die "deployment chain was not written"
}

ir53_chain_show() {
  local backup_root=$1
  ir53_chain_node show "$(ir53_host_path "$(ir53_chain_path "$backup_root")")"
}

ir53_chain_lookup_id() {
  local deployment_id=$1
  local file=$2
  # Single quotes are required. The Node program uses ${...} template literals.
  # Double quotes would let the shell expand them before Node starts.
  # shellcheck disable=SC2016
  "$(ir53_node)" -e '
const fs = require("node:fs");
const id = process.argv[1];
const chainFile = process.argv[2];
let chain;
try {
  chain = JSON.parse(fs.readFileSync(chainFile, "utf8"));
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
}
if (!chain || typeof chain.livePath !== "string" || !chain.entries || typeof chain.entries !== "object") {
  process.stderr.write("ambiguous deployment chain\n");
  process.exit(1);
}
let present = "0";
if (Object.prototype.hasOwnProperty.call(chain.entries, id)) {
  present = "1";
}
process.stdout.write(`${present}\n`);
' "$deployment_id" "$(ir53_host_path "$file")"
}

ir53_reject_historical_deployment_id() {
  local backup_root=$1
  local deployment_id=$2
  local file output status
  file="$(ir53_chain_path "$backup_root")"
  if [[ ! -e "$file" ]]; then
    return 0
  fi
  [[ -f "$file" && ! -L "$file" ]] || ir53_die "deployment chain lookup failed"
  if [[ "${IR53_TEST_MODE:-}" == 1 && "${IR53_INJECT_FAILPOINT:-}" == chain-lookup ]]; then
    printf 'chain read failed\n' >&2
    ir53_die "deployment chain lookup failed"
  fi
  if [[ "${IR53_TEST_MODE:-}" == 1 && "${IR53_INJECT_FAILPOINT:-}" == chain-lookup-output ]]; then
    output="maybe"
    status=0
  else
    set +e
    output="$(ir53_chain_lookup_id "$deployment_id" "$file" 2>&1)"
    status=$?
    set -e
  fi
  if [[ "$status" -ne 0 ]]; then
    printf '%s\n' "$output" >&2
    ir53_die "deployment chain lookup failed"
  fi
  output="$(printf '%s' "$output" | tr -d '[:space:]')"
  case "$output" in
    0) return 0 ;;
    1) ir53_die "deployment id already used in the deployment chain" ;;
    *) ir53_die "deployment chain lookup returned an ambiguous result" ;;
  esac
}

ir53_chain_open_current() {
  local live=$1
  local backup_root=$2
  local deployment_id=$3
  local transaction_id=$4
  local previous
  previous="$(ir53_read_installed_version "$live")"
  ir53_chain_run "$backup_root" open \
    "$(ir53_canonical "$live")" \
    "$deployment_id" \
    "$transaction_id" \
    "$previous" \
    "$(ir53_canonical "$backup_root/$deployment_id")"
}

ir53_chain_commit_current() {
  local backup_root=$1
  local deployment_id=$2
  local commit=$3
  ir53_chain_run "$backup_root" commit "$deployment_id" "$commit"
}

ir53_chain_assert_current() {
  local live=$1
  local deployment_id=$2
  local backup_root=$3
  ir53_chain_node assert \
    "$(ir53_canonical "$live")" \
    "$deployment_id" \
    "$(ir53_read_installed_version "$live")" \
    "$(ir53_canonical "$backup_root/$deployment_id")" \
    "$(ir53_host_path "$(ir53_chain_path "$backup_root")")"
}

ir53_chain_rollback_current() {
  local backup_root=$1
  local deployment_id=$2
  ir53_chain_run "$backup_root" mark-rolled-back "$deployment_id"
}

ir53_mode_safe() {
  local file=$1
  local mode
  mode="$(stat -c %a "$file")"
  if (( (8#$mode & 2) != 0 )); then
    ir53_die "world-writable path: $file"
  fi
}

ir53_verify_pm2_guard() {
  local proof=$1
  local live=$2
  local blocking=$3
  local guard script resurrect describe script_line gpu
  local guard_sha script_sha expected_guard expected_script decision
  guard="$(ir53_env_file_value "$proof" GUARD_PATH || true)"
  script="$(ir53_env_file_value "$proof" PM2_SCRIPT || true)"
  resurrect="$(ir53_env_file_value "$proof" RESURRECT_PATH || true)"
  [[ -n "$guard" && -f "$guard" && ! -L "$guard" ]] || ir53_die "guard is not installed outside the module"
  [[ -n "$script" && -f "$script" && ! -L "$script" ]] || ir53_die "pm2 start script is not installed outside the module"
  [[ -n "$resurrect" && -f "$resurrect" && ! -L "$resurrect" ]] || ir53_die "pm2 resurrection file is missing"
  ir53_runtime_is_external "$guard" "$live" || ir53_die "guard must stay outside the swappable module"
  ir53_runtime_is_external "$script" "$live" || ir53_die "pm2 start script must stay outside the swappable module"
  ir53_mode_safe "$guard"
  ir53_mode_safe "$script"
  expected_guard="$(ir53_env_file_value "$proof" GUARD_SHA256 || true)"
  expected_script="$(ir53_env_file_value "$proof" WRAPPER_SHA256 || true)"
  guard_sha="$("$(ir53_node)" "$IR53_LIB_DIR/durable-io.mjs" sha256 "$guard")"
  script_sha="$("$(ir53_node)" "$IR53_LIB_DIR/durable-io.mjs" sha256 "$script")"
  [[ -n "$expected_guard" && "$guard_sha" == "$expected_guard" ]] || ir53_die "guard integrity does not match the proof"
  [[ -n "$expected_script" && "$script_sha" == "$expected_script" ]] || ir53_die "wrapper integrity does not match the proof"
  grep -F -q -- "$guard" "$script" || ir53_die "effective pm2 start script does not invoke the guard"
  grep -F -q -e "pm2-mm-guard.sh" -e "ir53_guard_decision" "$guard" || ir53_die "guard file is not the recovery guard"
  grep -F -q -- "$script" "$resurrect" || ir53_die "pm2 resurrection does not reference the start script"
  if [[ "${4:-}" == files-only ]]; then
    return 0
  fi
  if ! describe="$(ir53_pm2_mm_fields 2>/dev/null)"; then
    ir53_die "active pm2 definition for mm could not be read"
  fi
  script_line="$(printf '%s\n' "$describe" | sed -n 's/^script=//p' | head -n 1)"
  gpu="$(printf '%s\n' "$describe" | sed -n 's/^gpu=//p' | head -n 1)"
  [[ "$script_line" == "$script" ]] || ir53_die "active pm2 definition does not use the external start script"
  [[ "$gpu" == 1 ]] || ir53_die "ELECTRON_ENABLE_GPU is not preserved"
  if [[ -f "$blocking" ]]; then
    decision="$(bash "$IR53_LIB_DIR/pm2-mm-guard.sh" --live "$live" --blocking "$blocking" --state-dir "$(dirname "$blocking")" 2>/dev/null || true)"
    [[ "$decision" == blocked-journal ]] || ir53_die "guard did not block a marked tree"
  fi
}

ir53_guard_decision() {
  local live=$1
  local blocking=$2
  local health_auth=${3:-}
  local deployment_id=${4:-}
  local state_dir=${5:-}
  if [[ -f "$blocking" ]]; then
    if ir53_health_authorized "$health_auth" "$deployment_id" "$state_dir" "$live"; then
      printf 'allow-health\n'
      return 0
    fi
    printf 'blocked-journal\n'
    return 1
  fi
  if [[ ! -d "$live" ]]; then
    printf 'live-missing\n'
    return 1
  fi
  if ir53_path_has_symlink "$live"; then
    printf 'live-symlink\n'
    return 1
  fi
  if [[ -L "$live/.env" ]]; then
    printf 'env-symlink\n'
    return 1
  fi
  if [[ ! -f "$live/.env" ]]; then
    printf 'env-missing\n'
    return 1
  fi
  printf 'allow\n'
  return 0
}

IR53_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

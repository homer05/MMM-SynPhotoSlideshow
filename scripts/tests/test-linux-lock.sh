#!/usr/bin/env bash
# Native Linux flock tests. A missing flock binary is not a pass.
# Off Linux the file exits 0 after NOT TESTED and records no PASS.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=release-common.sh
source "$ROOT/scripts/release-common.sh"

fail() {
  printf 'FAIL %s\n' "$1" >&2
  exit 1
}

ok() {
  printf 'PASS %s\n' "$1"
}

if [[ "$(uname -s)" != Linux ]]; then
  printf 'NOT TESTED: native Linux flock, signals, and resume on %s\n' "$(uname -s)"
  exit 0
fi

command -v flock >/dev/null 2>&1 || fail "mandatory linux flock is unavailable"
[[ -r /proc/sys/kernel/random/boot_id ]] || fail "mandatory linux boot id is unavailable"
command -v python3 >/dev/null 2>&1 || fail "mandatory python3 launcher is unavailable"

WORK="$(mktemp -d)"
holder_pids=()
cleanup() {
  local pid
  for pid in "${holder_pids[@]:-}"; do
    # Prefer process-group teardown so deferred sleep children cannot linger.
    kill -9 -- "-$pid" 2>/dev/null || kill -9 "$pid" 2>/dev/null || true
  done
  rm -rf "$WORK"
}
trap cleanup EXIT

mkdir -p "$WORK/live" "$WORK/bin"
printf 'canary\n' >"$WORK/live/canary.txt"

# Reset SIGINT/SIGTERM to SIG_DFL in a fresh session before exec'ing bash.
# CI runners often start the suite with SIGINT ignored; bash then cannot run
# INT traps until the disposition is restored outside of bash itself.
cat >"$WORK/bin/signal-launch.py" <<'EOF'
#!/usr/bin/env python3
import os
import signal
import sys

signal.signal(signal.SIGINT, signal.SIG_DFL)
signal.signal(signal.SIGTERM, signal.SIG_DFL)
os.setsid()
os.execvp(sys.argv[1], sys.argv[1:])
EOF
chmod +x "$WORK/bin/signal-launch.py"

cat >"$WORK/bin/hold.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
# shellcheck source=release-common.sh
source "$1"
ir53_deploy_lock_acquire "$2" "$3"
# Trap after lock acquire so release runs on INT/TERM.
trap 'ir53_deploy_lock_release || true; exit 0' INT TERM
printf 'HELD\n'
if [[ "${5:-}" == child ]]; then
  ir53_without_lock_fds sleep 30 &
  printf '%s\n' "$!" >"$4.child"
  exit 0
fi
# Interruptible wait: bash defers INT traps while waiting on an external sleep
# child. A timed builtin read is interrupted and the trap runs immediately.
ready_fifo="$4.ready-fifo"
rm -f "$ready_fifo"
mkfifo "$ready_fifo"
exec 7<>"$ready_fifo"
rm -f "$ready_fifo"
printf 'SIGNAL_READY\n'
while [[ ! -f "$4" ]]; do
  read -r -t 0.05 -u 7 _ || true
done
exec 7<&-
exec 7>&-
EOF
chmod +x "$WORK/bin/hold.sh"

wait_held() {
  local out=$1
  local _attempt
  for _attempt in $(seq 1 50); do
    if [[ -f "$out" ]] && grep -q HELD "$out"; then
      return 0
    fi
    sleep 0.1
  done
  fail "lock holder did not acquire"
}

wait_signal_ready() {
  local out=$1
  local _attempt
  for _attempt in $(seq 1 50); do
    if [[ -f "$out" ]] && grep -q SIGNAL_READY "$out"; then
      return 0
    fi
    sleep 0.05
  done
  fail "lock holder did not confirm signal readiness"
}

dump_proc_best_effort() {
  local pid=$1
  if [[ ! -r "/proc/$pid/status" ]]; then
    printf 'proc status unavailable for %s\n' "$pid" >&2
    return 0
  fi
  cat "/proc/$pid/status" >&2 || true
  # /proc/PID/syscall is often unreadable on hardened runners (EPERM).
  # Never let that optional diagnostic change the failure exit path.
  local syscall_line=""
  set +e
  syscall_line="$(cat "/proc/$pid/syscall" 2>/dev/null)"
  set -e
  if [[ -n "$syscall_line" ]]; then
    printf 'syscall: %s\n' "$syscall_line" >&2
  else
    printf 'syscall: (unavailable)\n' >&2
  fi
  if [[ -r "/proc/$pid/stat" ]]; then
    printf 'stat: ' >&2
    cat "/proc/$pid/stat" >&2 || true
    printf '\n' >&2
  fi
  return 0
}

wait_exited() {
  local pid=$1
  local label=$2
  local _attempt
  for _attempt in $(seq 1 100); do
    if ! kill -0 "$pid" 2>/dev/null; then
      wait "$pid" 2>/dev/null || true
      return 0
    fi
    sleep 0.05
  done
  printf 'FAIL %s process %s still running.\n' "$label" "$pid" >&2
  dump_proc_best_effort "$pid"
  # Tear down the whole session/group before exiting so later tests stay clean.
  kill -9 -- "-$pid" 2>/dev/null || kill -9 "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  exit 1
}

# Poll until the lock can be acquired after every legitimate holder has exited.
wait_lock_free() {
  local lock=$1
  local _attempt status
  for _attempt in $(seq 1 100); do
    set +e
    bash -c 'source "$1"; ir53_deploy_lock_acquire "$2" "$3"; ir53_deploy_lock_release' \
      _ "$ROOT/scripts/release-common.sh" "$lock" "$WORK/live" >/dev/null 2>&1
    status=$?
    set -e
    if [[ "$status" -eq 0 ]]; then
      return 0
    fi
    sleep 0.05
  done
  fail "lock still held after legitimate holders exited: $lock"
}

reject_second() {
  local lock=$1
  local err=$2
  set +e
  bash -c 'source "$1"; ir53_deploy_lock_acquire "$2" "$3"' \
    _ "$ROOT/scripts/release-common.sh" "$lock" "$WORK/live" >"$err.out" 2>"$err"
  local status=$?
  set -e
  [[ "$status" -ne 0 ]]
  grep -q 'deployment lock held' "$err"
}

start_holder() {
  local name=$1
  local mode=${2:-wait}
  python3 "$WORK/bin/signal-launch.py" bash "$WORK/bin/hold.sh" \
    "$ROOT/scripts/release-common.sh" \
    "$WORK/$name.lock" "$WORK/live" "$WORK/$name.release" "$mode" >"$WORK/$name.out" &
  HOLDER_PID=$!
  holder_pids+=("$HOLDER_PID")
}

signal_holder() {
  local signal=$1
  local pid=$2
  # Deliver to the process group led by the setsid holder so every member sees it.
  kill "-$signal" -- "-$pid" 2>/dev/null || kill "-$signal" "$pid"
}

release_holder() {
  local name=$1
  local pid=$2
  touch "$WORK/$name.release"
  wait_exited "$pid" "release-$name"
}

start_holder exclude
first="$HOLDER_PID"
wait_held "$WORK/exclude.out"
reject_second "$WORK/exclude.lock" "$WORK/exclude.err"
release_holder exclude "$first"
wait_lock_free "$WORK/exclude.lock"
ok "linux-lock-excluded-then-acquired"

start_holder killed
killed="$HOLDER_PID"
wait_held "$WORK/killed.out"
kill -9 -- "-$killed" 2>/dev/null || kill -9 "$killed"
wait_exited "$killed" "sigkill-holder"
wait_lock_free "$WORK/killed.lock"
ok "linux-lock-released-by-sigkill"

for signal in INT TERM; do
  start_holder "sig-$signal"
  pid="$HOLDER_PID"
  wait_held "$WORK/sig-$signal.out"
  wait_signal_ready "$WORK/sig-$signal.out"
  signal_holder "$signal" "$pid"
  wait_exited "$pid" "sig$signal-holder"
  wait_lock_free "$WORK/sig-$signal.lock"
  ok "linux-lock-released-by-$signal"
done

assert_no_lock_fd() {
  local pid=$1
  local lock=$2
  local label=$3
  local fd link target
  [[ -d "/proc/$pid/fd" ]] || fail "$label: /proc/$pid/fd missing"
  for fd in "/proc/$pid/fd"/*; do
    [[ -e "$fd" || -L "$fd" ]] || continue
    link="$(readlink "$fd" 2>/dev/null || true)"
    target="$(readlink -f "$fd" 2>/dev/null || true)"
    if [[ "$link" == "$lock" || "$target" == "$(readlink -f "$lock")" ]]; then
      fail "$label pid $pid still references lock FD ($fd -> $link)"
    fi
  done
}

start_holder inherited child
parent="$HOLDER_PID"
wait_held "$WORK/inherited.out"
wait_exited "$parent" "inherited-parent"
[[ -f "$WORK/inherited.release.child" ]]
child_pid="$(tr -d '[:space:]' <"$WORK/inherited.release.child")"
kill -0 "$child_pid" 2>/dev/null || fail "detached child exited before the lock check"
# Parent is gone; non-mutating child must still be alive and must not hold the OFD.
assert_no_lock_fd "$child_pid" "$WORK/inherited.lock" "detached-child"
# Any remaining bash wrapper around the child would also be a failure.
if [[ -r "/proc/$child_pid/comm" ]]; then
  child_comm="$(tr -d '[:space:]' <"/proc/$child_pid/comm")"
  [[ "$child_comm" != bash ]] || fail "async bash wrapper still alive with pid $child_pid"
fi
wait_lock_free "$WORK/inherited.lock"
# Second acquire succeeded while the background child is still running.
kill -0 "$child_pid" 2>/dev/null || fail "detached child exited before second lock proof"
kill -9 "$child_pid" 2>/dev/null || true
wait "$child_pid" 2>/dev/null || true
ok "linux-lock-not-inherited-by-child"

mkdir -p "$WORK/race-src" "$WORK/race-dst"
printf 'race\n' >"$WORK/race-src/item"
race_hash="$(node "$ROOT/scripts/durable-io.mjs" sha256 "$WORK/race-src/item")"
(
  ir53_deploy_lock_acquire "$WORK/race.lock" "$WORK/live"
  ir53_close_fd "$IR53_LOCK_FD" out
  IR53_LOCK_FD=""
  ir53_journal_init "$WORK/race-journal.json"
  ir53_rename_journaled "$WORK/race-src/item" "$WORK/race-dst/item" op-race
) >"$WORK/race.out" 2>"$WORK/race.err" && fail "rename continued after the lock was lost"
[[ -f "$WORK/race-src/item" && ! -e "$WORK/race-dst/item" ]]
[[ "$(node "$ROOT/scripts/durable-io.mjs" sha256 "$WORK/race-src/item")" == "$race_hash" ]]
grep -q 'deployment lock lost' "$WORK/race.err"
ok "linux-lock-lost-before-mutation"

# G51C-02: mutating child must keep the lock after the parent is SIGKILLed.
mkdir -p "$WORK/mut-src" "$WORK/mut-dst" "$WORK/mut-bin"
printf 'payload\n' >"$WORK/mut-src/item"
cat >"$WORK/mut-bin/mv" <<EOF
#!/usr/bin/env bash
set -euo pipefail
printf 'STARTED\\n' >"$WORK/mut.started"
while [[ ! -f "$WORK/mut.go" ]]; do
  sleep 0.05
done
exec /bin/mv "\$@"
EOF
chmod +x "$WORK/mut-bin/mv"

cat >"$WORK/bin/mutate.sh" <<EOF
#!/usr/bin/env bash
set -euo pipefail
source "$ROOT/scripts/release-common.sh"
export PATH="$WORK/mut-bin:\$PATH"
ir53_deploy_lock_acquire "$WORK/mut.lock" "$WORK/live"
ir53_journal_init "$WORK/mut-journal.json"
ir53_rename_journaled "$WORK/mut-src/item" "$WORK/mut-dst/item" op-mut
EOF
chmod +x "$WORK/bin/mutate.sh"

bash "$WORK/bin/mutate.sh" >"$WORK/mut.out" 2>"$WORK/mut.err" &
mut_pid=$!
holder_pids+=("$mut_pid")
for _attempt in $(seq 1 100); do
  if [[ -f "$WORK/mut.started" ]]; then
    break
  fi
  sleep 0.05
done
[[ -f "$WORK/mut.started" ]] || fail "mutating child did not start"
mut_children="$(pgrep -P "$mut_pid" || true)"
kill -9 "$mut_pid"
wait "$mut_pid" 2>/dev/null || true
set +e
bash -c 'source "$1"; ir53_deploy_lock_acquire "$2" "$3"' \
  _ "$ROOT/scripts/release-common.sh" "$WORK/mut.lock" "$WORK/live" >"$WORK/mut-second.out" 2>"$WORK/mut-second.err"
second_status=$?
set -e
[[ "$second_status" -ne 0 ]] || fail "second lock acquired while mutating child alive"
grep -q 'deployment lock held' "$WORK/mut-second.err"
[[ ! -e "$WORK/mut-dst/item" ]]
touch "$WORK/mut.go"
for _attempt in $(seq 1 100); do
  if [[ -f "$WORK/mut-dst/item" ]]; then
    break
  fi
  sleep 0.05
done
for _child in $mut_children; do
  wait "$_child" 2>/dev/null || true
done
[[ -f "$WORK/mut-dst/item" && ! -e "$WORK/mut-src/item" ]] || fail "mutation did not complete under the held lock"
wait_lock_free "$WORK/mut.lock"
ok "linux-lock-held-during-mutation-after-parent-sigkill"

printf 'native Linux lock tests passed\n'

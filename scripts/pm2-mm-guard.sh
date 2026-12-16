#!/usr/bin/env bash
# Recovery guard. It must be installed outside the swappable module and
# invoked by the PM2 start script for process mm. This repository does not
# change mm2, systemd, or the PM2 startup configuration.
# The guard does not take the deployment lock.
# Until that wrapper is the effective PM2 start command, a reboot can still
# start an inconsistent live tree.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=release-common.sh
source "$SCRIPT_DIR/release-common.sh"

LIVE=""
BLOCKING=""
HEALTH_AUTH=""
DEPLOYMENT_ID=""
STATE_DIR=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --live) LIVE=${2:-}; shift 2 ;;
    --blocking) BLOCKING=${2:-}; shift 2 ;;
    --health-auth) HEALTH_AUTH=${2:-}; shift 2 ;;
    --deployment-id) DEPLOYMENT_ID=${2:-}; shift 2 ;;
    --state-dir) STATE_DIR=${2:-}; shift 2 ;;
    *) ir53_die "unknown argument: $1" ;;
  esac
done

[[ -n "$LIVE" && -n "$BLOCKING" ]] || ir53_die "live and blocking are required"
set +e
decision="$(ir53_guard_decision "$LIVE" "$BLOCKING" "$HEALTH_AUTH" "$DEPLOYMENT_ID" "$STATE_DIR")"
status=$?
set -e
printf '%s\n' "$decision"
exit "$status"

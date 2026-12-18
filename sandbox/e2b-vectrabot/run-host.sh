#!/bin/bash
# The template's app daemon: the vectrabot workspace host on 8790. It starts
# with no sessions and accepts the first one the cloud writes on attach.
# host.pid / host.sha / chat.sha let a later attach reuse this process instead
# of restarting it. The shell stays in the foreground for the supervisor.
set -u
if [ -z "${PLAYWRIGHT_BROWSERS_PATH:-}" ] && [ -d /opt/ms-playwright ]; then
  export PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
fi
sudo -n /opt/vectrabot/lockdown.sh || true
D=/home/user/.vectrabot
mkdir -p "$D/bin" /home/user/workspace
chmod 700 "$D"
touch "$D/sessions"
HOST=/opt/vectrabot/sandbox-host
sha256sum "$HOST" 2>/dev/null | cut -d' ' -f1 > "$D/host.sha" || : > "$D/host.sha"
# Digest of the chat engine the host would exec. Empty when the image has none,
# so the gateway still installs its own copy on first attach.
CHAT=""
if [ -x "$D/bin/vectra-chat" ]; then CHAT="$D/bin/vectra-chat"
elif [ -x /usr/local/bin/vectra-chat ]; then CHAT=/usr/local/bin/vectra-chat
fi
if [ -n "$CHAT" ]; then sha256sum "$CHAT" | cut -d' ' -f1 > "$D/chat.sha"
else : > "$D/chat.sha"
fi
env VECTRABOT_HOST_ADDR=0.0.0.0:8790 VECTRABOT_WORKSPACE=/home/user/workspace \
  VECTRABOT_SESSION_FILE="$D/sessions" VECTRABOT_WAIT_FOR_SESSION=1 \
  VECTRABOT_PIDFILE=/tmp/supercharge-daemon.pid "$HOST" &
host_pid=$!
echo "$host_pid" > "$D/host.pid"
# The supervisor used to exec the host, so signals arrived directly. Forward
# them and keep waiting: a trap makes wait return before the child exits.
forward_host() { kill -s "$1" "$host_pid" 2>/dev/null || true; }
trap 'forward_host TERM' TERM
trap 'forward_host INT' INT
trap 'forward_host HUP' HUP
status=0
while kill -0 "$host_pid" 2>/dev/null; do
  wait "$host_pid" && status=0 || status=$?
done
# The interrupting wait may already have reaped the host. 127 means that.
wait "$host_pid" && status=0 || { collected=$?; [ "$collected" -eq 127 ] || status=$collected; }
exit "$status"

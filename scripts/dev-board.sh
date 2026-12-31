#!/usr/bin/env bash
# The trial board (T-211): runs the working tree on http://127.0.0.1:7778 with
# a board, tasks and tokens of its own, so what is being written can be tried
# while the steady board on :7777 and its terminals go on.
#
# Usage: scripts/dev-board.sh            builds and serves until Ctrl+C
#        PITWALL_DEV_PORT=7779 …         on another port
#        PITWALL_DEV_DIR=/some/folder …  with other files
#
# Everything it keeps is in ${PITWALL_DEV_DIR:-~/.local/share/pitwall/dev-board};
# delete that folder to start over.

set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
port="${PITWALL_DEV_PORT:-7778}"
dir="${PITWALL_DEV_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/pitwall/dev-board}"

if [ "$port" = 7777 ]; then
  echo "7777 is the steady board's port: pick another" >&2
  exit 2
fi
if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
  echo "port $port is taken: is a trial board already running?" >&2
  exit 1
fi

npm --prefix "$root/web" run build
cargo build --manifest-path "$root/Cargo.toml" --locked -j "${PITWALL_DEV_JOBS:-2}" -p pitwall-cli --bin pitwall
bin="$root/target/debug/pitwall"

mkdir -p "$dir"
cd "$dir"
[ -d obsidian ] || "$bin" init . >/dev/null
agents="$dir/agents.yaml"

# An agent opened on this board talks to this board: without these, a user-wide
# `tasks` entry would send it to the steady one's tasks. It is `claude` here.
PITWALL_TOKEN="$("$bin" token claude --agents "$agents")"
PITWALL_URL="http://127.0.0.1:$port/mcp"
export PITWALL_TOKEN PITWALL_URL
unset PITWALL_SESSION

echo "trial board: http://127.0.0.1:$port (files in $dir)"
exec "$bin" serve --local --port "$port" --web-dir "$root/web/dist" --agents "$agents"

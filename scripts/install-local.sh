#!/usr/bin/env bash
# Puts the working tree on this computer's steady board (T-211): builds and
# tests it, asks the person in a window, then replaces ~/.local/bin/pitwall and
# restarts pitwall-local.service. If the new one does not come up, the old
# binary is put back.
#
# Usage: scripts/install-local.sh
#
# The restart ends the board's terminals, the one this was started from
# included, unless they run in tmux (T-220, PITWALL_TMUX=1). Either way the
# second half runs as a systemd unit of its own (pitwall-install). There is no
# flag that skips the window: an agent may
# start this, only the person at the screen lets it through.

set -euo pipefail

bin="$HOME/.local/bin/pitwall"
service=pitwall-local.service
port=7777
unit=pitwall-install
state="${XDG_STATE_HOME:-$HOME/.local/state}/pitwall/install"
log="$state/install.log"

say() { printf '%s %s\n' "$(date +%H:%M:%S)" "$*"; }

# A window with $1 as its text; true only if its button $2 was pressed.
# Closed, «Ləğv et» or ten minutes without an answer: false.
ask() {
  local answer=0
  timeout 600 /usr/bin/qml6 "$state/ask.qml" -- "$1" "$2" || answer=$?
  [ "$answer" = 10 ]
}

serving() {
  local pid
  pid="$(systemctl --user show -p MainPID --value "$service")"
  [ "${pid:-0}" != 0 ] && [ "$(readlink "/proc/$pid/exe")" = "$bin" ] || return 1
  curl -sf -m 3 -o /dev/null "http://127.0.0.1:$port/api/sessions" || return 1
  curl -sf -m 3 -o /dev/null "http://127.0.0.1:$port/" || return 1
  # The task tools are up, and still ask for a token.
  [ "$(curl -s -m 3 -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$port/mcp")" = 401 ]
}

# Up, and still up a few seconds later.
comes_up() {
  local _
  for _ in $(seq 30); do
    if serving; then
      sleep 3
      serving && return 0
    fi
    sleep 0.5
  done
  return 1
}

restart() {
  systemctl --user reset-failed "$service" 2>/dev/null || true
  systemctl --user restart "$service" || true
}

# What the restart does to the open terminals, in a sentence for the person.
# Those in the board's tmux go on; one opened before it was turned on does not.
terminals() {
  local open kept=0
  open="$(curl -s -m 5 "http://127.0.0.1:$port/api/sessions" | grep -o '"status":"[a-z]*"' | grep -vc exited || true)"
  if command -v tmux >/dev/null && systemctl --user show -p Environment --value "$service" | grep -qw PITWALL_TMUX=1; then
    kept="$(tmux -L "pitwall-$port" list-panes -a -F '#{pane_dead}' 2>/dev/null | grep -c '^0' || true)"
  fi
  local ends=$((${open:-0} - ${kept:-0}))
  if [ "${open:-0}" = 0 ]; then
    echo "Açıq terminal yoxdur."
  elif [ "$ends" -le 0 ]; then
    echo "$open açıq terminal tmux-dadır: işləməyə davam edəcək."
  elif [ "${kept:-0}" = 0 ]; then
    echo "Lövhədəki $open açıq terminal bağlanacaq."
  else
    echo "$open açıq terminaldan $ends-i bağlanacaq, $kept-i tmux-dadır və davam edəcək."
  fi
}

# The second half, in its own unit: $1 is the staged binary's hash, $2 what it is.
apply() {
  exec >>"$log" 2>&1
  say "waiting for the person: $2"
  if ! ask "Pitwall-un yeni versiyası hazırdır, testlər keçib.

$2

Quraşdırılsın? $(terminals)" "Quraşdır"; then
    say "not installed: the person did not agree"
    return 0
  fi
  if [ "$(sha256sum <"$state/pitwall.new")" != "$1  -" ]; then
    say "not installed: the staged binary changed since it was tested"
    return 1
  fi
  cp "$bin" "$state/pitwall.prev"
  install -m755 "$state/pitwall.new" "$bin.new"
  mv -T "$bin.new" "$bin"
  restart
  if comes_up; then
    say "installed: $2"
    return 0
  fi
  say "the new version did not come up: putting the old one back"
  journalctl --user -u "$service" -n 15 --no-pager || true
  install -m755 "$state/pitwall.prev" "$bin.new"
  mv -T "$bin.new" "$bin"
  restart
  if comes_up; then
    say "the old version is back"
    ask "Yeni versiya qalxmadı, köhnəsi geri qaytarıldı. Jurnal: $log" "Oldu" || true
  else
    say "the old version did not come up either: systemctl --user status $service"
    ask "Yeni versiya qalxmadı, köhnəsi də qalxmır. Jurnal: $log" "Oldu" || true
  fi
  return 1
}

if [ "${1:-}" = --apply ]; then
  apply "$2" "$3"
  exit
fi
[ $# = 0 ] || { echo "usage: scripts/install-local.sh" >&2; exit 2; }

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
for tool in cargo npm node curl systemd-run /usr/bin/qml6; do
  command -v "$tool" >/dev/null || { echo "$tool is missing: install it first" >&2; exit 1; }
done
if systemctl --user is-active -q "$unit"; then
  echo "an install already waits for the person's answer" >&2
  exit 1
fi

# What goes into the binary: must be the same after the tests as before them.
source_now() {
  {
    git rev-parse HEAD
    git diff HEAD -- crates web Cargo.toml Cargo.lock
    git ls-files -z -o --exclude-standard -- crates web | xargs -0r sha256sum
  } | sha256sum
}
before="$(source_now)"
what="$(git log -1 --format='%h %s')"
[ -z "$(git status --porcelain -- crates web Cargo.toml Cargo.lock)" ] || what="$what
+ commit edilməmiş dəyişikliklər"

say "building the page"
npm --prefix web run build
say "tests"
node --test web/src/*.test.ts
cargo test --workspace --locked -j 2
say "building the release"
cargo build --release --locked -j 2 -p pitwall-cli --bin pitwall
if [ "$(source_now)" != "$before" ]; then
  echo "the code changed while it was tested: run this again once nobody edits crates/ or web/" >&2
  exit 1
fi

mkdir -p "$state"
install -m755 target/release/pitwall "$state/pitwall.new"
"$state/pitwall.new" --version
hash="$(sha256sum <"$state/pitwall.new")"
# Copies, so a later edit in the repo does not change what waits.
install -m755 "${BASH_SOURCE[0]}" "$state/install-local.sh"
cat >"$state/ask.qml" <<'QML'
import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

ApplicationWindow {
    id: root
    // Past the `--`: the text, then the button's label.
    readonly property var words: Qt.application.arguments.slice(-2)
    title: "Pitwall"
    visible: true
    width: 480
    height: body.implicitHeight + 40
    flags: Qt.Dialog | Qt.WindowStaysOnTopHint
    onClosing: Qt.exit(1)
    Component.onCompleted: { requestActivate(); no.forceActiveFocus() }
    ColumnLayout {
        id: body
        anchors { left: parent.left; right: parent.right; top: parent.top; margins: 20 }
        spacing: 18
        Label { text: root.words[0]; textFormat: Text.PlainText; wrapMode: Text.Wrap; Layout.fillWidth: true }
        RowLayout {
            Layout.alignment: Qt.AlignRight
            Button { id: no; text: "Ləğv et"; onClicked: Qt.exit(1) }
            // Off for a moment, and never focused first: a key meant for another window does not press it.
            Button { id: yes; text: root.words[1]; enabled: false; focusPolicy: Qt.ClickFocus; onClicked: Qt.exit(10) }
        }
    }
    Timer { interval: 1500; running: true; onTriggered: yes.enabled = true }
}
QML
systemd-run --user --quiet --collect --unit="$unit" "$state/install-local.sh" --apply "${hash%% *}" "$what"
say "built and tested. A window asks the person; nothing is installed before they agree. Log: $log"

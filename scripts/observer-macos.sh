#!/bin/bash
# User LaunchAgents only. "prepare" never changes launchd or contacts the network.
set -euo pipefail
umask 077
root=$(cd "$(dirname "$0")/.." && pwd)
runtime="$HOME/Library/Application Support/Zcash Brave Wallet Tracker/observer"
agents="$HOME/Library/LaunchAgents"
label=io.github.ianonymous3000.zcash-brave-observer
domain="gui/$(id -u)"

prepare() {
  local node
  node=$(command -v node)
  [[ "$node" = /* ]] || { echo 'Use an absolute Node path on PATH.' >&2; exit 1; }
  "$node" -e 'if (Number(process.versions.node.split(".")[0]) < 24) throw Error("Node 24+ required")'
  mkdir -p "$runtime/config" "$runtime/scripts"
  cp "$root/config/tracker.ts" "$runtime/config/"
  cp "$root/scripts/check-publication.ts" "$root/scripts/observe-publication.ts" "$runtime/scripts/"
  printf '%s\n' '{"type":"module"}' > "$runtime/package.json"
  for mode in record heartbeat; do
    "$node" -e '
      const [node, path, label, mode] = process.argv.slice(1);
      console.log(JSON.stringify({
        Label: label + "." + mode,
        ProgramArguments: [node, path + "/scripts/observe-publication.ts", "--" + mode, "--notify-macos"],
        StartInterval: mode === "record" ? 900 : 600,
        RunAtLoad: mode === "record"
      }));
    ' "$node" "$runtime" "$label" "$mode" | /usr/bin/plutil -convert xml1 -o "$runtime/$mode.plist" -
    /usr/bin/plutil -lint "$runtime/$mode.plist"
  done
}

unload() {
  local mode
  for mode in heartbeat record; do
    if launchctl print "$domain/$label.$mode" >/dev/null 2>&1; then
      launchctl bootout "$domain/$label.$mode"
    fi
  done
}

case "${1:-}" in
  prepare) prepare ;;
  install)
    prepare
    mkdir -p "$agents"
    unload
    for mode in record heartbeat; do
      cp "$runtime/$mode.plist" "$agents/$label.$mode.plist"
      launchctl bootstrap "$domain" "$agents/$label.$mode.plist"
    done
    ;;
  status)
    for mode in record heartbeat; do
      echo "$label.$mode"
      launchctl print "$domain/$label.$mode" | grep -E '^[[:space:]]*(state|runs|last exit code|run interval) = '
    done
    node "$runtime/scripts/observe-publication.ts" --summary
    ;;
  test-notification)
    node "$runtime/scripts/observe-publication.ts" --test-notification --notify-macos
    ;;
  uninstall)
    unload
    for mode in record heartbeat; do
      rm -f "$agents/$label.$mode.plist"
    done
    echo "Stopped. The code copy and observations remain in $runtime."
    ;;
  *) echo "Usage: $0 prepare|install|status|test-notification|uninstall" >&2; exit 1 ;;
esac

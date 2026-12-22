#!/bin/sh
# Offline check (macOS): runs Noai's startup, Accounts and Models paths with
# no internet, only localhost (so Ollama still answers), and fails if any of
# them hangs. Nothing reaches a model service, so it costs nothing.
#   sh scripts/offline-check.sh
set -eu
cd "$(dirname "$0")/../src-tauri"
bin=$(cargo test --no-run --message-format=json 2>/dev/null | python3 -c '
import json, sys
for line in sys.stdin:
    d = json.loads(line)
    if d.get("reason") == "compiler-artifact" and d.get("executable") and d["target"]["name"] == "noai_lib":
        print(d["executable"])' | tail -1)
profile='(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote unix-socket))(allow network-outbound (remote ip "localhost:*"))'
exec sandbox-exec -p "$profile" "$bin" offline_probe::offline_probe --exact --ignored --nocapture --test-threads=1

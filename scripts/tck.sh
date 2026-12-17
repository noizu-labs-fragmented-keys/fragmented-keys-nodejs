#!/usr/bin/env bash
# Build the FK TCK runner and run it against this library's conformance shim.
# Usage: scripts/tck.sh [REDIS_ADDR]   (e.g. 127.0.0.1:6404 to also run redis cases)
# Env:   FK_SPEC_DIR  path of the fragmented-keys spec checkout (default ../fragmented-keys)
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
spec="${FK_SPEC_DIR:-$here/../fragmented-keys}"
[ -d "$spec/spec/tck/runner" ] || { echo "set FK_SPEC_DIR to the fragmented-keys spec checkout" >&2; exit 3; }
runner="${TMPDIR:-/tmp}/fk-tck-nodejs"
(cd "$spec/spec/tck/runner" && go build -o "$runner" .)
(cd "$here" && npm run build >/dev/null)
args=(run --shim "node $here/bin/fk-shim" --cases "$spec/spec/tck/cases" --level metadata --profile all)
if [ "${1:-}" != "" ]; then args+=(--redis "$1"); fi
"$runner" "${args[@]}"

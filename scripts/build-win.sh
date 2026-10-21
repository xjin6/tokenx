#!/bin/bash
set -euo pipefail
# Compatibility entry point for Git Bash; npm run build:win needs only Node.js.
exec node "$(dirname "$0")/build-win.js" "$@"

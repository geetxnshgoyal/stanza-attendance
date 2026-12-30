#!/bin/zsh
# Double-click to start attendance.
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null || { echo "Install Node.js 22 or newer from nodejs.org, then try again."; read -r; exit 1; }
[ -d node_modules ] || npm ci --ignore-scripts || { read -r; exit 1; }
(sleep 1.5; open http://localhost:4600) &
node server.js

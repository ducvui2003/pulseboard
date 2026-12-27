#!/bin/sh
set -eu

SIM_URL="${VITE_SIMULATOR_URL:-http://localhost:8000}"
ESCAPED_URL=$(printf '%s' "$SIM_URL" | sed 's/\\/\\\\/g; s/"/\\"/g')
printf 'window.__APP_CONFIG__ = { simulatorUrl: "%s" };\n' "$ESCAPED_URL" > /usr/share/nginx/html/config.js
